//! The window around the panels.
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use gpui::{prelude::FluentBuilder, *};
use paper::{
    Action, Control, Frame, FrameKind, LoaderStatus, Loss, Node, PROTOCOL, PanelInfo, PaperButton, PaperEmptyState, SETTINGS, ToastVariant, ViewMessage,
    lang::Strings, nodes, strings,
};
use paperui::{self as ui, Out, PaperView, Picture, Theme, icon, mix, tint};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::UnboundedSender;

use crate::daemon::{self, Failure, Heard};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));
const LOGO: &str = include_str!("../assets/logo.svg");

const BAR: f32 = 38.;
/// Loading isn't worth showing before this.
const PATIENCE: Duration = Duration::from_millis(400);
const TOAST: Duration = Duration::from_secs(6);

actions!(shell, [GoBack]);

pub fn init(cx: &mut App) {
    let key = if cfg!(target_os = "macos") { "cmd-[" } else { "alt-left" };
    cx.bind_keys([KeyBinding::new(key, GoBack, Some("Shell && !Terminal"))]);
}

/// What the window's own messages offer.
#[derive(Serialize, Deserialize)]
enum Act {
    Connect,
    Reopen,
}

struct Open {
    panel: String,
    view: u64,
    paper: Entity<PaperView>,
    since: Instant,
    /// Its panel stopped.
    lost: bool,
}

struct Toast {
    id: usize,
    title: SharedString,
    message: SharedString,
    variant: ToastVariant,
}

pub struct Shell {
    home: PathBuf,
    lang: String,
    focus: FocusHandle,
    out: Option<UnboundedSender<Frame>>,
    since: Instant,
    /// The ID of the next view. None until the daemon has said hello.
    views: Option<u64>,
    panels: Vec<PanelInfo>,
    /// By the name the daemon has for each.
    icons: HashMap<String, Picture>,
    open: Option<Open>,
    /// What stands where Home or a panel would, when neither can be shown.
    notice: Entity<PaperView>,
    failed: bool,
    toasts: Vec<Toast>,
    last_toast: usize,
}

impl Shell {
    pub fn new(home: PathBuf, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let lang = sys_locale::get_locale().unwrap_or_else(|| "en".into());
        cx.observe_window_appearance(window, |_, window, cx| Theme::follow(window.appearance(), cx)).detach();
        cx.observe_window_activation(window, |_, _, cx| cx.notify()).detach();
        Theme::follow(window.appearance(), cx);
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
        window.focus(&focus, cx);
        let mut shell = Self {
            home,
            lang,
            focus,
            out: None,
            since: Instant::now(),
            views: None,
            panels: Vec::new(),
            icons: HashMap::new(),
            open: None,
            notice,
            failed: false,
            toasts: Vec::new(),
            last_toast: 0,
        };
        shell.connect(cx);
        shell
    }

    fn say(&self, key: &str) -> String {
        WORDS.get(&self.lang, key, &[])
    }

    fn connect(&mut self, cx: &mut Context<Self>) {
        self.failed = false;
        self.since = Instant::now();
        self.wake(cx);
        let mut heard = daemon::connect(self.home.clone());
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

    /// Draws again once loading is worth showing.
    fn wake(&self, cx: &mut Context<Self>) {
        cx.spawn(async move |shell, cx| {
            cx.background_executor().timer(PATIENCE).await;
            // quiet: the window has closed
            let _ = shell.update(cx, |_, cx| cx.notify());
        })
        .detach();
    }

    fn send(&self, frame: Frame) {
        if let Some(out) = &self.out {
            // quiet: the connection has closed, which `on_heard` hears about
            let _ = out.send(frame);
        }
    }

    fn control(&self, message: &Control) {
        self.send(Frame::json(FrameKind::Control, 0, message));
    }

    fn on_heard(&mut self, heard: Heard, cx: &mut Context<Self>) {
        match heard {
            Heard::Connected(out) => {
                self.out = Some(out);
                self.views = None;
                self.control(&Control::HelloApp { protocol: PROTOCOL, pass: String::new(), again: String::new() });
            }
            Heard::Failed(Failure { why, detail }) => {
                let why = self.say(why);
                self.fail(if detail.is_empty() { why } else { format!("{why}\n{detail}") }, cx);
            }
            Heard::Frame(frame) if frame.kind == FrameKind::Control => match frame.read_json() {
                Ok(message) => self.on_control(message, cx),
                Err(error) => eprintln!("paperboard: the daemon said something else: {error}"),
            },
            Heard::Frame(frame) => {
                let Some(open) = self.open.as_ref().filter(|open| open.view == frame.view) else { return };
                if frame.kind == FrameKind::Stream {
                    if let Some((stream, bytes)) = frame.read_stream() {
                        open.paper.update(cx, |paper, cx| paper.stream(stream, bytes, cx));
                    }
                    return;
                }
                match frame.read_json() {
                    Ok(ViewMessage::Show { root }) => {
                        let first = open.paper.read(cx).is_empty();
                        open.paper.update(cx, |paper, cx| paper.show(root, cx));
                        if first {
                            cx.notify();
                        }
                    }
                    Ok(ViewMessage::Screen { stream, cols, rows, past }) => open.paper.update(cx, |paper, cx| paper.screen(stream, cols, rows, past, cx)),
                    Ok(ViewMessage::Picture { name, data }) => match BASE64.decode(data) {
                        Ok(file) => open.paper.update(cx, |paper, cx| paper.picture(name, file, cx)),
                        Err(error) => eprintln!("paperboard: {name} isn't a picture: {error}"),
                    },
                    Ok(ViewMessage::Copy { text }) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
                    Ok(ViewMessage::Toast { title, message, variant }) => self.toast(title, message, variant, cx),
                    Ok(_) => {}
                    Err(error) => eprintln!("paperboard: a panel said something else: {error}"),
                }
            }
        }
    }

    fn on_control(&mut self, message: Control, cx: &mut Context<Self>) {
        match message {
            Control::Welcome { views, .. } => self.views = Some(views),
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
            Control::ViewLost { view, why } => {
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

    fn fail(&mut self, why: String, cx: &mut Context<Self>) {
        self.failed = true;
        self.notify("error", self.say("failed.title"), why, Some(Act::Connect), cx);
    }

    /// Shows a message in place of Home or a panel.
    fn notify(&mut self, symbol: &str, title: String, description: String, again: Option<Act>, cx: &mut Context<Self>) {
        let button = |act| PaperButton { on_click: Action::new(act), children: nodes![self.say("tryAgain")], ..Default::default() };
        let state = PaperEmptyState { icon: symbol.into(), title, description, children: again.map(button).into_iter().map(Node::from).collect() };
        let root = paper::PaperFlex { justify: paper::Justify::Center, grow: true, children: nodes![state], ..Default::default() };
        self.notice.update(cx, |notice, cx| notice.show(root.into(), cx));
        cx.notify();
    }

    fn act(&mut self, act: &Act, cx: &mut Context<Self>) {
        match act {
            Act::Connect => self.connect(cx),
            Act::Reopen => {
                if let Some(open) = self.open.take() {
                    self.open(open.panel, cx);
                }
            }
        }
    }

    fn open(&mut self, panel: String, cx: &mut Context<Self>) {
        let Some(view) = self.views else { return };
        self.views = Some(view + 1);
        let own = cx.weak_entity();
        let paper = cx.new(|cx| {
            let say = move |out, cx: &mut App| {
                // quiet: the window has closed
                let _ = own.update(cx, |own: &mut Self, _| match out {
                    Out::Say(message) => own.send(Frame::json(FrameKind::View, view, &message)),
                    Out::Stream(stream, bytes) => own.send(Frame::stream(view, stream, &bytes)),
                });
            };
            PaperView::new(self.lang.clone(), say, cx)
        });
        self.control(&Control::OpenView { view, panel: panel.clone(), computer: String::new(), lang: self.lang.clone() });
        self.open = Some(Open { panel, view, paper, since: Instant::now(), lost: false });
        self.wake(cx);
        cx.notify();
    }

    fn go_back(&mut self, _: &GoBack, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(open) = self.open.take() {
            if !open.lost {
                self.control(&Control::CloseView { view: open.view });
            }
            window.focus(&self.focus, cx);
            cx.notify();
        }
    }

    fn toast(&mut self, title: String, message: String, variant: ToastVariant, cx: &mut Context<Self>) {
        self.last_toast += 1;
        let id = self.last_toast;
        self.toasts.push(Toast { id, title: title.into(), message: message.into(), variant });
        cx.spawn(async move |shell, cx| {
            cx.background_executor().timer(TOAST).await;
            // quiet: the window has closed
            let _ = shell.update(cx, |shell, cx| shell.dismiss(id, cx));
        })
        .detach();
        cx.notify();
    }

    fn dismiss(&mut self, id: usize, cx: &mut Context<Self>) {
        self.toasts.retain(|toast| toast.id != id);
        cx.notify();
    }

    fn name_of(&self, panel: &str) -> SharedString {
        match self.panels.iter().find(|own| own.id == panel) {
            // It's a part of Paperboard, so it's called what the button that opens it is
            _ if panel == SETTINGS => self.say("settings").into(),
            Some(own) => own.name.clone().into(),
            None => panel.to_string().into(),
        }
    }

    fn picture(&self, panel: &PanelInfo, size: f32) -> AnyElement {
        let picture = self.icons.get(&panel.icon).cloned();
        div().size(px(size)).flex_none().children(picture.map(|own| own.cover(Corners::default()))).into_any_element()
    }

    fn draw_home(&self, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        let ink = format!("#{:06x}", u32::from(theme.text) >> 8);
        let logo = Arc::new(Image::from_bytes(ImageFormat::Svg, LOGO.replace("currentColor", &ink).into_bytes()));
        let width = ui::UIGAP * 20.;
        let tiles = self.panels.iter().filter(|panel| panel.id != SETTINGS).map(|panel| {
            let id = panel.id.clone();
            div()
                .id(SharedString::from(&panel.id))
                .role(Role::Button)
                .aria_label(panel.name.clone())
                .flex()
                .flex_col()
                .items_center()
                .gap(px(ui::UIGAP_THREEFOURTHS))
                .w(px(ui::UIGAP * 10.))
                .p(px(ui::UIGAP_HALF))
                .rounded(px(ui::BORDER_RADIUS))
                .cursor_pointer()
                .tab_index(0)
                .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
                .hover(|style| style.opacity(0.9))
                .child(self.picture(panel, ui::UIGAP * 7.))
                .child(div().text_size(px(ui::TEXT_SIZE_4)).font_weight(FontWeight::BOLD).whitespace_nowrap().child(SharedString::from(&panel.name)))
                .on_click(cx.listener(move |shell, _, _, cx| shell.open(id.clone(), cx)))
        });
        let version = env!("CARGO_PKG_VERSION").replacen(".0-", "-", 1);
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
                .h(px(ui::CONTROL_SIZE_TINY))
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
        let foot = div().absolute().bottom(px(ui::UIGAP_HALF)).left_0().right_0().h(px(ui::CONTROL_SIZE_SMALL)).flex().items_center().justify_center();
        div()
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .child(img(logo).mt(px(ui::UIGAP * 5.)).w(px(width)).h(px(width * 875. / 3739.)).flex_none())
            .child(div().id("panels").flex_1().min_h_0().w_full().overflow_y_scroll().flex().flex_col().items_center().justify_center().child(
                div().flex().flex_wrap().justify_center().gap_x(px(ui::UIGAP)).gap_y(px(ui::UIGAP_DOUBLE)).max_w(px(ui::SIZE_PANEL_LARGE)).children(tiles),
            ))
            .child(div().flex_none().h(px(ui::UIGAP_QUADRUPLE)))
            .child(
                foot.text_size(px(ui::TEXT_SIZE_2))
                    .text_color(theme.text_subtle)
                    .child(WORDS.get(&self.lang, "version", &[("version", &version)]))
                    .children(settings),
            )
    }

    fn draw_bar(&self, open: &Open, cx: &mut Context<Self>) -> Div {
        let theme = Theme::now(cx);
        let picture = match self.panels.iter().find(|panel| panel.id == open.panel) {
            _ if open.panel == SETTINGS => Some(icon("settings", ui::ICON_SIZE_SMALL).into_any_element()),
            panel => panel.map(|panel| self.picture(panel, ui::ICON_SIZE_SMALL)),
        };
        let back = div()
            .id("back")
            .role(Role::Button)
            .aria_label(self.say("back"))
            .flex()
            .items_center()
            .justify_center()
            .size(px(ui::CONTROL_SIZE_TINY))
            .rounded(px(ui::BORDER_RADIUS_HALF))
            .text_color(theme.text_subtle)
            .cursor_pointer()
            .tab_index(0)
            .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
            .hover(move |style| style.bg(tint(theme.contrast, 0.08)))
            .child(icon("arrow_back", ui::ICON_SIZE_SMALL))
            .on_click(cx.listener(|shell, _, window, cx| shell.go_back(&GoBack, window, cx)));
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(ui::UIGAP_HALF))
            .h(px(BAR))
            .px(px(ui::UIGAP_HALF))
            .bg(theme.surface_sunken)
            .border_b_1()
            .border_color(theme.border)
            .child(back)
            .children(picture)
            .child(div().text_size(px(ui::TEXT_SIZE_2)).font_weight(FontWeight::BOLD).child(self.name_of(&open.panel)))
    }

    fn draw_toasts(&self, cx: &mut Context<Self>) -> Div {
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
                .child(div().text_size(px(ui::TEXT_SIZE_2)).font_weight(FontWeight::BOLD).child(toast.title.clone()))
                .when(!toast.message.is_empty(), |words| {
                    words.child(div().text_size(px(ui::TEXT_SIZE_2)).text_color(theme.text_subtle).child(toast.message.clone()))
                });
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
                .flex()
                .items_start()
                .gap(px(ui::UIGAP_HALF))
                .w_full()
                .py(px(ui::UIGAP_HALF))
                .pl(px(ui::UIGAP_THREEFOURTHS))
                .pr(px(ui::UIGAP_ONEFOURTH))
                .rounded(px(ui::BORDER_RADIUS))
                .border_1()
                .border_color(mix(accent, 0.45, theme.border))
                .bg(theme.surface_raised)
                .shadow(vec![BoxShadow {
                    color: rgba(0x00000040).into(),
                    offset: point(px(0.), px(4.)),
                    blur_radius: px(12.),
                    spread_radius: px(0.),
                    inset: false,
                }])
                .child(icon(symbol, ui::ICON_SIZE_SMALL).text_color(accent).mt(px(ui::UIGAP_ONEFOURTH)))
                .child(words)
                .child(close)
        });
        let stack = div().absolute().right(px(ui::UIGAP)).bottom(px(ui::UIGAP)).w(px(ui::SIZE_MENU_MAX)).max_w_full();
        stack.flex().flex_col().gap(px(ui::UIGAP_HALF)).children(toasts)
    }
}

impl Render for Shell {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        let waiting = |since: Instant| {
            let ring = ui::loader("loading".into(), LoaderStatus::Indeterminate, ui::CONTROL_SIZE_LARGE, None, theme);
            div().size_full().flex().items_center().justify_center().when(since.elapsed() >= PATIENCE, |own| own.child(ring))
        };
        let shown = match &self.open {
            _ if self.failed => div().size_full().child(self.notice.clone()),
            Some(open) => {
                let inside = match open.lost {
                    true => div().size_full().child(self.notice.clone()),
                    false if open.paper.read(cx).is_empty() => waiting(open.since),
                    false => div().size_full().child(open.paper.clone()),
                };
                div().size_full().flex().flex_col().child(self.draw_bar(open, cx)).child(div().flex_1().min_h_0().child(inside))
            }
            None if self.views.is_none() => waiting(self.since),
            None => self.draw_home(cx),
        };
        div()
            .key_context("Shell")
            .track_focus(&self.focus)
            .on_action(cx.listener(Self::go_back))
            .relative()
            .size_full()
            .font_family(ui::FONT)
            .text_size(px(ui::TEXT_SIZE_3))
            .line_height(relative(1.364))
            .text_color(theme.text)
            .bg(theme.surface_app)
            .child(shown)
            .when(!self.toasts.is_empty(), |own| own.child(deferred(self.draw_toasts(cx)).with_priority(9)))
    }
}
