//! The window around the panels.
use std::{
    collections::HashMap,
    fmt::Display,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use futures_channel::oneshot;
use gpui::{prelude::FluentBuilder, *};
use paper::{
    Action, Control, Frame, FrameKind, LoaderStatus, Loss, Moving, Node, Opening, PROTOCOL, PanelInfo, PaperButton, PaperButtonVariant, PaperEmptyState,
    PaperFlex, PaperProgress, PaperSpacing, PaperText, PaperTextPreset, Preferences, SETTINGS, ToastVariant, ViewMessage, files,
    lang::{Strings, in_words},
    link::Sender,
    nodes, place, strings,
};
use paperui::{self as ui, Out, PaperView, Picture, Theme, dates, icon, tint};
use serde::{Deserialize, Serialize};
use tokio::{runtime::Handle, sync::mpsc::UnboundedSender};

use crate::{
    daemon::{self, Failure, Heard},
    frame,
    problems::Problems,
    startup,
    tray::Tray,
};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));
const LOGO: &str = include_str!("../assets/logo.svg");

/// Narrower than this, a window is laid out as a phone is.
const NARROW: f32 = 520.;
/// What a panel's icon on Home moves with.
const TILE: &str = "tile";
/// Loading isn't worth showing before this.
const PATIENCE: Duration = Duration::from_millis(400);
const TOAST: Duration = Duration::from_secs(6);
/// What went wrong, or what to watch, is read longer.
const LONG_TOAST: Duration = Duration::from_secs(10);
/// Past this many, the oldest go first.
const MOST_TOASTS: usize = 5;
/// Narrower than this, Home is laid out as a phone's is.
const NARROW_HOME: f32 = 600.;

actions!(shell, [GoBack]);

pub fn init(cx: &mut App) {
    let key = if cfg!(target_os = "macos") { "cmd-[" } else { "alt-left" };
    cx.bind_keys([KeyBinding::new(key, GoBack, Some("Shell && !Terminal && !Preview"))]);
}

/// What the window's own messages offer.
#[derive(Serialize, Deserialize)]
enum Act {
    Connect,
    Reopen,
    /// Paperboard's folder isn't moved after all.
    Stay,
}

pub struct Open {
    panel: String,
    view: u64,
    pub files: files::Window,
    /// Who hears whether what they wrote in a file is there, by its offer.
    pub changing: HashMap<String, oneshot::Sender<Result<(), String>>>,
    /// How many of its files are being saved.
    pub saving: usize,
    paper: Entity<PaperView>,
    since: Instant,
    /// Its panel stopped.
    lost: bool,
}

pub struct Toast {
    id: usize,
    title: SharedString,
    pub message: SharedString,
    variant: ToastVariant,
    icon: Option<SharedString>,
    /// What a panel offers in it, by the view it's from.
    action: Option<(u64, SharedString, Action)>,
    /// It stays for as long as this goes on, which is something of this view.
    pub work: Option<(u64, Task<()>)>,
    /// None for one that stays.
    time: Option<Time>,
}

/// How long a notice still shows. It holds while someone points at it.
#[derive(Clone, Copy)]
struct Time {
    whole: Duration,
    left: Duration,
    /// Since when it has run on from `left`. None while it's held.
    since: Option<Instant>,
}

impl Time {
    fn left(&self) -> Duration {
        self.left.saturating_sub(self.since.map_or(Duration::ZERO, |since| since.elapsed()))
    }

    /// The line along a notice's lower edge, cut back from its end as the time runs out.
    fn line(self, accent: Rgba) -> impl IntoElement {
        let paint = move |bounds: Bounds<Pixels>, (): (), window: &mut Window, _: &mut App| {
            let share = self.left().as_secs_f32() / self.whole.as_secs_f32();
            let shown = Bounds::new(bounds.origin, size(bounds.size.width * share, bounds.size.height));
            let edge = Edges { bottom: px(ui::THICK_BORDER_WIDTH), ..Edges::default() };
            window.with_content_mask(Some(ContentMask { bounds: shown }), |window| {
                window.paint_quad(quad(bounds, px(ui::BORDER_RADIUS), gpui::transparent_black(), edge, accent, BorderStyle::Solid));
            });
            if self.since.is_some() {
                window.request_animation_frame();
            }
        };
        canvas(|_, _, _| {}, paint).absolute().inset(px(-ui::BORDER_WIDTH))
    }
}

pub struct Shell {
    /// None while it's closed. Paperboard goes on without one.
    window: Option<AnyWindowHandle>,
    follows: Vec<Subscription>,
    /// What had the keyboard when it was closed.
    focused: Option<FocusHandle>,
    tray: Option<Tray>,
    /// How many panels do.
    running: Option<usize>,
    pub lang: String,
    preferences: Preferences,
    focus: FocusHandle,
    out: Option<Sender>,
    /// Where files are read and written.
    pub runtime: Option<Handle>,
    since: Instant,
    /// The ID of the next view. None until the daemon has said hello.
    pub views: Option<u64>,
    panels: Vec<PanelInfo>,
    /// By the name the daemon has for each.
    icons: HashMap<String, Picture>,
    open: Option<Open>,
    /// Those that were closed while something is being saved or fetched by them.
    leaving: Vec<Open>,
    /// What stands where Home or a panel would, when neither can be shown.
    notice: Entity<PaperView>,
    failed: bool,
    /// Has Paperboard's folder stay where it is, for as long as that's seen to instead of being connected.
    stay: Option<UnboundedSender<()>>,
    toasts: Vec<Toast>,
    last_toast: usize,
    pub problems: Problems,
}

fn system_language() -> String {
    sys_locale::get_locale().unwrap_or_else(|| "en".into())
}

impl Shell {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let lang = system_language();
        Theme::follow(cx.window_appearance(), cx);
        let own = cx.weak_entity();
        let notice = cx.new(|cx| {
            let act = move |out, cx: &mut App| {
                if let Out::Say(ViewMessage::Act { on, .. }) = out
                    && let Ok(act) = on.read()
                {
                    // quiet: the window has closed
                    let _ = own.update(cx, |own: &mut Self, cx| own.act(&act, cx));
                }
            };
            PaperView::new(lang.clone(), act, cx)
        });
        let focus = cx.focus_handle();
        let mut shell = Self {
            window: None,
            follows: Vec::new(),
            focused: None,
            tray: None,
            running: None,
            lang,
            preferences: Preferences::default(),
            focus,
            out: None,
            runtime: None,
            since: Instant::now(),
            views: None,
            panels: Vec::new(),
            icons: HashMap::new(),
            open: None,
            leaving: Vec::new(),
            notice,
            failed: false,
            stay: None,
            toasts: Vec::new(),
            last_toast: 0,
            problems: Problems::default(),
        };
        shell.connect(cx);
        shell
    }

    /// Its window comes to the front, or opens. While there's none, it goes on.
    pub fn show(shell: &Entity<Self>, cx: &mut App) {
        if let Some(window) = shell.read(cx).window {
            // quiet: it's closing, and then someone sees that there's none
            let _ = window.update(cx, |_, window, _| window.activate_window());
            return;
        }
        let (titlebar, decorations) = frame::options();
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds::centered(None, size(px(1100.), px(720.)), cx))),
            titlebar: Some(titlebar),
            window_decorations: Some(decorations),
            app_owns_titlebar_drag: true,
            window_min_size: Some(size(px(860.), px(560.))),
            app_id: Some("dev.paperboard.app".into()),
            ..Default::default()
        };
        let own = shell.clone();
        let opened = cx.open_window(options, move |window, cx| {
            own.update(cx, |shell, cx| shell.enter(window, cx));
            own
        });
        cx.spawn(async move |cx| {
            if let Err(error) = opened.await {
                eprintln!("paperboard: no window opened: {error:#}");
                cx.update(|cx| cx.quit());
            }
        })
        .detach();
        cx.activate(true);
    }

    /// It's in this window from now on.
    fn enter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.window = Some(window.window_handle());
        self.follows = vec![
            cx.observe_window_appearance(window, |_, window, cx| Theme::follow(window.appearance(), cx)),
            cx.observe_window_activation(window, |_, _, cx| cx.notify()),
            // What had the keyboard is gone, such as a page that someone left. What it was in has it now
            cx.on_focus_lost(window, |shell, window, cx| {
                let within = window.focus_lost_restore_target(cx).unwrap_or_else(|| shell.focus.clone());
                window.focus(&within, cx);
            }),
        ];
        Theme::follow(window.appearance(), cx);
        let own = cx.weak_entity();
        window.on_window_should_close(cx, move |window, cx| {
            // quiet: it's quitting
            let _ = own.update(cx, |shell, cx| shell.closes(window, cx));
            true
        });
        let focus = self.focused.take().unwrap_or_else(|| self.focus.clone());
        window.focus(&focus, cx);
    }

    fn closes(&mut self, window: &Window, cx: &App) {
        (self.window, self.focused) = (None, window.focused(cx));
    }

    /// Ends all of Paperboard, once someone said what becomes of what they wrote.
    pub fn quit(shell: &Entity<Self>, cx: &mut App) {
        let changed = shell.read(cx).open.as_ref().filter(|open| !open.lost).map(|open| open.paper.clone());
        match changed.filter(|paper| paper.read(cx).has_changes(cx)) {
            Some(paper) => {
                Self::show(shell, cx);
                paper.update(cx, |paper, cx| paper.leave(|cx| cx.quit(), cx));
            }
            None => cx.quit(),
        }
    }

    pub fn browse(&self) {
        self.control(&Control::AskPage);
    }

    pub fn has_tray(&mut self, tray: Tray) {
        self.tray = Some(tray);
        self.tell_tray();
    }

    fn tell_tray(&self) {
        let Some(tray) = &self.tray else { return };
        let running = self.running.map_or_else(|| self.say("tray.countUnavailable"), |running| self.say_of("tray.running", &[("count", &running)]));
        tray.say([self.say("tray.open"), self.say("tray.openInBrowser"), running, self.say("tray.quit")]);
    }

    /// What the panel that's open keeps, or all of Paperboard, in the system's own file manager.
    fn open_folder(&mut self, cx: &mut Context<Self>) {
        let own = self.open.as_ref().filter(|open| open.panel != SETTINGS).map(|open| open.panel.clone());
        let folder = place::home().map(|home| own.map(|panel| home.join("files").join(panel)).filter(|own| own.is_dir()).unwrap_or(home));
        match folder {
            Ok(folder) => cx.open_with_system(&folder),
            Err(error) => drop(self.toast(self.say("folderNotOpened"), error.to_string(), ToastVariant::Danger, cx)),
        }
    }

    pub fn say(&self, key: &str) -> String {
        self.say_of(key, &[])
    }

    pub fn say_of(&self, key: &str, values: &[(&str, &dyn Display)]) -> String {
        WORDS.get(&self.lang, key, values)
    }

    fn connect(&mut self, cx: &mut Context<Self>) {
        (self.failed, self.stay) = (false, None);
        self.since = Instant::now();
        self.wake(cx);
        let mut heard = daemon::connect();
        cx.spawn(async move |shell, cx| {
            while let Some(heard) = heard.recv().await {
                if shell.update(cx, |shell, cx| shell.on_heard(heard, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
        cx.notify();
    }

    /// Does this in the window, unless it's closed.
    fn in_window(&self, cx: &mut App, act: impl FnOnce(&mut Window, &mut App) + 'static) {
        let Some(window) = self.window else { return };
        cx.defer(move |cx| {
            // quiet: the window has closed
            let _ = window.update(cx, |_, window, cx| act(window, cx));
        });
    }

    /// Draws again once loading is worth showing.
    fn wake(&self, cx: &mut Context<Self>) {
        cx.spawn(async move |shell, cx| {
            cx.background_executor().timer(PATIENCE).await;
            // quiet: the window has closed
            let _ = shell.update(cx, |_, cx| cx.notify());
        })
        .detach();
    }

    pub fn send(&self, frame: Frame) {
        if let Some(out) = &self.out {
            out.send(frame);
        }
    }

    pub fn say_to(&self, view: u64, message: &ViewMessage) {
        self.send(Frame::json(FrameKind::View, view, message));
    }

    /// A view that's open, or has something left to do.
    pub fn view_mut(&mut self, view: u64) -> Option<&mut Open> {
        self.open.iter_mut().chain(&mut self.leaving).find(|open| open.view == view)
    }

    pub fn control(&self, message: &Control) {
        self.send(Frame::json(FrameKind::Control, 0, message));
    }

    fn on_heard(&mut self, heard: Heard, cx: &mut Context<Self>) {
        match heard {
            Heard::Connected(out, runtime) => {
                (self.out, self.runtime, self.stay) = (Some(out), Some(runtime), None);
                self.leaving.clear();
                self.views = None;
                self.problems = Problems::default();
                self.control(&Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() });
                self.control(&Control::ShowWindow);
            }
            Heard::Failed(Failure { why, detail }) => {
                let why = self.say(why);
                self.fail(if detail.is_empty() { why } else { format!("{why}\n{detail}") }, cx);
            }
            Heard::Moves(stay) => {
                // What was open is of the old folder's
                (self.out, self.open, self.views, self.stay) = (None, None, None, Some(stay));
                self.leaving.clear();
                self.show_moving("gettingReady", cx);
            }
            Heard::Moving(moving) => self.on_moving(moving, cx),
            Heard::Frame(frame) if frame.kind == FrameKind::Control => match frame.read_json() {
                Ok(message) => self.on_control(message, cx),
                Err(error) => eprintln!("paperboard: the daemon said something else: {error}"),
            },
            Heard::Frame(frame) if self.hear_problems(&frame, cx) => {}
            Heard::Frame(frame) => {
                let Some(open) = self.view_mut(frame.view) else { return };
                if frame.kind == FrameKind::Stream {
                    let Some((stream, bytes)) = frame.read_stream() else { return };
                    let is_file = open.paper.update(cx, |paper, cx| paper.file_bytes(stream, bytes, cx)) || open.files.bytes(stream, bytes);
                    if !is_file {
                        open.paper.update(cx, |paper, cx| paper.stream(stream, bytes, cx));
                    }
                    return;
                }
                match dates::read(&frame.body, &self.lang) {
                    Ok(message) => self.on_said(frame.view, message, cx),
                    Err(error) => eprintln!("paperboard: a panel said something else: {error}"),
                }
            }
        }
    }

    /// How the move of Paperboard's folder goes.
    fn on_moving(&mut self, moving: Moving, cx: &mut Context<Self>) {
        let (symbol, title, why) = match moving {
            Moving::Waits => return self.show_moving("waitingToClose", cx),
            Moving::Moves { done, total } => {
                let words = total.map_or_else(|| self.say("moving.counting"), |total| self.say_of("moving.progress", &[("done", &done), ("total", &total)]));
                #[expect(clippy::cast_precision_loss, reason = "it's drawn")]
                let value = total.map(|total| done as f32 / total.max(1) as f32 * 100.);
                let caption = PaperText { preset: PaperTextPreset::Caption, children: words, ..Default::default() };
                let middle = PaperFlex { align: paper::Align::Center, children: nodes![caption], ..Default::default() };
                let bar = PaperProgress { value, ..Default::default() };
                let below = PaperFlex { gap: PaperSpacing::Half, children: nodes![bar, middle], ..Default::default() };
                let state = PaperEmptyState { icon: "drive_file_move".into(), title: self.say("moving.moving"), ..Default::default() };
                let own = PaperFlex { gap: PaperSpacing::Double, children: nodes![state, below], ..Default::default() };
                return self.show_notice(own.into(), cx);
            }
            Moving::Left { why } => ("check_circle", "moving.moved", why),
            Moving::Failed { why } => ("error", "moving.failed", why),
        };
        let open = PaperButton { on_click: Action::new(Act::Connect), children: nodes![self.say("moving.open")], ..Default::default() };
        let state = PaperEmptyState { icon: symbol.into(), title: self.say(title), description: in_words(&why, &self.lang), children: nodes![open] };
        self.show_notice(state.into(), cx);
    }

    fn show_moving(&mut self, waits: &str, cx: &mut Context<Self>) {
        let cancel = PaperButton {
            variant: PaperButtonVariant::Outline,
            on_click: Action::new(Act::Stay),
            children: nodes![self.say("moving.cancel")],
            ..Default::default()
        };
        let description = self.say(&format!("moving.{waits}"));
        let state = PaperEmptyState { icon: "drive_file_move".into(), title: self.say("moving.moving"), description, children: nodes![cancel] };
        self.show_notice(state.into(), cx);
    }

    fn on_said(&mut self, view: u64, message: ViewMessage, cx: &mut Context<Self>) {
        let Some(open) = self.view_mut(view) else { return };
        if let ViewMessage::Taken { offer, undone, why } = &message
            && let Some(done) = open.changing.remove(offer)
        {
            // quiet: nobody waits for it anymore
            let _ = done.send(if *undone { Err(why.clone()) } else { Ok(()) });
        }
        let paper = open.paper.clone();
        let is_shown = match &message {
            ViewMessage::File { stream, info } => paper.update(cx, |paper, cx| paper.file(*stream, info, cx)),
            ViewMessage::NoFile { stream, why } => paper.update(cx, |paper, cx| paper.no_file(*stream, why, cx)),
            _ => false,
        };
        if is_shown || open.files.hear(&message) {
            return self.let_go();
        }
        match message {
            ViewMessage::Show { root } => {
                let first = paper.read(cx).is_empty();
                paper.update(cx, |paper, cx| paper.show(root, cx));
                if first {
                    let own = cx.weak_entity();
                    // It has the keyboard, as a page that opens does
                    self.in_window(cx, move |window, cx| {
                        if own.upgrade().is_some_and(|own| own.read(cx).focus.is_focused(window)) {
                            window.focus(&paper.focus_handle(cx), cx);
                        }
                    });
                    cx.notify();
                }
            }
            ViewMessage::Change { at, to } => {
                if let Err(error) = paper.update(cx, |paper, cx| paper.change(&at, to, cx)) {
                    eprintln!("paperboard: a panel changed something else than what it shows: {error}");
                }
            }
            ViewMessage::Screen { stream, cols, rows, past } => paper.update(cx, |paper, cx| paper.screen(stream, cols, rows, past, cx)),
            ViewMessage::Picture { name, data } => match BASE64.decode(data) {
                Ok(file) => paper.update(cx, |paper, cx| paper.picture(name, file, cx)),
                Err(error) => eprintln!("paperboard: {name} isn't a picture: {error}"),
            },
            ViewMessage::Browse { address } if address.starts_with("https:") => cx.open_url(&address),
            ViewMessage::Leave => {
                let own = cx.entity();
                cx.defer(move |cx| Self::quit(&own, cx));
            }
            ViewMessage::Close => {
                let own = cx.weak_entity();
                self.in_window(cx, move |window, cx| {
                    // quiet: it's quitting
                    let _ = own.update(cx, |own, cx| own.leave(view, window, cx));
                });
            }
            ViewMessage::Copy { text } => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            ViewMessage::Toast(own) => {
                let id = self.toast(own.title, own.message, own.variant, cx);
                let change = |toast: &mut Toast| {
                    toast.icon = (!own.icon.is_empty()).then(|| own.icon.into());
                    toast.action = own.action.map(|(words, on)| (view, words.into(), on));
                };
                self.change_toast(id, change, cx);
            }
            ViewMessage::Save { file } => self.save(view, file, cx),
            // Said by windows
            _ => {}
        }
    }

    fn on_control(&mut self, message: Control, cx: &mut Context<Self>) {
        match message {
            Control::Welcome { views, .. } => self.views = Some(views),
            Control::Preferences { preferences, .. } => self.prefer(preferences, cx),
            Control::Panels { panels } => {
                for panel in panels.iter().filter(|panel| !panel.icon.is_empty() && !self.icons.contains_key(&panel.icon)) {
                    self.control(&Control::AskIcon { panel: panel.id.clone() });
                }
                self.panels = panels;
                // A panel that was open when the daemon went comes back with it
                if let Some(open) = self.open.take() {
                    self.open(open.panel, cx);
                }
            }
            Control::Icon { panel, data } => {
                let name = self.panels.iter().find(|own| own.id == panel).map(|panel| panel.icon.clone());
                match (name, BASE64.decode(data)) {
                    (Some(name), Ok(file)) => {
                        let read = cx.background_executor().spawn(async move { Picture::read(&file) });
                        cx.spawn(async move |own, cx| {
                            let read = read.await;
                            // quiet: the window may be gone by now
                            let _ = own.update(cx, |own, cx| match read {
                                Ok(picture) => {
                                    own.icons.insert(name, picture);
                                    cx.notify();
                                }
                                Err(error) => eprintln!("paperboard: {panel}'s icon isn't one: {error}"),
                            });
                        })
                        .detach();
                    }
                    (_, Err(error)) => eprintln!("paperboard: {panel}'s icon isn't one: {error}"),
                    (None, _) => {}
                }
            }
            Control::Computers { own, others } => self.follow_problems([own].into_iter().chain(others).collect()),
            Control::OpenView(Opening { view, .. }) => drop(self.problems_line(view, true)),
            Control::ViewLost { view, .. } if self.problems_line(view, false) => {}
            Control::ViewLost { view, why } => {
                self.leaving.retain(|open| open.view != view);
                if let Some(open) = self.open.as_mut().filter(|open| open.view == view) {
                    open.lost = true;
                    let (key, detail) = match why {
                        Loss::NoPanel => ("lost.noPanel", String::new()),
                        Loss::Failed { detail } => ("lost.failed", detail),
                        Loss::Slow => ("lost.slow", String::new()),
                        // The last two are for panels' own lines
                        Loss::Stopped | Loss::Closed | Loss::Away { .. } => ("lost.stopped", String::new()),
                    };
                    let panel = open.panel.clone();
                    let name = self.name_of(&panel);
                    let title = WORDS.get(&self.lang, key, &[("panel", &name)]);
                    self.notify("error", title, detail, Some(Act::Reopen), cx);
                }
            }
            Control::ShowWindow => {
                let own = cx.entity();
                cx.defer(move |cx| Self::show(&own, cx));
            }
            Control::Running { panels } => {
                self.running = Some(panels);
                self.tell_tray();
            }
            Control::Page { address } => cx.open_url(&address),
            Control::Refused { why, .. } => {
                eprintln!("paperboard: the daemon refused this window: {why}");
                self.out = None;
                self.fail(self.say("failed.different"), cx);
            }
            // Said by apps and panels, or not asked for here
            _ => {}
        }
        cx.notify();
    }

    fn prefer(&mut self, now: Preferences, cx: &mut Context<Self>) {
        // One that was there before may have been taken away by someone, and isn't touched
        if now.run_on_startup != self.preferences.run_on_startup
            && let Err(error) = startup::set(now.run_on_startup)
        {
            self.toast(self.say("startupNotSet"), error.to_string(), ToastVariant::Danger, cx);
        }
        let lang = now.language.clone().unwrap_or_else(system_language);
        if lang != self.lang {
            self.lang = lang;
            let open = self.open.iter().chain(&self.leaving).map(|open| &open.paper).chain([&self.notice]);
            open.for_each(|paper| paper.update(cx, |paper, cx| paper.speak(self.lang.clone(), cx)));
        }
        self.preferences = now;
        self.tell_tray();
        let preferences = self.preferences.clone();
        cx.defer(move |cx| ui::look(&preferences, cx.window_appearance(), cx));
    }

    fn fail(&mut self, why: String, cx: &mut Context<Self>) {
        self.failed = true;
        self.notify("error", self.say("failed.title"), why, Some(Act::Connect), cx);
    }

    /// Shows a message in place of Home or a panel.
    fn notify(&mut self, symbol: &str, title: String, description: String, again: Option<Act>, cx: &mut Context<Self>) {
        let button = |act| PaperButton { on_click: Action::new(act), children: nodes![self.say("tryAgain")], ..Default::default() };
        let state = PaperEmptyState { icon: symbol.into(), title, description, children: again.map(button).into_iter().map(Node::from).collect() };
        self.show_notice(state.into(), cx);
    }

    fn show_notice(&mut self, state: Node, cx: &mut Context<Self>) {
        let root = PaperFlex { justify: paper::Justify::Center, grow: true, padding: PaperSpacing::Double, children: vec![state], ..Default::default() };
        self.notice.update(cx, |notice, cx| notice.show(root.into(), cx));
        cx.notify();
    }

    fn act(&mut self, act: &Act, cx: &mut Context<Self>) {
        match act {
            Act::Connect => self.connect(cx),
            Act::Stay => {
                if let Some(stay) = &self.stay {
                    // quiet: it's done by now
                    let _ = stay.send(());
                }
            }
            Act::Reopen => {
                if let Some(open) = self.open.take() {
                    self.open(open.panel, cx);
                }
            }
        }
    }

    fn open(&mut self, panel: String, cx: &mut Context<Self>) {
        let (Some(view), Some(out), Some(runtime)) = (self.views, &self.out, &self.runtime) else { return };
        self.problems.open = None;
        let files = files::Window::new(view, out.clone(), runtime.clone());
        self.views = Some(view + 1);
        let own = cx.weak_entity();
        let paper = cx.new(|cx| {
            let say = move |out, cx: &mut App| {
                let own = own.clone();
                // It may answer what the shell is telling it right now
                cx.defer(move |cx| {
                    // quiet: the window has closed
                    let _ = own.update(cx, |own: &mut Self, cx| match out {
                        Out::Say(message) => own.say_to(view, &message),
                        Out::Stream(stream, bytes) => own.send(Frame::stream(view, stream, &bytes)),
                        Out::Moved => cx.notify(),
                        Out::Toast(note) => drop(own.toast(note.title, note.message, note.variant, cx)),
                        Out::Open(file) => own.open_file(view, file, cx),
                        Out::Save { on, file, now, was, done } => own.put_in(view, &on, file, [now, was], done),
                        Out::Offer { on, put, files } => own.offer(view, on, put, files, cx),
                    });
                });
            };
            PaperView::new(self.lang.clone(), say, cx)
        });
        self.control(&Control::OpenView(Opening { view, panel: panel.clone(), lang: self.lang.clone(), ..Default::default() }));
        self.open = Some(Open { panel, view, files, changing: HashMap::new(), saving: 0, paper, since: Instant::now(), lost: false });
        self.wake(cx);
        cx.notify();
    }

    fn go_back(&mut self, _: &GoBack, window: &mut Window, cx: &mut Context<Self>) {
        // Out of where someone is in the panel first
        let places = self.open.as_ref().filter(|open| !open.lost).map(|open| open.paper.read(cx).places());
        if let Some(back) = places.and_then(|places| places.iter().rev().find_map(|place| place.back.clone())) {
            return back(window, cx);
        }
        let changed = self.open.as_ref().filter(|open| !open.lost).map(|open| open.paper.clone()).filter(|paper| paper.read(cx).has_changes(cx));
        let Some(paper) = changed else { return self.go_home(window, cx) };
        let (own, window) = (cx.weak_entity(), window.window_handle());
        let then = move |cx: &mut App| {
            // quiet: the window has closed
            let _ = window.update(cx, |_, window, cx| own.update(cx, |own, cx| own.go_home(window, cx)));
        };
        paper.update(cx, |paper, cx| paper.leave(then, cx));
    }

    /// Its panel has nothing more to show.
    fn leave(&mut self, view: u64, window: &mut Window, cx: &mut Context<Self>) {
        if self.open.as_ref().is_some_and(|open| open.view == view) {
            self.go_home(window, cx);
        }
    }

    fn go_home(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(open) = self.open.take() {
            if !open.lost {
                self.leaving.push(open);
                self.let_go();
            }
            window.focus(&self.focus, cx);
            cx.notify();
        }
    }

    /// One of this view's files was saved, or won't be.
    pub fn saved(&mut self, view: u64) {
        let Some(open) = self.view_mut(view) else { return };
        open.saving -= 1;
        self.let_go();
    }

    /// Closes those that were left and have nothing more to do.
    fn let_go(&mut self) {
        let closed: Vec<Open> = self.leaving.extract_if(.., |open| open.saving == 0 && !open.files.has_offers()).collect();
        for Open { view, .. } in closed {
            self.control(&Control::CloseView { view });
        }
    }

    pub fn toast(&mut self, title: String, message: String, variant: ToastVariant, cx: &mut Context<Self>) -> usize {
        // What goes wrong again is said once, with its newest reason
        let same = self.toasts.iter().find(|toast| variant == ToastVariant::Danger && toast.time.is_some() && toast.title == title).map(|toast| toast.id);
        let id = match same {
            Some(id) => id,
            None => self.toast_that(title, String::new(), variant, cx),
        };
        let whole = if matches!(variant, ToastVariant::Danger | ToastVariant::Warning) { LONG_TOAST } else { TOAST };
        self.change_toast(
            id,
            |toast| {
                let held = toast.time.is_some_and(|time| time.since.is_none());
                toast.message = message.into();
                toast.time = Some(Time { whole, left: whole, since: (!held).then(Instant::now) });
            },
            cx,
        );
        self.run_out(id, cx);
        if self.toasts.len() > MOST_TOASTS
            && let Some(oldest) = self.toasts.iter().find(|toast| toast.work.is_none()).map(|toast| toast.id)
        {
            self.dismiss(oldest, cx);
        }
        id
    }

    /// Takes a notice away when its time is over.
    fn run_out(&self, id: usize, cx: &mut Context<Self>) {
        let time = move |shell: &Self| shell.toasts.iter().find(|toast| toast.id == id).and_then(|toast| toast.time);
        let Some(left) = time(self).filter(|time| time.since.is_some()).map(|time| time.left()) else { return };
        cx.spawn(async move |shell, cx| {
            cx.background_executor().timer(left).await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| {
                // It was held, or told something newer, and has another one waiting for it
                if time(shell).is_some_and(|time| time.since.is_some() && time.left().is_zero()) {
                    shell.dismiss(id, cx);
                }
            });
        })
        .detach();
    }

    fn hold_toast(&mut self, id: usize, held: bool, cx: &mut Context<Self>) {
        let Some(time) = self.toasts.iter_mut().find(|toast| toast.id == id).and_then(|toast| toast.time.as_mut()) else { return };
        if held == time.since.is_none() {
            return;
        }
        time.left = time.left();
        time.since = (!held).then(Instant::now);
        cx.notify();
        self.run_out(id, cx);
    }

    /// One that stays. Returns what to change it by.
    pub fn toast_that(&mut self, title: String, message: String, variant: ToastVariant, cx: &mut Context<Self>) -> usize {
        self.last_toast += 1;
        self.toasts.push(Toast {
            id: self.last_toast,
            title: title.into(),
            message: message.into(),
            variant,
            icon: None,
            action: None,
            work: None,
            time: None,
        });
        cx.notify();
        self.last_toast
    }

    pub fn change_toast(&mut self, id: usize, change: impl FnOnce(&mut Toast), cx: &mut Context<Self>) {
        if let Some(toast) = self.toasts.iter_mut().find(|toast| toast.id == id) {
            change(toast);
            cx.notify();
        }
    }

    /// Takes a notice away, and stops what it's about.
    pub fn dismiss(&mut self, id: usize, cx: &mut Context<Self>) {
        let Some(place) = self.toasts.iter().position(|toast| toast.id == id) else { return };
        if let Some((view, _)) = self.toasts.remove(place).work {
            self.saved(view);
        }
        cx.notify();
    }

    pub fn name_of(&self, panel: &str) -> SharedString {
        match self.panels.iter().find(|own| own.id == panel) {
            // It's a part of Paperboard, so it's called what the button that opens it is
            _ if panel == SETTINGS => self.say("settings").into(),
            Some(own) => own.name.clone().into(),
            None => panel.to_string().into(),
        }
    }

    /// The versions before 1.0 are betas that go by their second number: 0.6.0 is "Beta 6", and 0.6.0-exp is "Beta 6 Exp".
    fn version_label(&self, version: &str) -> String {
        let (number, tags) = version.split_once('-').unwrap_or((version, ""));
        let number = number.strip_suffix(".0").unwrap_or(number);
        let mut words = vec![match number.strip_prefix("0.") {
            Some(number) => self.say_of("beta", &[("version", &number)]),
            None => number.into(),
        }];
        words.extend(tags.split(['-', '.']).filter(|tag| !tag.is_empty()).map(|tag| tag[..1].to_uppercase() + &tag[1..]));
        words.join(" ")
    }

    fn picture(&self, panel: &PanelInfo, size: f32) -> AnyElement {
        let picture = self.icons.get(&panel.icon).cloned();
        div().size(px(size)).flex_none().children(picture.map(|own| own.cover(Corners::default()))).into_any_element()
    }

    /// As the app's launcher.
    fn draw_home(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        let ink = format!("#{:06x}", u32::from(theme.text) >> 8);
        let narrow = window.viewport_size().width < px(NARROW_HOME);
        let width = ui::UIGAP * 20.;
        let height = width * 875. / 3739.;
        // Drawn from much larger than it's shown, it would lose its edges
        let logo = LOGO.replacen(r#"width="3739" height="875""#, &format!(r#"width="{width}" height="{height}""#), 1).replace("currentColor", &ink);
        let logo = Arc::new(Image::from_bytes(ImageFormat::Svg, logo.into_bytes()));
        let (tile, picture) = if narrow { (8.5, 5.5) } else { (10., 7.) };
        let tiles = self.panels.iter().filter(|panel| panel.id != SETTINGS).map(|panel| {
            let id = panel.id.clone();
            let problems = self.draw_problems(&id, window, cx).map(|own| own.absolute().top_0().right(px(ui::UIGAP * (tile - picture - 1.) / 2.)));
            let tile = div()
                .id(SharedString::from(&panel.id))
                .role(Role::Button)
                .aria_label(panel.name.clone())
                .flex()
                .flex_col()
                .items_center()
                .gap(px(ui::UIGAP_THREEFOURTHS))
                .w(px(ui::UIGAP * tile))
                .p(px(ui::UIGAP_HALF))
                .rounded(px(ui::BORDER_RADIUS))
                .cursor_pointer()
                .tab_index(0)
                .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
                .group(TILE)
                .child(ui::layered(self.icons.get(&panel.icon).cloned(), px(ui::UIGAP * picture), TILE))
                .child(
                    div()
                        .mx(px(-ui::UIGAP_THREEFOURTHS))
                        .text_center()
                        .text_size(px(ui::TEXT_SIZE_4))
                        .font_weight(FontWeight::BOLD)
                        .child(SharedString::from(&panel.name)),
                )
                .on_click(cx.listener(move |shell, _, _, cx| shell.open(id.clone(), cx)));
            div().id(SharedString::from(format!("place of {}", panel.id))).relative().child(tile).children(problems)
        });
        let tiles: Vec<_> = tiles.collect();
        let version = self.version_label(env!("CARGO_PKG_VERSION"));
        let settings = self.panels.iter().any(|panel| panel.id == SETTINGS).then(|| {
            div()
                .id("settings")
                .role(Role::Button)
                .aria_label(self.say("settings"))
                .absolute()
                .right(px(ui::UIGAP_HALF))
                .flex()
                .items_center()
                .gap(px(ui::UIGAP_ONEFOURTH))
                .h_full()
                .px(px(ui::UIGAP_THREEFOURTHS))
                .rounded(px(ui::BORDER_RADIUS_HALF))
                .font_family(ui::FONT_ROUNDED)
                .font_weight(FontWeight::MEDIUM)
                .cursor_pointer()
                .tab_index(0)
                .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
                .hover(move |style| style.bg(tint(theme.contrast, 0.08)))
                .child(icon("settings", ui::ICON_SIZE_SMALL))
                .child(self.say("settings"))
                .on_click(cx.listener(|shell, _, _, cx| shell.open(SETTINGS.into(), cx)))
        });
        let foot = div().absolute().bottom(px(ui::UIGAP_HALF)).left_0().right_0().h(px(ui::CONTROL_SIZE_SMALL)).flex().items_center();
        let foot = if narrow { foot.pl(px(ui::UIGAP)) } else { foot.justify_center() };
        div()
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .child(frame::moves(div().id("strip")).absolute().top_0().left_0().right_0().h(px(frame::HEIGHT)))
            .child(img(logo).mt(px(ui::UIGAP * 5.)).w(px(width)).h(px(height)).flex_none())
            .child(
                div().id("panels").flex_1().min_h_0().w_full().overflow_y_scroll().flex().flex_col().items_center().child(
                    div()
                        .flex()
                        .flex_none()
                        .flex_wrap()
                        .justify_center()
                        .map(|own| if narrow { own.gap_y(px(ui::UIGAP_SIXFOURTHS)) } else { own.gap_x(px(ui::UIGAP)).gap_y(px(ui::UIGAP_DOUBLE)) })
                        .max_w(px(ui::SIZE_PANEL_LARGE))
                        .my_auto()
                        .py(px(ui::UIGAP_TRIPLE))
                        .children(tiles),
                ),
            )
            .child(div().flex_none().h(px(ui::UIGAP_QUADRUPLE)))
            .child(
                foot.text_size(px(ui::TEXT_SIZE_2))
                    .text_color(theme.text_subtle)
                    .child(WORDS.get(&self.lang, "version", &[("version", &version)]))
                    .children(settings),
            )
            .children(self.draw_problem_list(window, cx))
    }

    /// Opens the folder that `open_folder` says, from the window's corner whatever it shows.
    fn draw_folder(&self, window: &Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let theme = Theme::now(cx);
        div()
            .id("folder")
            .role(Role::Button)
            .aria_label(self.say("openFolder"))
            .absolute()
            .top(px((frame::HEIGHT - ui::CONTROL_SIZE_TINY) / 2.))
            .right(px(ui::UIGAP_THREEFOURTHS) + frame::taken(window, cx).1)
            .flex()
            .items_center()
            .justify_center()
            .size(px(ui::CONTROL_SIZE_TINY))
            .rounded(px(ui::BORDER_RADIUS_HALF))
            .text_color(theme.text)
            .cursor_pointer()
            .occlude()
            .tab_index(0)
            .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
            .hover(move |style| style.bg(tint(theme.contrast, 0.08)))
            .child(icon("folder_open", ui::ICON_SIZE_SMALL))
            .on_click(cx.listener(|shell, _, _, cx| shell.open_folder(cx)))
    }

    fn draw_bar(&self, open: &Open, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        let theme = Theme::now(cx);
        let picture = match self.panels.iter().find(|panel| panel.id == open.panel) {
            _ if open.panel == SETTINGS => Some(icon("settings", ui::ICON_SIZE_SMALL).into_any_element()),
            panel => panel.map(|panel| self.picture(panel, ui::ICON_SIZE_SMALL)),
        };
        let narrow = window.viewport_size().width < px(NARROW);
        let glyph = if narrow { ui::ICON_SIZE_MEDIUM } else { ui::ICON_SIZE_SMALL };
        let back = div()
            .id("back")
            .role(Role::Button)
            .aria_label(self.say("back"))
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(if narrow { ui::FIELD_SIZE_MEDIUM } else { ui::CONTROL_SIZE_TINY }))
            .rounded(px(if narrow { ui::CONTROL_RADIUS } else { ui::BORDER_RADIUS_HALF }))
            .text_color(if narrow { theme.text } else { theme.text_subtle })
            .cursor_pointer()
            .tab_index(0)
            .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
            .hover(move |style| style.bg(tint(theme.contrast, 0.08)).text_color(theme.text))
            .child(icon("arrow_back", glyph))
            // A press on it doesn't move the window, and the keyboard stays with the panel
            .occlude()
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .on_click(cx.listener(|shell, _, window, cx| shell.go_back(&GoBack, window, cx)));
        let (left, right) = frame::taken(window, cx);
        let own = div().id("bar");
        frame::moves(own)
            .flex()
            .flex_none()
            .items_center()
            .gap(px(ui::UIGAP_HALF))
            .h(px(frame::HEIGHT))
            .pl(px(ui::UIGAP_HALF) + left)
            // The button for its folder is there too
            .pr(px(ui::UIGAP * 2. + ui::CONTROL_SIZE_TINY) + right)
            .bg(theme.surface_sunken)
            .border_b_1()
            .border_color(theme.border)
            // The keyboard stays with the panel
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .child(back)
            .children(picture)
            .child(self.draw_trail(open, narrow, cx))
    }

    /// The panel, and where someone is in it. PaperUI's `PaperBreadcrumbs`.
    fn draw_trail(&self, open: &Open, narrow: bool, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        let name = self.name_of(&open.panel);
        let places = if open.lost { &[] } else { open.paper.read(cx).places() };
        // A first place named as the panel is (Drive's own folder) isn't said twice
        let unsaid = usize::from(places.first().is_some_and(|place| place.title == name && place.back.is_none()));
        let places = &places[unsaid..];
        let last = places.len();
        // On a phone, those between the panel and the last are behind one
        let hidden = if narrow && last > 2 { 1..last - 1 } else { 0..0 };
        let titles = std::iter::once(&name).chain(places.iter().map(|place| &place.title)).enumerate();
        let steps = titles.filter(|(at, _)| !hidden.contains(at)).map(|(at, title)| {
            let title = if hidden.end > 0 && at == hidden.end { SharedString::from("…") } else { title.clone() };
            let words = div().id(("step", at)).min_w_0().truncate().child(title);
            let words = match at {
                0 => words.font_weight(FontWeight::BOLD),
                _ if at == last => words.font_weight(FontWeight::BOLD),
                _ => words.font_weight(FontWeight::SEMIBOLD).text_color(theme.text_subtle),
            };
            // The nearest one after it that can be left brings someone back to it
            let back = places[at..].iter().find_map(|place| place.back.clone());
            let words = words.when_some(back.filter(|_| at < last), |own, back| {
                let own =
                    own.role(Role::Button).cursor_pointer().tab_index(0).occlude().on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default());
                own.focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
                    .hover(|style| style.underline())
                    .on_click(move |_, window, cx| back(window, cx))
            });
            let step = div().flex().items_center().gap(px(ui::UIGAP_SIXTH)).min_w_0();
            let step = if at == last && at > 0 { step.flex_none().max_w(relative(0.65)) } else { step.flex_shrink(if at == 0 { 1. } else { 2. }) };
            step.when(at > 0, |own| own.child(icon("chevron_right", ui::ICON_SIZE_SMALL).text_color(theme.text_faint))).child(words)
        });
        div().flex_1().min_w_0().overflow_hidden().flex().items_center().gap(px(ui::UIGAP_SIXTH)).text_size(px(ui::TEXT_SIZE_2)).children(steps)
    }

    fn draw_toasts(&self, window: &Window, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        let toasts = self.toasts.iter().map(|toast| {
            let id = toast.id;
            let (symbol, accent) = match toast.variant {
                ToastVariant::Info => ("info", theme.primary),
                ToastVariant::Success => ("check_circle", theme.success),
                ToastVariant::Warning => ("warning", theme.warning),
                ToastVariant::Danger => ("error", theme.danger),
            };
            let words = div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(ui::UIGAP_ONEFOURTH))
                .pt(px(ui::UIGAP_ONEFOURTH))
                .child(div().text_size(px(ui::TEXT_SIZE_4)).font_weight(FontWeight::SEMIBOLD).child(toast.title.clone()))
                .when(!toast.message.is_empty(), |words| {
                    words.child(div().text_size(px(ui::TEXT_SIZE_2)).text_color(theme.text_subtle).child(toast.message.clone()))
                })
                .children(toast.action.as_ref().map(|(view, words, on)| {
                    let (view, on) = (*view, on.clone());
                    let button = div()
                        .id(("offer", id))
                        .role(Role::Button)
                        .aria_label(words.clone())
                        .flex()
                        .flex_none()
                        .items_center()
                        .h(px(ui::FIELD_SIZE_SMALL))
                        .px(px(ui::UIGAP))
                        .rounded(px(ui::CONTROL_RADIUS))
                        .font_family(ui::FONT_ROUNDED)
                        .font_weight(FontWeight::MEDIUM)
                        .text_size(px(ui::TEXT_SIZE_2))
                        .bg(theme.primary)
                        .text_color(theme.on_primary)
                        .cursor_pointer()
                        .hover(|style| style.opacity(0.8))
                        .active(|style| style.opacity(1.))
                        .child(words.clone())
                        .on_click(cx.listener(move |shell, _, _, cx| {
                            shell.dismiss(id, cx);
                            shell.say_to(view, &ViewMessage::Act { on: on.clone(), value: serde_json::Value::Null });
                        }));
                    div().flex().pt(px(ui::UIGAP_ONEFOURTH)).child(button)
                }));
            let close = div()
                .id(("close", id))
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .size(px(ui::CONTROL_SIZE_TINY))
                .rounded(px(ui::BORDER_RADIUS_HALF))
                .text_color(theme.text_subtle)
                .cursor_pointer()
                .hover(move |style| style.bg(tint(theme.contrast, 0.08)))
                .child(icon("close", ui::ICON_SIZE_SMALL))
                .on_click(cx.listener(move |shell, _, _, cx| shell.dismiss(id, cx)));
            div()
                .id(("toast", id))
                .role(Role::Alert)
                .occlude()
                .relative()
                // A move: one that shows up under a pointer that rests there isn't being read
                .on_mouse_move(cx.listener(move |shell, _, _, cx| shell.hold_toast(id, true, cx)))
                .on_hover(cx.listener(move |shell, over: &bool, _, cx| {
                    if !over {
                        shell.hold_toast(id, false, cx);
                    }
                }))
                .flex()
                .items_start()
                .gap(px(ui::UIGAP_HALF))
                .w_full()
                .py(px(ui::UIGAP_HALF))
                .pl(px(ui::UIGAP_THREEFOURTHS))
                .pr(px(ui::UIGAP_ONEFOURTH))
                .rounded(px(ui::BORDER_RADIUS))
                .border_1()
                .border_color(theme.border)
                .bg(theme.surface_raised)
                .shadow(vec![BoxShadow {
                    color: rgba(0x00000033).into(),
                    offset: point(px(0.), px(2.)),
                    blur_radius: px(6.),
                    spread_radius: px(1.),
                    inset: false,
                }])
                .child(
                    icon(toast.icon.as_ref().map_or(symbol, SharedString::as_str), ui::ICON_SIZE_SMALL)
                        .text_color(accent)
                        .mt(px(ui::UIGAP_ONEFOURTH + ui::ICON_SIZE_SMALL * 0.1)),
                )
                .child(words)
                .child(close)
                .children(toast.time.map(|time| time.line(accent)))
        });
        let width = px(ui::SIZE_MENU_MAX).min(window.viewport_size().width - px(ui::UIGAP_DOUBLE));
        let stack = div().absolute().right(px(ui::UIGAP)).bottom(px(ui::UIGAP)).w(width);
        stack.flex().flex_col().gap(px(ui::UIGAP_HALF)).children(toasts)
    }
}

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        let own = cx.weak_entity();
        let close = move |window: &mut Window, cx: &mut App| {
            // quiet: it's quitting
            let _ = own.update(cx, |shell, cx| shell.closes(window, cx));
            window.remove_window();
        };
        let waiting = |since: Instant| {
            let ring = ui::loader("loading".into(), LoaderStatus::Indeterminate, ui::CONTROL_SIZE_LARGE, None, theme);
            div().size_full().flex().items_center().justify_center().when(since.elapsed() >= PATIENCE, |own| own.child(ring))
        };
        let shown = match &self.open {
            _ if self.failed || self.stay.is_some() => div().size_full().child(self.notice.clone()),
            // It's a dialog of its own, over Home
            Some(open) if open.panel == SETTINGS && !open.lost => {
                open.paper.update(cx, |paper, _| paper.top = px(0.));
                let over = div().absolute().inset_0().child(open.paper.clone());
                let is_empty = open.paper.read(cx).is_empty();
                self.draw_home(window, cx).when(!is_empty, |own| own.child(over))
            }
            Some(open) => {
                let inside = match open.lost {
                    true => div().size_full().child(self.notice.clone()),
                    false if open.paper.read(cx).is_empty() => waiting(open.since),
                    false => div().size_full().child(open.paper.clone()),
                };
                open.paper.update(cx, |paper, _| paper.top = px(frame::HEIGHT));
                div().size_full().flex().flex_col().child(self.draw_bar(open, window, cx)).child(div().flex_1().min_h_0().child(inside))
            }
            None if self.views.is_none() => waiting(self.since),
            None => self.draw_home(window, cx),
        };
        div()
            .key_context("Shell")
            .track_focus(&self.focus)
            .on_action(cx.listener(Self::go_back))
            // From what isn't in a panel. Those see to it themselves
            .on_action(|_: &ui::FocusNext, window, cx| window.focus_next(cx))
            .on_action(|_: &ui::FocusPrevious, window, cx| window.focus_prev(cx))
            .capture_key_down(cx.listener(|shell, press: &KeyDownEvent, _, cx| {
                if press.keystroke.key == "escape" && shell.problems.open.take().is_some() {
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .relative()
            .size_full()
            .font_family(ui::FONT)
            .text_size(px(ui::TEXT_SIZE_3))
            .line_height(relative(paperui::LEADING))
            .text_color(theme.text)
            .bg(theme.surface_app)
            .child(shown)
            .child(self.draw_folder(window, cx))
            .children(frame::draw_buttons(window, |key| self.say(&format!("window.{key}")), close, cx))
            .children(frame::draw_edges(window, cx))
            .when(!self.toasts.is_empty(), |own| own.child(deferred(self.draw_toasts(window, cx)).with_priority(9)))
    }
}
