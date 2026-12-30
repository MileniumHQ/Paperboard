//! A file over the page: what's in it when that can be drawn here, or else what it is and a way to open
//! it with whatever the computer has for that.
pub mod document;
mod pages;
pub mod photo;
mod sheet;
pub mod writing;

use std::{rc::Rc, time::Instant};

use gpui::{prelude::FluentBuilder, *};
use paper::{
    Action, ControlSize, FileFact, FileRef, FileRow, FlexDirection, Node, PaperButton, PaperEmptyState, PaperFileView, PaperFlex, PaperIcon, PaperSpacing,
    WRITTEN_MOST, lang::grouped, nodes,
};
use pictures::Kind;
use serde::{Deserialize, Serialize};

use super::{
    FileView,
    fetch::Fetches,
    kind::{amount, kind, look},
};
use crate::{
    FONT, PaperView, WORDS,
    dates::{exact, read},
    draw::{element_shadow, hint, icon, loader, rim},
    input::{Input, LINE},
    motion::{EASE, toward},
    tint,
    tokens::{self as t, Theme},
};
use document::Document;
use pages::Pages;
use photo::Photo;
use sheet::Sheet;
pub use writing::Leave;
use writing::Writing;

/// A larger file than this is a card, as is an empty one.
const LARGEST: u64 = 200 * 1024 * 1024;
/// How much of a text is shown.
const TEXT: u64 = 1024 * 1024;
/// Narrower than this, what's known of a file is under it, and not beside it.
const NARROW: f32 = 720.;

/// What's done with its own buttons.
#[derive(Serialize, Deserialize)]
pub enum Does {
    Close,
    Again,
    /// With whatever the computer has for such a file.
    Open,
    /// One of the panel's.
    Theirs(Action),
    Save,
    // What someone may answer when there are changes: to go without them, to save them first, or not to go
    Leave(Leave),
    SaveAnd(Leave),
    Stay,
}

enum Shown {
    /// Since when.
    Loading(Instant),
    /// It's what `card` says.
    Card,
    Photo(Entity<Photo>),
    Pages(Entity<Pages>),
    /// With how many lines it has.
    Text(Entity<Input>, usize, SharedString),
    Writing(Writing),
    Document(Document),
    Sheet(Sheet),
}

/// How a file is read.
enum Reads {
    Pictures(Kind),
    Text,
    Document,
    Sheet,
}

fn reads(row: &FileRow) -> Option<Reads> {
    if row.size.is_some_and(|size| size == 0 || size > LARGEST) {
        return None;
    }
    let name = row.name().to_lowercase();
    let ending = name.rsplit('.').next().unwrap_or_default();
    match look(row).kind {
        _ if matches!(ending, "csv" | "tsv") => Some(Reads::Sheet),
        "markdown" => Some(Reads::Document),
        "code" | "text" => Some(Reads::Text),
        _ => Kind::of(&name).map(Reads::Pictures),
    }
}

pub struct Preview {
    pub row: Rc<FileRow>,
    lang: SharedString,
    fetches: Fetches,
    /// What the file is got by.
    file: String,
    of: FileRef,
    /// It can be written in, if it's text.
    writes: bool,
    /// The panel's buttons for it.
    tools: Vec<Node>,
    place: String,
    /// What more is known of it.
    facts: Vec<FileFact>,
    /// Where it begins, under the window's bar.
    pub top: Pixels,
    pub focus: FocusHandle,
    /// What's known of the file is shown beside it.
    has_details: bool,
    owner: WeakEntity<FileView>,
    buttons: Entity<PaperView>,
    card: Entity<PaperView>,
    /// Said over a text that someone else changed.
    note: Entity<PaperView>,
    /// What to do with changes, while that's asked.
    asking: Entity<PaperView>,
    ask: bool,
    /// That was answered, so the text gets the keyboard back.
    pub answered: bool,
    saving: Task<()>,
    shown: Shown,
    getting: Task<()>,
    learning: Task<()>,
}

impl Preview {
    pub fn new(owner: WeakEntity<FileView>, lang: SharedString, fetches: Fetches, cx: &mut Context<Self>) -> Self {
        let mut over = || {
            let owner = owner.clone();
            let done = move |out, cx: &mut App| {
                let owner = owner.clone();
                // Later, as it changes the view that says it. quiet: the files aren't in view anymore
                cx.defer(move |cx| drop(owner.update(cx, |own, cx| own.on_preview(out, cx))));
            };
            cx.new(|cx| PaperView::over(lang.clone(), done, cx))
        };
        let (buttons, card, note, asking) = (over(), over(), over(), over());
        Self {
            row: Rc::default(),
            lang,
            fetches,
            file: String::new(),
            of: FileRef::default(),
            writes: false,
            tools: Vec::new(),
            place: String::new(),
            facts: Vec::new(),
            top: px(0.),
            focus: cx.focus_handle(),
            has_details: false,
            owner,
            buttons,
            card,
            note,
            asking,
            ask: false,
            answered: false,
            saving: Task::ready(()),
            shown: Shown::Loading(Instant::now()),
            getting: Task::ready(()),
            learning: Task::ready(()),
        }
    }

    /// What its bytes are got by.
    pub fn file(&self) -> String {
        self.file.clone()
    }

    fn say(&self, key: &str) -> String {
        self.say_of(key, &[])
    }

    fn say_of(&self, key: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
        WORDS.get(&self.lang, &format!("files.preview.{key}"), values)
    }

    pub fn is_of(&self, list: &str, path: &str) -> bool {
        self.of.list == list && self.of.path == path
    }

    /// `file` is what it's got by, and `facts` what more is known of it.
    pub fn show(&mut self, row: Rc<FileRow>, of: FileRef, file: String, facts: Option<String>, own: &PaperFileView, cx: &mut Context<Self>) {
        self.place = if row.place.is_empty() {
            let folders = row.path.rsplit_once('/').map_or("", |(place, _)| place);
            let parts = [own.top.as_str()].into_iter().chain(folders.split('/')).filter(|part| !part.is_empty());
            parts.collect::<Vec<_>>().join(" › ")
        } else {
            row.place.clone()
        };
        (self.row, self.of, self.file, self.writes) = (row, of, file, !own.on_save.is_none());
        self.tools.clone_from(&own.file_tools);
        self.get(cx);
        (self.facts, self.learning) = (Vec::new(), Task::ready(()));
        let Some(got) = facts.map(|facts| self.fetches.whole(facts, None, cx)) else { return };
        let lang = self.lang.clone();
        self.learning = cx.spawn(async move |own, cx| {
            let facts = got.await.and_then(|facts| read(&facts, &lang).map_err(|error| error.to_string()));
            // quiet: it was closed
            let _ = own.update(cx, |own, cx| {
                match facts {
                    Ok(facts) => own.facts = facts,
                    // quiet: the file is shown, and why it can't be read is said there
                    Err(why) => eprintln!("paperboard: what's known of a file can't be read: {why}"),
                }
                cx.notify();
            });
        });
    }

    /// How it's listed now.
    pub fn row_is(&mut self, row: Rc<FileRow>, cx: &mut Context<Self>) {
        let is_other = (row.size, row.modified) != (self.row.size, self.row.modified);
        self.row = row;
        if is_other {
            self.renew(cx);
            cx.notify();
        }
    }

    fn set_tools(&self, cx: &mut Context<Self>) {
        let ours = |node: &Node| match node {
            Node::PaperButton(own) => PaperButton { on_click: Action::new(Does::Theirs(own.on_click.clone())), ..own.clone() }.into(),
            other => other.clone(),
        };
        let mut children: Vec<Node> = self.save_tool(cx).into_iter().chain(self.tools.iter().map(ours)).collect();
        children.extend(nodes![PaperButton {
            size: ControlSize::Small,
            on_click: Action::new(Does::Close),
            children: nodes![PaperIcon { symbol: "close".into(), ..Default::default() }, WORDS.get(&self.lang, "close", &[])],
            ..Default::default()
        }]);
        let root = PaperFlex { direction: FlexDirection::Row, gap: PaperSpacing::Half, children, ..Default::default() };
        self.buttons.update(cx, |own, cx| own.show(root.into(), cx));
    }

    /// A card that says what it is, for one that can't be shown.
    fn show_kind(&mut self, cx: &mut Context<Self>) {
        // What runs isn't opened by a click here
        let opens = !matches!(look(&self.row).kind, "file" | "code");
        let words = format!("{} · {}", kind(&self.row, &self.lang), amount(&self.row, &self.lang));
        self.set_card(look(&self.row).symbol, self.row.name().into(), words, opens.then_some(("open", Does::Open)), cx);
    }

    pub fn get(&mut self, cx: &mut Context<Self>) {
        let reads = reads(&self.row);
        // Whether one that isn't known is text can only be seen in it
        let kinds =
            matches!(reads, Some(Reads::Text | Reads::Document)) || reads.is_none() && matches!(look(&self.row).kind, "file" | "code" | "text" | "markdown");
        let writes = self.writes && kinds && self.row.size.is_some_and(|size| size <= WRITTEN_MOST);
        self.shown = Shown::Loading(Instant::now());
        self.set_tools(cx);
        if reads.is_none() && !writes {
            return self.show_kind(cx);
        }
        let upto = (!writes && !matches!(reads, Some(Reads::Pictures(_)))).then_some(TEXT);
        let got = self.fetches.whole(self.file.clone(), upto, cx);
        let is_cut = self.row.size.is_some_and(|size| size > TEXT);
        self.getting = cx.spawn(async move |own, cx| {
            let got = match got.await {
                Ok(file) if writes => {
                    // quiet: it was closed
                    let Ok(left) = own.update(cx, |own, cx| (!own.write_in(file.clone(), cx)).then_some(file)) else { return };
                    let Some(file) = left else { return };
                    Ok(file)
                }
                got => got,
            };
            let Some(reads) = reads else {
                // quiet: the same
                return drop(own.update(cx, |own, cx| own.show_kind(cx)));
            };
            let (why, button) = match got {
                Ok(file) => match make(reads, file, is_cut, cx).await {
                    // quiet: it was closed
                    Ok(made) => return drop(own.update(cx, |own, cx| own.arrive(made, is_cut, cx))),
                    Err(error) => {
                        eprintln!("paperboard: a file couldn't be read: {error}");
                        // Another program may make more of it
                        (None, ("open", Does::Open))
                    }
                },
                Err(why) => (Some(why), ("again", Does::Again)),
            };
            // quiet: it was closed
            let _ = own.update(cx, |own, cx| {
                let title = own.say_of("failed", &[("name", &own.row.name())]);
                own.set_card("error", title, why.unwrap_or_else(|| own.say("damaged")), Some(button), cx);
            });
        });
        cx.notify();
    }

    fn arrive(&mut self, made: Made, is_cut: bool, cx: &mut Context<Self>) {
        let note = if is_cut { self.say_of("cut", &[("size", &(TEXT / 1024 / 1024))]) } else { String::new() };
        let lang = self.lang.clone();
        self.shown = match made {
            Made::Photo(own) => Shown::Photo(cx.new(|_| Photo::new(own, lang))),
            Made::Pages(own) => Shown::Pages(cx.new(|_| Pages::new(own, lang))),
            Made::Text(text) => {
                let lines = text.lines().count().max(1);
                let name = self.row.name().to_string();
                let input = cx.new(|cx| {
                    let mut own = Input::code(&name, text.replace("\r\n", "\n"), lang, cx);
                    own.only_read();
                    own
                });
                Shown::Text(input, lines, note.into())
            }
            Made::Document(blocks) => Shown::Document(Document::new(blocks, note.into())),
            Made::Sheet(sheet) => {
                let count = |rows: usize| grouped(&lang, rows as u64);
                let note = match sheet.more {
                    _ if is_cut => self.say_of("firstRows", &[("count", &count(sheet.rows.len()))]),
                    0 => String::new(),
                    more => self.say_of("someRows", &[("shown", &count(sheet.rows.len())), ("total", &count(sheet.rows.len() + more))]),
                };
                Shown::Sheet(Sheet::new(sheet, note.into()))
            }
        };
        cx.notify();
    }

    fn set_card(&mut self, symbol: &str, title: String, description: String, button: Option<(&str, Does)>, cx: &mut Context<Self>) {
        let button = button.map(|(words, does)| PaperButton { on_click: Action::new(does), children: nodes![self.say(words)], ..Default::default() });
        let children = button.map_or(Vec::new(), |button| nodes![button]);
        let card = PaperEmptyState { icon: symbol.into(), title, description, children };
        self.card.update(cx, |own, cx| own.show(card.into(), cx));
        (self.shown, self.getting) = (Shown::Card, Task::ready(()));
        cx.notify();
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let (own, held) = (&event.keystroke, event.keystroke.modifiers);
        if self.ask {
            return;
        }
        if let Shown::Writing(writing) = &self.shown {
            let main = if cfg!(target_os = "macos") { held.platform } else { held.control };
            if main && own.key == "s" {
                cx.stop_propagation();
                return self.save(None, cx);
            }
            // What's typed isn't for this
            if writing.input.focus_handle(cx).is_focused(window) && own.key != "escape" {
                return;
            }
        }
        if let Shown::Text(text, ..) = &self.shown
            && own.key == "f"
            && if cfg!(target_os = "macos") { held.platform } else { held.control }
        {
            cx.stop_propagation();
            return text.update(cx, |own, cx| own.open_find(cx));
        }
        if held.control || held.alt || held.platform {
            return;
        }
        let step = match own.key.as_str() {
            "escape" | "space" => None,
            "left" | "up" => Some(-1),
            "right" | "down" => Some(1),
            key => {
                return match &self.shown {
                    Shown::Photo(photo) => photo.update(cx, |own, cx| own.key(key, cx)),
                    Shown::Pages(pages) => pages.update(cx, |own, cx| own.key(key, cx)),
                    _ => {}
                };
            }
        };
        cx.stop_propagation();
        let owner = self.owner.clone();
        // quiet: the files aren't in view anymore
        cx.defer(move |cx| {
            let to = step.map_or(Leave::Close, Leave::Step);
            drop(owner.update(cx, |own, cx| own.leave_preview(to, cx)))
        });
    }

    fn draw_details(&self, theme: Theme, narrow: bool) -> Div {
        let say = |key: &str| WORDS.get(&self.lang, &format!("files.{key}"), &[]);
        let own = &self.row;
        let lines =
            [("kind", kind(own, &self.lang)), ("size", amount(own, &self.lang)), ("modified", exact(own.modified, &self.lang)), ("place", self.place.clone())];
        let lines = lines.into_iter().filter(|(_, value)| !value.is_empty()).map(|(key, value)| (say(key), value));
        let facts = self.facts.iter().map(|own| (own.label.clone(), own.value.clone()));
        let lines = facts.chain(lines).enumerate().map(|(place, (label, value))| {
            div()
                .flex()
                .gap(px(t::UIGAP))
                .py(px(t::UIGAP_HALF))
                .when(place > 0, |own| own.border_t_1().border_color(theme.border))
                .child(div().flex_none().w(px(t::SIZE_FIELD_SMALL)).font_weight(FontWeight::BOLD).text_color(theme.text_muted).child(label))
                .child(div().flex_1().min_w_0().child(value))
        });
        div()
            .flex_none()
            .map(|own| if narrow { own.w_full() } else { own.w(px(t::SIZE_SIDEBAR * 2.)).self_start() })
            .px(px(t::UIGAP))
            .py(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS))
            .bg(theme.surface_raised)
            .shadow(vec![element_shadow()])
            .text_size(px(t::TEXT_SIZE_2))
            .children(lines)
    }
}

/// What a file was read as, away from where windows are drawn.
enum Made {
    Photo(photo::Read),
    Pages(pictures::Pages),
    Text(String),
    Document(Vec<document::Block>),
    Sheet(sheet::Rows),
}

async fn make(reads: Reads, file: Vec<u8>, is_cut: bool, cx: &AsyncApp) -> pictures::Result<Made> {
    let work = async move {
        let text = |file: Vec<u8>| {
            let text = String::from_utf8_lossy(&file).into_owned();
            text.strip_prefix('\u{feff}').map(String::from).unwrap_or(text)
        };
        Ok(match reads {
            Reads::Pictures(Kind::Pages) => Made::Pages(pictures::Pages::read(file)?),
            Reads::Pictures(Kind::Drawing) => Made::Photo(photo::Read::drawing(&file)?),
            Reads::Pictures(Kind::Photo) => Made::Photo(photo::Read::photo(&file)?),
            Reads::Text => Made::Text(text(file)),
            Reads::Document => Made::Document(document::read(&text(file))),
            Reads::Sheet => Made::Sheet(sheet::Rows::read(&text(file), is_cut)),
        })
    };
    cx.background_executor().spawn(work).await
}

/// A small button that isn't the panel's, over what's shown.
fn tool(
    symbol: &'static str,
    words: &str,
    ink: Rgba,
    able: bool,
    window: &mut Window,
    cx: &mut App,
    press: impl Fn(&mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let over = window.use_keyed_state((symbol, 0_usize), cx, |_, _| false);
    let to = f32::from(u8::from(able && *over.read(cx)));
    let share = toward((symbol, 1_usize), to, to, t::SHORT_TRANSITION, EASE, window, cx);
    div()
        .id(symbol)
        .role(Role::Button)
        .aria_label(words.to_string())
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(t::FIELD_SIZE_SMALL))
        .rounded(px(t::CONTROL_RADIUS))
        .text_color(ink)
        .child(icon(symbol, t::ICON_SIZE_SMALL))
        .tooltip(hint(words))
        .on_hover(move |is_over, _, cx| turn(&over, *is_over, cx))
        .on_mouse_down(MouseButton::Left, |_, window, cx| {
            // So that what has the keyboard keeps it
            window.prevent_default();
            cx.stop_propagation();
        })
        .map(|own| if able { own.cursor_pointer().bg(tint(ink, 0.12 * share)) } else { own.opacity(t::OPACITY_MUTED) })
        .when(able, |own| own.on_click(move |_, window, cx| press(window, cx)))
}

/// What a viewer has at its lower edge.
fn tools(theme: Theme, children: impl IntoIterator<Item = AnyElement>) -> Div {
    let bar = div()
        .flex()
        .items_center()
        .gap(px(t::UIGAP_ONEFOURTH))
        .p(px(t::UIGAP_ONEFOURTH))
        .rounded(px(t::BORDER_RADIUS))
        .border_1()
        .border_color(theme.border)
        .bg(tint(theme.surface_raised, 0.94))
        .text_size(px(t::TEXT_SIZE_2))
        .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
        .children(children);
    div().absolute().left_0().right_0().bottom(px(t::UIGAP)).flex().justify_center().child(bar)
}

/// Has them show while the pointer is on what they're for.
fn tools_near(own: Stateful<Div>, tools: Div, window: &mut Window, cx: &mut App) -> Stateful<Div> {
    let is_near = window.use_keyed_state("near", cx, |_, _| false);
    let share = toward("tools", 0., f32::from(u8::from(*is_near.read(cx))), t::SHORT_TRANSITION, t::EASE_STANDARD, window, cx);
    let own = own.on_hover(move |is_over, _, cx| turn(&is_near, *is_over, cx));
    own.when(share > 0., |own| own.child(tools.opacity(share)))
}

fn turn(own: &Entity<bool>, to: bool, cx: &mut App) {
    own.update(cx, |own, cx| {
        *own = to;
        cx.notify();
    });
}

/// How large it's shown, and the like.
fn readout(words: String, theme: Theme) -> AnyElement {
    let own = div().min_w(px(t::CONTROL_SIZE_MEDIUM)).px(px(t::UIGAP_HALF)).text_center().whitespace_nowrap();
    own.text_color(theme.text_muted).child(words).into_any_element()
}

/// Under what's only shown in part.
fn cut(note: &SharedString, theme: Theme) -> Option<Div> {
    let own = div().flex_none().px(px(t::UIGAP_HALF)).py(px(t::UIGAP_ONEFOURTH)).rounded(px(t::BORDER_RADIUS_HALF)).bg(theme.surface_raised);
    (!note.is_empty())
        .then(|| div().flex().flex_none().justify_center().child(own.text_size(px(t::TEXT_SIZE_2)).text_color(theme.text_subtle).child(note.clone())))
}

/// A page of its own, on what's behind it. A press on it isn't one on that.
fn paper(theme: Theme) -> Div {
    div()
        .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
        .w_full()
        .max_h_full()
        .min_h_0()
        .rounded(px(t::BORDER_RADIUS))
        .border_1()
        .border_color(theme.border)
        .bg(theme.surface_raised)
}

fn column(width: f32) -> Div {
    div().flex().flex_col().justify_center().gap(px(t::UIGAP_HALF)).w_full().max_w(px(width)).h_full().min_h_0()
}

impl Render for Preview {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (theme, size) = (Theme::now(cx), crate::inside(window).size);
        let narrow = size.width < px(NARROW);
        let rim = rim(size.width);
        let shown = match &mut self.shown {
            Shown::Loading(since) if since.elapsed() < t::TINY_TRANSITION => {
                window.request_animation_frame();
                div().into_any_element()
            }
            Shown::Loading(_) => loader("loading".into(), paper::LoaderStatus::Indeterminate, t::CONTROL_SIZE_LARGE, None, theme, window, cx),
            Shown::Card => column(t::SIZE_PANEL_SMALL).child(paper(theme).child(self.card.clone())).into_any_element(),
            Shown::Photo(own) => div().size_full().child(own.clone()).into_any_element(),
            Shown::Pages(own) => div().size_full().child(own.clone()).into_any_element(),
            Shown::Text(own, lines, note) => {
                // Fewer lines than fill the window have a page as tall as they are
                let height = px(t::TEXT_SIZE_2 * LINE) * *lines as f32 + px(t::UIGAP_DOUBLE + t::UIGAP);
                let text = own.clone();
                let copy = tool("content_copy", &WORDS.get(&self.lang, "terminal.copy", &[]), theme.text_muted, true, window, cx, move |_, cx| {
                    let text = text.read(cx).text.clone();
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                });
                // It goes by how tall the page is in the end, so that the rest can be scrolled to
                let inside = div().absolute().inset_0().child(own.clone());
                let page = paper(theme).relative().h(height).bg(theme.surface).overflow_hidden().child(inside);
                // Its scroll bar is at the edge, and this beside it
                let page = page.when(!own.read(cx).is_finding(), |page| {
                    page.child(div().absolute().top(px(t::UIGAP_HALF)).right(px(t::UIGAP_HALF + crate::scroll::GUTTER)).child(copy))
                });
                column(t::SIZE_PANEL_WIDE).child(page).children(cut(note, theme)).into_any_element()
            }
            Shown::Writing(own) => {
                let page = paper(theme).h_full().bg(theme.surface).overflow_hidden().child(own.input.clone());
                let note = own.changed.then(|| div().flex_none().on_any_mouse_down(|_, _, cx| cx.stop_propagation()).child(self.note.clone()));
                column(t::SIZE_PANEL_WIDE).children(note).child(page).into_any_element()
            }
            Shown::Document(own) => own.draw(theme, window, cx).into_any_element(),
            Shown::Sheet(own) => own.draw(theme, window, cx).into_any_element(),
        };
        let view = cx.entity();
        let details = tool("info", &self.say("details"), theme.on_color, true, window, cx, move |_, cx| {
            view.update(cx, |own, cx| {
                own.has_details = !own.has_details;
                cx.notify();
            })
        });
        let name = SharedString::from(self.row.name().to_string());
        let name = div().flex_1().min_w_0().truncate().text_size(px(t::TEXT_SIZE_2)).font_weight(FontWeight::SEMIBOLD).child(name);
        let top = div().flex().flex_none().items_center().gap(px(t::UIGAP_HALF)).text_color(theme.on_color).child(name);
        let top = top.child(details.when(self.has_details, |own| own.bg(theme.primary))).child(self.buttons.clone());
        let body = div().flex().flex_1().min_h_0().when(narrow, |own| own.flex_col().gap(px(t::UIGAP)));
        // The room for them grows as they slide in
        let is_wide = f32::from(u8::from(self.has_details));
        let share = toward("details", is_wide, is_wide, t::MID_TRANSITION, t::EASE_EMPHASIZED, window, cx);
        let details = (share > 0.).then(|| {
            let own = self.draw_details(theme, narrow).opacity(share).on_any_mouse_down(|_, _, cx| cx.stop_propagation());
            if narrow {
                return own;
            }
            let wide = t::SIZE_SIDEBAR * 2. + t::UIGAP;
            div().flex_none().w(px(wide * share)).child(div().relative().w(px(wide)).pl(px(t::UIGAP)).left(px(t::UIGAP * (1. - share))).child(own))
        });
        let body = body.child(div().flex().flex_1().min_w_0().min_h_0().items_center().justify_center().child(shown));
        let owner = self.owner.clone();
        div()
            .id("preview")
            .role(Role::Dialog)
            .aria_label(self.row.name().to_string())
            .key_context("Preview")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key))
            .occlude()
            .w(size.width)
            .h(size.height - self.top)
            .font_family(FONT)
            .text_color(theme.text)
            // What's behind it can't be blurred, so it fades into the page's color
            .child(crate::ground(tint(theme.surface, 0.8)))
            .on_any_mouse_down(|_, window, cx| {
                window.prevent_default();
                cx.stop_propagation();
            })
            // On the space around the file. quiet: the files aren't in view anymore
            .on_click(move |_, _, cx| drop(owner.update(cx, |own, cx| own.leave_preview(Leave::Close, cx))))
            .child(
                div()
                    .size_full()
                    .flex()
                    .flex_col()
                    .gap(px(t::UIGAP_HALF))
                    .p(rim)
                    .child(crate::ground(theme.scrim))
                    .child(top)
                    .children(self.ask.then(|| self.asking.clone()))
                    .child(body.children(details)),
            )
    }
}
