//! What each component looks like: `packages/paperui`'s styles, in GPUI's words.
mod bars;
pub(crate) mod beside;
mod choices;
mod files;
mod home;
mod loader;
mod map;
pub(crate) mod name;
mod order;
mod settings;
mod stops;
pub(crate) mod styled;
mod symbols;
mod widgets;

pub use choices::progress;
pub use home::BAND;
pub use loader::loader;
pub use stops::Ring;

use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    f32::consts::{FRAC_PI_2, TAU},
    hash::{DefaultHasher, Hash, Hasher},
    rc::Rc,
    time::{Duration, Instant},
};

use gpui::{prelude::FluentBuilder, *};
use paper::{Action, FlexDirection, *};
use serde_json::Value;

use crate::{
    files::{FileBrowser, document},
    input::{Input, Typed},
    motion::{EASE, Ease, risen, toward},
    scroll::{Scrolled, bar, rolls},
    tokens::{self as t, Theme},
    *,
};

/// Has someone pick a folder on this computer, and writes where it is.
fn pick_folder(input: Entity<Input>, act: view::Act, lang: SharedString, cx: &mut App) {
    let chosen = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: None });
    cx.spawn(async move |cx| {
        let chosen = chosen.await;
        cx.update(|cx| match chosen {
            Ok(Ok(Some(paths))) => {
                let Some(path) = paths.first() else { return };
                let text = input.update(cx, |input, cx| {
                    input.set(path.display().to_string(), cx);
                    input.tell()
                });
                let on = input.read(cx).own.on_input.clone();
                act.send(&on, text, cx);
            }
            Ok(Err(error)) => {
                let title = WORDS.get(&lang, "noChooser", &[]);
                (act.0)(Out::Toast(Toast { title, message: error.to_string(), variant: ToastVariant::Danger, ..Default::default() }), cx);
            }
            // They chose nothing
            Ok(Ok(None)) | Err(_) => {}
        });
    })
    .detach();
}

/// The line between two panes, while it's dragged.
struct PaneLine(ElementId);

/// Everything drawing one frame needs.
pub(crate) struct Pen<'a, 'b> {
    view: &'a mut PaperView,
    window: &'a mut Window,
    cx: &'a mut Context<'b, PaperView>,
    theme: Theme,
    act: view::Act,
    /// Tab reaches what's drawn now. Behind a dialog it doesn't.
    tabs: bool,
    /// Nothing is over it, so the pointer resting on something explains it.
    hints: bool,
    /// A menu is open, which is over everything.
    menu: bool,
    /// The dialog that's drawn now has another one under it, and over it.
    dialogs: (bool, bool),
    seen: HashSet<ElementId>,
    streams: HashSet<u32>,
    /// Whether what's chosen in the menu that's drawn now covers it.
    pages: Option<Entity<bool>>,
    /// What the bar over the page that's being drawn calls it.
    named: String,
    /// Where someone is in what's drawn, from the top.
    stands: Vec<beside::Place>,
    /// What covers the page that's being drawn.
    over: Option<beside::Over>,
    /// The setting that's being drawn, which says what its control is for.
    setting: Option<settings::Setting>,
    /// A dialog has just opened, whose first field takes the keyboard.
    opens: bool,
    /// What's scrolled moves in this.
    scrolled: Option<ScrollHandle>,
    /// The same for a row that's scrolled across.
    across: Option<ScrollHandle>,
    /// How the items of the list are moved that's being drawn, when they can be.
    order: Option<Entity<order::Order>>,
    /// How far what's drawn is from the edges of the page it's in.
    edge: f32,
    /// The view has no more room than a phone's.
    slim: bool,
    /// Where everything but the photos themselves begins and ends in it.
    photos_edge: Pixels,
    /// Set in what's on Home.
    home: Option<home::Home>,
    /// How much room the widget has that's being drawn.
    tiled: widgets::Tiled,
    /// The menus and dialogs that are drawn.
    overs: Vec<Layer>,
    /// The one that's drawn now is on its way out.
    leaves: bool,
    /// Inside the edges of those whose round corners cut what's in them.
    cards: Rc<RefCell<Vec<Bounds<Pixels>>>>,
}

/// A menu or dialog, to go on drawing it for a moment when it isn't shown anymore.
pub(crate) struct Layer {
    node: Node,
    at: Place,
    dialogs: (bool, bool),
}

/// A component's place in the tree, or its key: what it's known by from one frame to the next.
#[derive(Clone, Copy, PartialEq)]
struct Place(u64);

impl Place {
    fn child(self, name: impl Hash) -> Self {
        let mut hash = DefaultHasher::new();
        (self.0, name).hash(&mut hash);
        Self(hash.finish())
    }

    fn id(self) -> ElementId {
        ElementId::Integer(self.0)
    }
}

impl PaperView {
    pub(crate) fn draw(&mut self, root: Option<&Node>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let (theme, act) = (Theme::now(cx), self.act());
        let of_files = |is: fn(&FileBrowser) -> bool| self.browsers.values().any(|own| is(own.read(cx)));
        let holds = |is: fn(&Node) -> bool| root.is_some_and(|root| holds(root, is));
        let modal = holds(|node| matches!(node, Node::PaperModal(_))) || of_files(FileBrowser::is_asking);
        let menu = holds(|node| matches!(node, Node::PaperContextMenu(_))) || of_files(|own| own.menu.is_some());
        self.lend_keyboard(modal || menu, window, cx);
        let mut pen = Pen {
            view: self,
            window,
            cx,
            theme,
            act,
            tabs: !modal,
            hints: !menu && !modal,
            menu,
            dialogs: (false, false),
            seen: HashSet::new(),
            streams: HashSet::new(),
            pages: None,
            named: String::new(),
            stands: Vec::new(),
            over: None,
            setting: None,
            opens: false,
            scrolled: None,
            across: None,
            order: None,
            edge: 0.,
            slim: false,
            photos_edge: px(0.),
            home: None,
            tiled: widgets::Tiled::default(),
            overs: Vec::new(),
            leaves: false,
            cards: Rc::default(),
        };
        let before = std::mem::take(&mut pen.view.overs);
        let width = crate::inside(pen.window).size.width;
        pen.has_room(width);
        let mut drawn = root.map_or_else(|| Empty.into_any_element(), |root| pen.node(root, Place(0)));
        if pen.over.is_some() {
            drawn = pen.whole(div().flex().flex_col().child(drawn)).into_any_element();
        }
        let left = pen.leave(before);
        let Pen { seen, streams, stands, overs, .. } = pen;
        self.overs = overs;
        self.touch.settle();
        self.stand(stands.into_iter().filter(|place| !place.title.trim().is_empty()).collect(), cx);
        self.tabbed = false;
        self.keep(&seen, &streams, window, cx);
        if left.is_empty() { drawn } else { div().size_full().flex().flex_col().child(drawn).children(left).into_any_element() }
    }
}

/// Before words, in the color of what they say.
fn dot(color: Rgba) -> Div {
    div().flex_none().size(px(t::UIGAP_HALF)).rounded_full().bg(color)
}

fn holds(root: &Node, wanted: impl Fn(&Node) -> bool) -> bool {
    let mut found = false;
    root.each(&mut |node| found |= wanted(node));
    found
}

/// The corners of up to four pictures that are the top of something together.
fn rounds(count: usize, corner: Pixels) -> impl Iterator<Item = Corners<Pixels>> {
    let round = move |own| if own { corner } else { px(0.) };
    (0..count).map(move |place| Corners { top_left: round(place == 0), top_right: round(place == 1 || count == 1), ..Default::default() })
}

/// Fills its box with these: one, or up to four in two columns.
fn mosaic(all: Vec<AnyElement>) -> AnyElement {
    let mut all = all.into_iter().map(|own| div().flex_1().min_w_0().child(own));
    let mut rows = Vec::new();
    while let Some(first) = all.next() {
        rows.push(div().flex_1().min_h_0().flex().gap(px(t::BORDER_WIDTH)).child(first).children(all.next()));
    }
    div().size_full().flex().flex_col().gap(px(t::BORDER_WIDTH)).children(rows).into_any_element()
}

/// Words in a row, as the web has them wherever a text isn't laid out by its own line breaks.
fn flowing(text: &str) -> SharedString {
    if text.contains('\n') { text.split_whitespace().collect::<Vec<_>>().join(" ").into() } else { text.to_string().into() }
}

/// Words that may have looks of their own.
fn styled(text: &str, theme: &Theme) -> AnyElement {
    let (words, looks) = crate::styled::shown(text, &[], theme);
    if looks.is_empty() { words.into_any_element() } else { StyledText::new(words).with_highlights(looks).into_any_element() }
}

fn space(step: PaperSpacing) -> Pixels {
    px(match step {
        PaperSpacing::None => 0.,
        PaperSpacing::Onefourth => t::UIGAP_ONEFOURTH,
        PaperSpacing::Half => t::UIGAP_HALF,
        PaperSpacing::Threefourths => t::UIGAP_THREEFOURTHS,
        PaperSpacing::Full => t::UIGAP,
        PaperSpacing::Sixfourths => t::UIGAP_SIXFOURTHS,
        PaperSpacing::Double => t::UIGAP_DOUBLE,
        PaperSpacing::Triple => t::UIGAP_TRIPLE,
        PaperSpacing::Quadruple => t::UIGAP_QUADRUPLE,
        PaperSpacing::Inset => t::INSET,
    })
}

fn length(size: PaperSize) -> Pixels {
    px(match size {
        PaperSize::Panel => t::SIZE_PANEL,
        PaperSize::PanelHeight => t::SIZE_PANEL_HEIGHT,
        PaperSize::PanelSmall => t::SIZE_PANEL_SMALL,
        PaperSize::PanelHeightSmall => t::SIZE_PANEL_HEIGHT_SMALL,
        PaperSize::PanelMedium => t::SIZE_PANEL_MEDIUM,
        PaperSize::PanelHeightMedium => t::SIZE_PANEL_HEIGHT_MEDIUM,
        PaperSize::PanelLarge => t::SIZE_PANEL_LARGE,
        PaperSize::PanelHeightLarge => t::SIZE_PANEL_HEIGHT_LARGE,
        PaperSize::PanelWide => t::SIZE_PANEL_WIDE,
        PaperSize::PanelHeightWide => t::SIZE_PANEL_HEIGHT_WIDE,
        PaperSize::Sidebar => t::SIZE_SIDEBAR,
        PaperSize::Loader => t::SIZE_LOADER,
        PaperSize::FieldSmall => t::SIZE_FIELD_SMALL,
        PaperSize::FieldMedium => t::SIZE_FIELD_MEDIUM,
        PaperSize::Field => t::SIZE_FIELD,
        PaperSize::FieldWide => t::SIZE_FIELD_WIDE,
        PaperSize::Bar => t::SIZE_BAR,
        PaperSize::CardMin => t::SIZE_CARD_MIN,
        PaperSize::SplitSide => t::SIZE_SPLIT_SIDE,
        PaperSize::MenuMax => t::SIZE_MENU_MAX,
    })
}

/// The edge of what stands out in a role's color.
fn deep(theme: &Theme, variant: PaperButtonVariant) -> Rgba {
    match variant {
        PaperButtonVariant::Primary => theme.primary_deep,
        PaperButtonVariant::Brand => theme.brand_deep,
        PaperButtonVariant::Success => theme.success_deep,
        PaperButtonVariant::Danger => theme.danger_deep,
        PaperButtonVariant::Warning => theme.warning_deep,
        PaperButtonVariant::Attention => theme.attention_deep,
        PaperButtonVariant::Extra1 => theme.extra_1_deep,
        PaperButtonVariant::Extra2 => theme.extra_2_deep,
        PaperButtonVariant::Extra3 => theme.extra_3_deep,
        PaperButtonVariant::Text | PaperButtonVariant::Outline => theme.border_strong,
    }
}

/// A role's color.
fn role(theme: &Theme, variant: PaperButtonVariant) -> Option<Rgba> {
    Some(match variant {
        PaperButtonVariant::Primary => theme.primary,
        PaperButtonVariant::Brand => theme.brand,
        PaperButtonVariant::Success => theme.success,
        PaperButtonVariant::Danger => theme.danger,
        PaperButtonVariant::Warning => theme.warning,
        PaperButtonVariant::Attention => theme.attention,
        PaperButtonVariant::Extra1 => theme.extra_1,
        PaperButtonVariant::Extra2 => theme.extra_2,
        PaperButtonVariant::Extra3 => theme.extra_3,
        PaperButtonVariant::Text | PaperButtonVariant::Outline => return None,
    })
}

/// How far what's over the page stays from the window's edges. On a phone it takes nearly all of it.
pub fn rim(window: Pixels) -> Pixels {
    px(if window <= px(600.) { t::UIGAP_HALF } else { t::UIGAP_DOUBLE })
}

pub fn shadow(y: f32, blur: f32, spread: f32, color: impl Into<Hsla>) -> BoxShadow {
    BoxShadow { color: color.into(), offset: point(px(0.), px(y)), blur_radius: px(blur), spread_radius: px(spread), inset: false }
}

/// The ring in a place that takes what's dragged over it.
pub(crate) fn drop_ring(theme: Theme) -> BoxShadow {
    BoxShadow { inset: true, ..shadow(0., 0., t::THICK_BORDER_WIDTH, theme.primary) }
}

/// `--paper-element-shadow`.
pub(crate) fn element_shadow() -> BoxShadow {
    shadow(2., 4., 0., rgba(0x0000000d))
}

/// `--paper-heavy-element-shadow`.
pub(crate) fn heavy_shadow() -> BoxShadow {
    shadow(2., 6., 1., rgba(0x00000033))
}

/// How much more of its ground a text button shows while it's held down.
const PRESSED_TINT: f32 = 0.14 / 0.08;

const DEPTH: f32 = t::EFFECT_DEPTH;

/// PaperUI's `PaperEffect`, as it looks: a sheet that never moves, and what lies on it, which slides over it. This is the sheet.
/// What's around both is what's pressed, and doesn't move either, or a press at its edge would miss.
fn sheet(color: impl Into<Hsla>, round: f32) -> Div {
    div().absolute().top(px(DEPTH)).left(px(DEPTH)).right_0().bottom_0().rounded(px(round)).bg(color.into())
}

/// And this what lies on it, by how much it's touched: it lifts by a border's width under the pointer, and a press takes it down.
/// Only by whole pixels: GPUI rounds each part of it by itself, so in between they'd come apart.
fn lifted(own: Div, share: f32, window: &Window) -> Div {
    let away = window.pixel_snap(px(-t::BORDER_WIDTH * share));
    own.mr(px(DEPTH)).mb(px(DEPTH)).left(away).top(away)
}

/// What takes it all the way down.
const PRESSED: f32 = -DEPTH / t::BORDER_WIDTH;

/// The same for a toggle's knob, which rises by less under the pointer than it lies above its track.
const PRESSES: f32 = -t::THICK_BORDER_WIDTH / (t::THICKEST_BORDER_WIDTH - t::THICK_BORDER_WIDTH);

/// How long a knob takes to get to its other place.
const SLIDES: Duration = Duration::from_millis(380);

/// In which a second click is still the one that opened a dialog.
const TWICE: Duration = Duration::from_millis(500);
const EASE_OUT: Ease = Ease(0., 0., 0.58, 1.);

/// How near to its end something still counts as being there.
const NEAR: f32 = 24.;
/// How tall the app's wizards are.
const WIZARD: f32 = 448.;

/// Opens a page in the browser, if it's one that `terminal::opens`.
pub fn browse(address: &str, cx: &mut App) {
    if crate::terminal::opens(address) {
        cx.open_url(address);
    }
}

/// A symbol someone may have picked: a glyph of the icon font by its name, in the color of the text
/// around it, or `emoji:` or `monogram:` with what to show.
pub fn icon(symbol: impl Into<SharedString>, size: f32) -> Div {
    let symbol: SharedString = symbol.into();
    let own = div().flex_none().line_height(px(size));
    let stand_in = |text: &str, share: f32| {
        let own = div().flex_none().flex().items_center().justify_center().size(px(size)).line_height(px(size));
        own.text_size(px(size * share)).whitespace_nowrap().child(SharedString::from(text.to_string()))
    };
    if let Some(emoji) = symbol.strip_prefix("emoji:") {
        stand_in(emoji, 0.76)
    } else if let Some(letters) = symbol.strip_prefix("monogram:") {
        stand_in(letters, 0.56).font_family(FONT_ROUNDED).font_weight(FontWeight::BOLD)
    } else {
        own.font_family(FONT_ICONS).font_weight(FontWeight::NORMAL).text_size(px(size)).child(symbol)
    }
}

/// A line with round ends and corners.
fn round_stroke(width: Pixels) -> PathBuilder {
    let style = StrokeOptions { line_width: f32::from(width), line_cap: LineCap::Round, line_join: LineJoin::Round, ..Default::default() };
    PathBuilder::stroke(width).with_style(PathStyle::Stroke(style))
}

/// `chevron_right`, turned by this many quarters. A letter can't be.
pub(crate) fn chevron(size: f32, turn: f32, color: impl Into<Hsla>) -> impl IntoElement {
    let color = color.into();
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let (sin, cos) = (turn * FRAC_PI_2).sin_cos();
        let unit = size / 24.;
        let at = |x: f32, y: f32| bounds.center() + point(px((x * cos - y * sin) * unit), px((x * sin + y * cos) * unit));
        let mut line = round_stroke(px(2. * unit));
        line.move_to(at(-3.3, -5.3));
        line.line_to(at(2., 0.));
        line.line_to(at(-3.3, 5.3));
        if let Ok(line) = line.build() {
            window.paint_path(line, color);
        }
    };
    canvas(|_, _, _| {}, paint).flex_none().size(px(size))
}

/// The mark after a link, `--paper-link-font-scale` of the words before it.
#[derive(IntoElement)]
struct LeadsOut(Hsla);

impl RenderOnce for LeadsOut {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let size = window.text_style().font_size.to_pixels(window.rem_size()) * 0.85;
        icon("open_in_new", f32::from(size)).text_color(self.0)
    }
}

/// Its words are a share of the size of what's around it, which is known as it's laid out.
#[derive(IntoElement)]
struct Badge {
    words: SharedString,
    icon: String,
    /// What it's on, what it says and its edge.
    colors: [Hsla; 3],
}

impl Badge {
    const SHARE: f32 = 0.88;

    fn of(own: &PaperBadge, theme: Theme) -> AnyElement {
        let role = match own.variant {
            PaperBadgeVariant::Monochrome => None,
            PaperBadgeVariant::Primary => Some(theme.primary),
            PaperBadgeVariant::Brand => Some(theme.brand),
            PaperBadgeVariant::Success => Some(theme.success),
            PaperBadgeVariant::Danger => Some(theme.danger),
            PaperBadgeVariant::Warning => Some(theme.warning),
            PaperBadgeVariant::Attention => Some(theme.attention),
            PaperBadgeVariant::Extra1 => Some(theme.extra_1),
            PaperBadgeVariant::Extra2 => Some(theme.extra_2),
            PaperBadgeVariant::Extra3 => Some(theme.extra_3),
        };
        let colors = match role {
            None => [theme.surface_sunken.into(), theme.text_subtle.into(), theme.border.into()],
            Some(role) => [tint(role, 0.12), mix(role, 0.7, theme.contrast), tint(role, 0.3)],
        };
        Badge { words: own.children.to_uppercase().into(), icon: own.icon.clone(), colors }.into_any_element()
    }
}

pub fn badge(own: &PaperBadge, theme: Theme) -> AnyElement {
    Badge::of(own, theme)
}

/// How far what something's words stand on is over its lower edge. GPUI's layout doesn't know.
fn under_words(node: &Node) -> f32 {
    /// What's over the middle of a line's height, for its size.
    const RISE: f32 = 0.329;
    match node {
        Node::PaperText(own) => {
            let size = TEXT_SIZES[usize::from(own.size.unwrap_or(preset(own.preset).0)).min(TEXT_SIZES.len() - 1)];
            (size * crate::LEADING).round() / 2. - size * RISE
        }
        Node::PaperBadge(_) => {
            let size = t::TEXT_SIZE_3 * Badge::SHARE;
            size * 1.2 / 2. + t::UIGAP_ONEFOURTH + t::BORDER_WIDTH - size * RISE
        }
        _ => 0.,
    }
}

impl RenderOnce for Badge {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let around = window.text_style().font_size.to_pixels(window.rem_size());
        let [on, ink, edge] = self.colors;
        let words = div()
            .flex()
            .flex_none()
            .mx(px(t::UIGAP_ONEFOURTH))
            .items_center()
            .gap(px(t::UIGAP_ONEFOURTH))
            .px(px(t::UIGAP_HALF))
            .py(px(t::UIGAP_ONEFOURTH))
            .rounded(px(t::BORDER_RADIUS_HALF))
            .border_1()
            .border_color(edge)
            .bg(on)
            .text_color(ink)
            .text_size(around * Self::SHARE)
            .line_height(relative(1.2))
            .font_weight(FontWeight::BOLD)
            .when(!self.icon.is_empty(), |own| own.child(icon(self.icon, t::ICON_SIZE_TINY)))
            .child(self.words);
        // As wide as its words in a column too, and still in the middle of a row
        div().flex().flex_none().items_center().child(words)
    }
}

/// What's on a `layered` icon.
pub enum Face {
    /// None while it's on its way. One that rests has no colors.
    Picture {
        own: Option<Picture>,
        rests: bool,
    },
    Symbol(&'static str),
    /// An empty place, with a dashed line around it.
    Dotted(&'static str),
}

/// A panel's icon at the size of an app's: `PaperLayeredIcon`. Its picture is a tile on another, 75
/// of its 875 further along, and the one in front moves with what's of `group`: under the pointer
/// it lifts a third of that, and a press takes it all the way down. `share` is how much it's touched.
pub fn layered(face: Face, side: Pixels, share: f32, theme: Theme, window: &Window) -> Div {
    let own = div().relative().flex_none().size(side);
    let (depth, round) = (side * (75. / 875.), side * (150. / 875.));
    let front = |face: AnyElement| {
        let away = window.pixel_snap(depth * (share / -3.));
        div().absolute().top(away).left(away).size(side).child(face)
    };
    let (symbol, behind, surface, ink, is_dotted) = match face {
        Face::Picture { own: None, .. } => return own,
        Face::Picture { own: Some(picture), rests } => {
            // The rim of the one behind goes on under the one in front, for when that lifts
            let behind = picture.clone();
            let behind = canvas(
                |_, _, _| {},
                move |bounds, (), window, _| {
                    let tile = Bounds::from_corners(bounds.origin + point(depth, depth), bounds.bottom_right());
                    let corners = Corners { bottom_right: side * (225. / 875.), ..Corners::all(round) };
                    behind.paint_that(tile, bounds, corners, rests, window);
                    behind.paint_that(tile, bounds - point(depth / 2., depth / 2.), corners, rests, window);
                },
            );
            let face = canvas(
                |_, _, _| {},
                move |bounds, (), window, _| {
                    let tile = Bounds::from_corners(bounds.origin, bounds.bottom_right() - point(depth, depth));
                    picture.paint_that(tile, bounds, Corners::all(round), rests, window);
                },
            );
            // Fainter as a whole: with an opacity of their own, the one behind would show through the one in front
            let veil = div().absolute().inset(-depth).bg(theme.surface_app.opacity(1. - t::OPACITY_DISABLED));
            let own = own.child(behind.absolute().size_full()).child(front(face.size_full().into_any_element()));
            return own.when(rests, |own| own.child(veil));
        }
        Face::Symbol(symbol) => (symbol, theme.border_strong, theme.surface_raised, theme.text_muted, false),
        Face::Dotted(symbol) => (symbol, theme.border_subtle, theme.surface, theme.text_subtle, true),
    };
    let tile = |color: Rgba| div().absolute().size(side - depth).rounded(round).bg(color);
    let behind = tile(behind).right_0().bottom_0().rounded_br(side * (225. / 875.));
    let outline = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let part = side / 875.;
        let mut line = round_stroke(part * 28.).dash_array(&[part * 50., part * 68.95]);
        let at = |x: f32, y: f32| bounds.origin + point(bounds.size.width * x, bounds.size.height * y);
        let bend = 150. / 800.;
        line.move_to(at(bend, 0.));
        for (corner, to) in [((1., 0.), (1., bend)), ((1., 1.), (1. - bend, 1.)), ((0., 1.), (0., 1. - bend)), ((0., 0.), (bend, 0.))] {
            let before = match corner {
                (1., 0.) => (1. - bend, 0.),
                (1., _) => (1., 1. - bend),
                (_, 1.) => (bend, 1.),
                _ => (0., bend),
            };
            line.line_to(at(before.0, before.1));
            line.curve_to(at(to.0, to.1), at(corner.0, corner.1));
        }
        if let Ok(line) = line.build() {
            window.paint_path(line, theme.text_faint);
        }
    };
    let face = tile(surface).flex().items_center().justify_center().text_color(ink).child(icon(symbol, f32::from(side) * 0.5));
    let face = face.when(is_dotted, |own| own.child(canvas(|_, _, _| {}, outline).absolute().inset_0()));
    own.child(behind).child(front(face.into_any_element()))
}

/// The words shown while the pointer rests on something.
pub struct Hint(SharedString);

impl Render for Hint {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::now(cx);
        let share = toward("comes", 0., 1., t::TINY_TRANSITION, t::EASE_STANDARD, window, cx);
        risen(div(), share, t::UIGAP_THIRD)
            .font_family(FONT)
            .text_size(px(t::TEXT_SIZE_2))
            .text_color(theme.text)
            .bg(theme.surface_raised)
            .border_1()
            .border_color(theme.border)
            .rounded(px(t::BORDER_RADIUS_HALF))
            .shadow(vec![heavy_shadow()])
            .px(px(t::UIGAP_THREEFOURTHS))
            .py(px(t::UIGAP_ONEFOURTH))
            .child(self.0.clone())
    }
}

pub fn hint(text: &str) -> impl Fn(&mut Window, &mut App) -> AnyView + 'static {
    let text = SharedString::from(text.to_string());
    move |_, cx| cx.new(|_| Hint(text.clone())).into()
}

/// The ring around what the keyboard is on.
impl Pen<'_, '_> {
    fn scroll(&mut self, at: Place) -> ScrollHandle {
        self.seen.insert(at.id());
        self.view.scrolls.entry(at.id()).or_default().clone()
    }

    /// Something whose round corners cut what's in it, which GPUI only does along straight lines.
    fn cuts(&self) -> impl IntoElement {
        let cards = self.cards.clone();
        canvas(move |bounds, _, _| cards.borrow_mut().push(bounds), |_, _, _, _| {}).absolute().inset_0()
    }

    /// How round what's painted there is, for the corners of the card that it's in and of the window.
    fn cut(&self) -> impl Fn(Bounds<Pixels>, &Window) -> Corners<Pixels> + 'static {
        let cards = self.cards.clone();
        move |own, window| {
            let mut round = corners_of(own, window);
            let near = |a: Pixels, b: Pixels| (a - b).abs() < px(1.);
            for card in cards.borrow().iter() {
                let (top, bottom) = (near(own.top(), card.top()), near(own.bottom(), card.bottom()));
                let (left, right) = (near(own.left(), card.left()), near(own.right(), card.right()));
                for (is_there, corner) in [
                    (top && left, &mut round.top_left),
                    (top && right, &mut round.top_right),
                    (bottom && left, &mut round.bottom_left),
                    (bottom && right, &mut round.bottom_right),
                ] {
                    if is_there {
                        *corner = px(t::BORDER_RADIUS - t::BORDER_WIDTH);
                    }
                }
            }
            round
        }
    }

    /// The color behind something in a card, or behind all that's seen of what's scrolled there.
    fn lies(&self, color: impl Into<Hsla>, scroll: Option<ScrollHandle>) -> impl IntoElement {
        let (color, cut, is_whole) = (color.into(), self.cut(), scroll.is_none());
        let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
            let own = scroll.as_ref().map_or(bounds, ScrollHandle::bounds).intersect(&window.content_mask().bounds);
            window.paint_quad(fill(own, color).corner_radii(cut(own, window)));
        };
        // One that's scrolled isn't part of what is, which it would make longer
        canvas(|_, _, _| {}, paint).absolute().when(is_whole, Styled::inset_0)
    }

    fn rolls(&mut self, own: Stateful<Div>, axis: Axis, scroll: &ScrollHandle, at: Place) -> Stateful<Div> {
        rolls(own, axis, scroll, at.child("bar").id(), self.window, self.cx)
    }

    /// Draws those that aren't shown anymore, until they've faded away. A press on one does nothing.
    fn leave(&mut self, before: Vec<Layer>) -> Vec<AnyElement> {
        (self.leaves, self.tabs, self.hints) = (true, false, false);
        self.act = view::Act(Rc::new(|_, _| {}));
        let mut left = Vec::new();
        for own in before {
            // Menus are gone at once, and one that's in another one is drawn with it
            if matches!(own.node, Node::PaperContextMenu(_)) || self.overs.iter().any(|over| over.at == own.at) {
                continue;
            }
            self.dialogs = own.dialogs;
            let drawn = self.node(&own.node, own.at);
            if self.share_of(own.at, t::EASE_EMPHASIZED) > 0. {
                left.push(drawn);
            } else {
                self.overs.retain(|over| over.at != own.at);
            }
        }
        left
    }

    /// How much of a dialog, or of the sheet under it, has come or is still there.
    fn share_of(&mut self, at: Place, comes: Ease) -> f32 {
        let (to, ease) = if self.leaves { (0., Ease(0.42, 0., 1., 1.)) } else { (1., comes) };
        toward(at.child("comes").id(), 0., to, t::SHORT_TRANSITION, ease, self.window, self.cx)
    }

    fn node(&mut self, node: &Node, at: Place) -> AnyElement {
        if matches!(node, Node::PaperModal(_) | Node::PaperContextMenu(_)) {
            self.overs.push(Layer { node: node.clone(), at, dialogs: self.dialogs });
        }
        match node {
            Node::Text(text) => div().child(SharedString::from(text)).into_any_element(),
            Node::PaperFlex(flex) => self.flex(flex, at),
            Node::PaperCard(card) => self.card(card, at),
            Node::PaperSeparator(separator) => self.separator(separator),
            Node::PaperSwatch(swatch) => self.dot(swatch),
            Node::PaperText(text) => self.text(text),
            Node::PaperCode(own) => self.code(own, at),
            Node::PaperIcon(own) => self.icon(own, t::ICON_SIZE_MEDIUM, at),
            Node::PaperBadge(badge) => Badge::of(badge, self.theme),
            Node::PaperLoader(own) => self.loader(own, at),
            Node::PaperLoaderGroup(own) => {
                let children = self.nodes(&own.children, at);
                div().flex().flex_col().flex_none().gap(px(t::UIGAP)).w(px(t::SIZE_LOADER)).max_w_full().children(children).into_any_element()
            }
            Node::PaperWizardStep(own) => self.wizard_step(own, at),
            Node::PaperMarkdown(own) => self.markdown(own, at),
            Node::PaperImage(own) => self.image(own, at),
            Node::PaperGallery(own) => self.gallery(own, at),
            Node::PaperTable(own) => self.table(own, at),
            // It's only in one of those
            Node::PaperTableRow(own) => self.table(&PaperTable { children: vec![own.clone().into()], ..Default::default() }, at),
            Node::PaperQuote(quote) => self.quote(quote, at),
            Node::PaperError(own) => self.error(own, at),
            Node::PaperPage(page) => self.page(page, at),
            Node::PaperSectionHeader(header) => self.section_header(header, at),
            Node::PaperEmptyState(state) => self.empty_state(state, at),
            Node::PaperButton(button) if button.wide && self.on_phone() => Empty.into_any_element(),
            Node::PaperButton(button) => self.grayed(button.disabled || button.busy, |own| own.button(button, at)),
            Node::PaperToggle(toggle) => self.grayed(toggle.disabled, |own| own.toggle(toggle, at)),
            Node::PaperCollapsible(own) => self.collapsible(own, at),
            Node::PaperCheckbox(checkbox) => self.grayed(checkbox.disabled, |own| own.checkbox(checkbox, at)),
            Node::PaperStyledInput(own) => self.styled_input(own, at),
            Node::PaperInput(input) => self.input(input, at),
            Node::PaperList(list) => self.list(list, at),
            Node::PaperListItem(item) => self.list_item(item, &PaperList::default(), false, at),
            Node::PaperListAction(action) => self.list_action(action, &PaperList::default(), at),
            Node::PaperListLabel(label) => self.list_label(label).into_any_element(),
            Node::PaperModal(modal) => self.modal(modal, at),
            Node::PaperContextMenu(menu) => self.menu(menu, at),
            Node::PaperContextMenuItem(item) => self.menu_item(item, false, false, at),
            // It's only in one of those
            Node::PaperContextMenuSub(_) => Empty.into_any_element(),
            Node::PaperContextMenuHeader(header) => self.menu_header(header),
            Node::PaperTerminal(terminal) => self.terminal(terminal),
            Node::PaperPageHeader(header) => self.page_header(header, at),
            Node::PaperGrid(grid) => self.grid(grid, at),
            Node::PaperMediaCard(card) => self.media_card(card, at),
            Node::PaperAvatar(avatar) => self.avatar(avatar, at, None),
            Node::PaperStatTile(tile) => self.stat_tile(tile, at),
            Node::PaperCopyButton(button) => self.copy_button(button, at),
            Node::PaperConsole(console) => self.console(console, at),
            Node::PaperLink(link) => self.link(link, at),
            Node::PaperSelector(selector) => self.selector(selector, at),
            Node::PaperSelectorItem(item) => self.selector_item(item, &PaperSelector::default(), at),
            Node::PaperSelectMenu(select) => self.select_menu(select, at),
            Node::PaperSelectMenuItem(item) => div().child(SharedString::from(&item.children)).into_any_element(),
            Node::PaperProgress(progress) => self.progress(progress, at),
            Node::PaperPanel(panel) => self.panel(panel, at),
            Node::PaperPlaces(own) => self.places(own, at),
            Node::PaperTabs(own) => self.tabs_of(own, at),
            Node::PaperSplit(split) => self.split(split, at),
            Node::PaperChip(chip) => self.chip(chip, at),
            Node::PaperSettingList(list) => self.setting_list(list, at),
            Node::PaperSettingItem(item) => self.setting_item(item, false, at),
            Node::PaperRange(range) => self.range(range, at),
            Node::PaperFileBar(own) => self.file_bar(own, at),
            Node::PaperPageBar(own) => self.page_bar(own, at),
            Node::PaperButtonGroup(own) => self.button_group(own, at),
            Node::PaperAside(own) => self.aside(own, at),
            Node::PaperFileView(own) => self.file_view(own, at),
            Node::PaperFileBrowser(own) => self.file_browser(own, at),
            Node::PaperMap(own) => self.map(own, at),
            Node::PaperWidgetGrid(own) => self.widget_grid(own, at),
            Node::PaperWidgetPreview(own) => self.widget_preview(own, at),
            // They're only in one of those
            Node::PaperWidgetTile(PaperWidgetTile { children, .. }) | Node::PaperWidgetGallery(PaperWidgetGallery { children, .. }) => {
                div().children(self.nodes(children, at)).into_any_element()
            }
            Node::PaperWidget(own) => self.widget(own, at),
            Node::PaperWidgetDot(own) => self.widget_dot(own),
            Node::PaperWidgetStat(own) => self.widget_stat(own, 1, at),
            Node::PaperWidgetStats(own) => self.widget_stats(own, at),
            Node::PaperWidgetRows(own) => self.widget_rows(own, at),
            Node::PaperWidgetMessage(own) => self.widget_message(own, at),
            Node::PaperWidgetRing(own) => self.widget_ring(own, at),
            Node::PaperWidgetTrend(own) => self.widget_trend(own, at),
            Node::PaperWidgetDrop(own) => self.widget_drop(own, at),
            Node::PaperClock(own) => self.clock(own, at),
            Node::PaperStripes(own) => self.stripes(own, at),
        }
    }

    /// Draws something without color while it can't be used.
    fn grayed(&mut self, is_off: bool, draw: impl FnOnce(&mut Self) -> AnyElement) -> AnyElement {
        let theme = self.theme;
        if is_off {
            self.theme = theme.grayed();
        }
        let drawn = draw(self);
        self.theme = theme;
        drawn
    }

    fn nodes(&mut self, nodes: &[Node], at: Place) -> Vec<AnyElement> {
        let covers = self.covers();
        let is_dialog = |node: &Node| matches!(node, Node::PaperModal(own) if !covers(own));
        let draw = |(place, node)| {
            if is_dialog(node) {
                self.dialogs = (nodes[..place].iter().any(is_dialog), nodes[place + 1..].iter().any(is_dialog));
            }
            self.node(node, key_of(node).map_or(at.child(place), |key| at.child(key)))
        };
        nodes.iter().enumerate().map(draw).collect()
    }

    fn flex(&mut self, flex: &PaperFlex, at: Place) -> AnyElement {
        let scroll = flex.scrollable.then(|| self.scroll(at));
        if let (Some(number), Some(scroll)) = (flex.at_end, &scroll) {
            let now = (number, flex.children.last().and_then(key_of).unwrap_or_default().to_string());
            let before = self.view.ends.insert(at.id(), now.clone());
            let was_there = || scroll.max_offset().y + scroll.offset().y < px(NEAR);
            if before.is_none_or(|own| own.0 != now.0 || own.1 != now.1 && was_there()) {
                scroll.scroll_to_bottom();
            }
        }
        let before = (self.tabs, self.hints);
        if flex.inert {
            (self.tabs, self.hints) = (false, false);
        }
        let mut children = self.within(scroll.as_ref(), |own| own.nodes(&flex.children, at));
        (self.tabs, self.hints) = before;
        if flex.align == Align::Baseline {
            let under: Vec<f32> = flex.children.iter().map(under_words).collect();
            let most = under.iter().copied().fold(0., f32::max);
            children = children.into_iter().zip(under).map(|(child, own)| div().min_w_0().mb(px(most - own)).child(child).into_any_element()).collect();
        }
        let background = flex.background.map(|surface| match surface {
            PaperBackgroundSurface::SurfaceRaised => self.theme.surface_raised,
            PaperBackgroundSurface::Surface => self.theme.surface,
            PaperBackgroundSurface::SurfaceSunken => self.theme.surface_sunken,
            PaperBackgroundSurface::SurfaceApp => self.theme.surface_app,
            PaperBackgroundSurface::SurfaceInset => self.theme.surface_inset,
            PaperBackgroundSurface::SurfaceElement => self.theme.surface_element,
        });
        if flex.panes {
            return self.panes(flex.direction == FlexDirection::Row && !self.on_phone(), children, at);
        }
        div()
            .id(at.id())
            .flex()
            .map(|own| if flex.direction == FlexDirection::Row { own.flex_row() } else { own.flex_col() })
            .map(|own| match flex.align {
                Align::Stretch => own.items_stretch(),
                Align::Start => own.items_start(),
                Align::Center => own.items_center(),
                Align::End => own.items_end(),
                // Each has the room under it that brings its words to one line
                Align::Baseline => own.items_end(),
            })
            .map(|own| match flex.justify {
                Justify::Start => own.justify_start(),
                Justify::Center => own.justify_center(),
                Justify::End => own.justify_end(),
                Justify::SpaceBetween => own.justify_between(),
            })
            .gap(space(flex.gap))
            .px(space(flex.padding_x.unwrap_or(flex.padding)))
            .py(space(flex.padding_y.unwrap_or(flex.padding)))
            .when_some(background, |own, color| own.bg(color))
            .when_some(flex.width, |own, width| own.w(length(width)).flex_none())
            .when_some(flex.height, |own, height| own.h(length(height)).flex_none())
            .when(flex.wrap, |own| own.flex_wrap())
            .when(flex.grow || flex.up_to.is_some() && self.slim, |own| own.flex_1().min_w_0().min_h_0())
            .when_some(flex.up_to.filter(|_| !self.slim), |own, width| own.flex_basis(length(width)).flex_shrink(1.).min_w_0())
            .when_some(flex.share, |own, share| own.flex_grow(f32::from(share)).flex_shrink(1.).min_w_0())
            .when_some(flex.min_width, |own, width| own.min_w(length(width)))
            .when_some(flex.min_height, |own, height| own.min_h(length(height)))
            .children(children)
            .when_some(scroll, |own, scroll| {
                let axis = if flex.direction == FlexDirection::Row { Axis::Horizontal } else { Axis::Vertical };
                self.rolls(own, axis, &scroll, at)
            })
            // What covers it has every press
            .when(flex.inert, |own| own.relative().opacity(t::OPACITY_DISABLED).child(div().absolute().inset_0().occlude()))
            .into_any_element()
    }

    /// The line between two of them can be dragged.
    fn panes(&mut self, across: bool, children: Vec<AnyElement>, at: Place) -> AnyElement {
        let (id, border) = (at.id(), self.theme.border);
        let two = children.len() == 2;
        let first = if two { self.view.shares.get(&id).copied().unwrap_or(0.5) } else { 1. };
        let (cursor, least) = (if across { CursorStyle::ResizeLeftRight } else { CursorStyle::ResizeUpDown }, px(t::SIZE_FIELD));
        let panes = children.into_iter().enumerate().map(|(place, child)| {
            let own = div().relative().flex().flex_grow(if place == 0 { first } else { 1. - first }).flex_shrink(1.).flex_basis(px(0.)).min_w_0().min_h_0();
            let own = own.when(two, |own| if across { own.min_w(least) } else { own.min_h(least) }).border_color(border).child(child);
            let own = own.when(place > 0, |own| if across { own.border_l_1() } else { own.border_t_1() });
            own.when(two && place > 0, |own| {
                let line = div().id(at.child("line").id()).absolute().occlude().cursor(cursor);
                let line = if across { line.h_full().w(px(t::UIGAP_HALF)) } else { line.w_full().h(px(t::UIGAP_HALF)) };
                let line = if across { line.left(px(-t::UIGAP_ONEFOURTH)) } else { line.top(px(-t::UIGAP_ONEFOURTH)) };
                own.child(line.on_drag(PaneLine(id.clone()), |_, _, _, cx| cx.new(|_| Empty)))
            })
        });
        let own = div().id(id.clone()).flex().flex_1().min_w_0().min_h_0();
        let own = if across { own.flex_row() } else { own.flex_col() }.children(panes);
        own.on_drag_move(self.cx.listener(move |view, event: &DragMoveEvent<PaneLine>, window, cx| {
            if event.drag(cx).0 != id {
                return;
            }
            cx.set_active_drag_cursor_style(cursor, window);
            let inside = event.event.position - event.bounds.origin;
            let (at, all) = if across { (inside.x, event.bounds.size.width) } else { (inside.y, event.bounds.size.height) };
            let least = (least / all).min(0.5);
            view.shares.insert(id.clone(), (at / all).clamp(least, 1. - least));
            cx.notify();
        }))
        .into_any_element()
    }

    fn page(&mut self, page: &PaperPage, at: Place) -> AnyElement {
        let scroll = self.scroll(at);
        let (narrow, measure) = self.is_narrow(beside::PANEL, at);
        let photos = page.width == PageWidth::Photos;
        let around = match narrow {
            _ if photos => f32::from(self.photos_edge),
            true => t::UIGAP,
            false => t::UIGAP_DOUBLE,
        };
        let fills = page.fill == PageFill::Always || page.fill == PageFill::Wide && !narrow;
        self.edge = around;
        let children = self.within((!fills).then_some(&scroll), |own| own.nodes(&page.children, at));
        self.edge = 0.;
        let width = match page.width {
            PageWidth::Normal => Some(t::PAGE_WIDTH),
            PageWidth::Wide => Some(t::PAGE_WIDTH_WIDE),
            PageWidth::Full | PageWidth::Photos => None,
        };
        let column = div().flex().flex_col().w_full().when_some(width, |own, width| own.max_w(px(width))).p(px(around)).gap(px(t::UIGAP));
        let column = column.when(photos, |own| own.pt(px(t::UIGAP_SIXFOURTHS)).pb(px(t::UIGAP_DOUBLE)).gap(px(t::UIGAP * 2.5))).children(children);
        let own = div().id(at.id()).relative().flex().flex_col().items_center().flex_1().min_h_0().child(measure);
        let own = if photos { own.child(ground(self.theme.surface)) } else { own };
        match fills {
            true => own.child(column.flex_1().min_h_0()).into_any_element(),
            false => self.rolls(own.child(column.flex_none().min_h_full()), Axis::Vertical, &scroll, at).into_any_element(),
        }
    }

    fn section_header(&mut self, header: &PaperSectionHeader, at: Place) -> AnyElement {
        let actions = self.nodes(&header.children, at);
        let theme = self.theme;
        if header.quiet {
            let title = self.text(&PaperText { preset: PaperTextPreset::Label, truncate: true, children: header.title.clone(), ..Default::default() });
            let own = div().flex().flex_none().w_full().items_center().justify_between().gap(px(t::UIGAP)).min_h(px(t::CONTROL_SIZE_SMALL));
            // The words of its button end where the page does
            return own.child(title).child(div().flex().flex_none().mr(px(-t::UIGAP)).children(actions)).into_any_element();
        }
        let front = self.nodes(&header.front, at.child("front"));
        let (size, weight) = preset(PaperTextPreset::Heading);
        let title = div().min_w_0().truncate().text_size(px(TEXT_SIZES[usize::from(size)])).font_weight(FontWeight(weight));
        div()
            .flex()
            .flex_none()
            .w_full()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .pl(px(t::UIGAP))
            .text_color(theme.text_subtle)
            .when(!header.icon.is_empty(), |own| own.child(icon(header.icon.clone(), t::ICON_SIZE_MEDIUM)))
            .children(front)
            .child(
                div().flex_1().min_w_0().flex().items_center().gap(px(t::UIGAP_HALF)).child(title.child(SharedString::from(&header.title))).children(
                    header.count.map(|count| {
                        Badge::of(&PaperBadge { variant: PaperBadgeVariant::Monochrome, children: count.to_string(), ..Default::default() }, theme)
                    }),
                ),
            )
            .children(actions)
            .into_any_element()
    }

    fn page_header(&mut self, header: &PaperPageHeader, at: Place) -> AnyElement {
        let actions = self.nodes(&header.children, at);
        let theme = self.theme;
        // The bar says it already
        let is_named = header.title.trim().to_lowercase() == self.named.trim().to_lowercase();
        let alone = is_named && header.subtitle.is_empty();
        if alone && actions.is_empty() {
            return Empty.into_any_element();
        }
        let (size, weight) = preset(PaperTextPreset::Title);
        let title = div().text_size(px(TEXT_SIZES[usize::from(size)])).font_weight(FontWeight(weight)).child(SharedString::from(&header.title));
        let subtitle = (!header.subtitle.is_empty()).then(|| {
            let words = div().min_w_0().child(SharedString::from(&header.subtitle));
            let line = div().flex().items_center().gap(px(t::UIGAP_HALF)).text_size(px(t::TEXT_SIZE_3)).text_color(theme.text_subtle);
            line.children(header.status.map(|role| dot(theme.role(role)))).child(words)
        });
        let words = div().flex().flex_col().min_w_0().gap(px(t::UIGAP_ONEFOURTH)).when(!is_named, |own| own.child(title)).children(subtitle);
        let heading = div()
            .flex()
            .items_center()
            .gap(px(t::UIGAP_THREEFOURTHS))
            .min_w_0()
            .flex_grow(1.)
            .flex_basis(px(t::SIZE_FIELD))
            .when(!header.icon.is_empty() && !is_named, |own| {
                // An icon is a letter in the browser, on a line of its own height
                own.min_h(px(t::ICON_SIZE_HUGE * 1.2)).child(icon(header.icon.clone(), t::ICON_SIZE_HUGE).text_color(theme.primary_ink))
            })
            .child(words);
        let row = div().flex().flex_wrap().items_center().gap(px(t::UIGAP_HALF));
        let row = match alone || self.slim {
            true => row.flex_1().min_w_0().children(actions.into_iter().map(|action| div().flex().flex_col().flex_auto().min_w_0().child(action))),
            false => row.children(actions),
        };
        div()
            .flex()
            .flex_none()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap(px(t::UIGAP))
            .w_full()
            .p(px(t::UIGAP))
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .when(!alone, |own| own.child(heading))
            .when(!header.children.is_empty(), |own| own.child(row))
            .into_any_element()
    }

    fn grid(&mut self, grid: &PaperGrid, at: Place) -> AnyElement {
        if grid.across {
            return self.row_across(grid, at);
        }
        let children = self.nodes(&grid.children, at);
        let gap = grid.gap.map_or(t::UIGAP, |gap| f32::from(space(gap)));
        let own = div().id(at.id()).relative().w_full().flex_none().grid().gap(px(gap));
        let (columns, own) = match grid.phone.filter(|_| self.slim).or(grid.columns) {
            Some(columns) => (columns.into(), own),
            None => {
                let least = grid.min.map_or(t::GRID_MIN, |size| f32::from(length(size)));
                let (fit, measure) = self.by_room(at, move |width| (((f32::from(width) + gap) / (least + gap)) as u16).max(1));
                (if grid.fit { fit.min(children.len() as u16).max(1) } else { fit }, own.child(measure))
            }
        };
        let rows = children.len().div_ceil(columns.into()) as u16;
        own.grid_cols(columns)
            .when(grid.even, |own| own.grid_rows_min_content(rows))
            .children(children.into_iter().zip(&grid.children).map(|(child, node)| {
                // Cards beside each other are as tall as the tallest
                div().min_w_0().flex().when(!matches!(node, Node::PaperCard(_)), |own| own.flex_col()).child(child)
            }))
            .into_any_element()
    }

    /// A menu opens where it's pressed with the other button.
    fn asks_menu(&self, own: Stateful<Div>, on: &Action) -> Stateful<Div> {
        if on.is_none() {
            return own;
        }
        let (act, on) = (self.act.clone(), on.clone());
        own.on_mouse_down(
            MouseButton::Right,
            self.cx.listener(move |view, event: &MouseDownEvent, window, cx| {
                window.prevent_default();
                view.pointer = event.position;
                act.send(&on, Value::Null, cx);
            }),
        )
    }

    fn row_across(&mut self, grid: &PaperGrid, at: Place) -> AnyElement {
        let (scroll, edge) = (self.scroll(at), px(self.edge));
        let before = self.across.replace(scroll.clone());
        let children = self.nodes(&grid.children, at);
        self.across = before;
        let width = grid.min.map_or(px(t::GRID_MIN), length);
        div()
            .id(at.id())
            .flex()
            .flex_none()
            .mx(-edge)
            .px(edge)
            .gap(grid.gap.map_or(px(t::UIGAP), space))
            .track_scroll(&scroll)
            .overflow_x_scroll()
            // The page goes on scrolling under it
            .restrict_scroll_to_axis()
            .children(children.into_iter().map(|child| div().flex_none().w(width).flex().flex_col().child(child)))
            .into_any_element()
    }

    /// Small pictures of files that fill their box together.
    fn tiles(&mut self, names: &[String], corner: Pixels) -> AnyElement {
        let names = &names[..names.len().min(4)];
        mosaic(names.iter().zip(rounds(names.len(), corner)).map(|(name, round)| self.tile(name, round)).collect())
    }

    fn tile(&self, name: &str, round: Corners<Pixels>) -> AnyElement {
        let (view, name) = (self.cx.entity(), name.to_string());
        let picture = canvas(
            move |bounds, window, cx| {
                let is_seen = bounds.intersects(&window.content_mask().bounds);
                let width = bounds.size.width * window.scale_factor();
                if is_seen { view.update(cx, |own, cx| own.tile(&name, width, cx)) } else { None }
            },
            move |bounds, picture, window, _| {
                if let Some(picture) = picture {
                    picture.paint_cover(bounds, round, window);
                }
            },
        );
        picture.size_full().into_any_element()
    }

    /// A card with a round picture, and nothing around it.
    fn round_card(&mut self, card: &PaperMediaCard, at: Place) -> AnyElement {
        let theme = self.theme;
        let size = px(t::SIZE_FIELD_SMALL);
        let tile = card.tiles.first().map(|name| div().absolute().inset_0().child(self.tile(name, Corners::all(size / 2.))));
        let ring = div().absolute().inset_0().rounded(size / 2.).border_2().border_color(tint(theme.primary, self.view.touch.over(&at.id(), self.window)));
        let face = div().relative().flex_none().size(size).rounded(size / 2.).flex().items_center().justify_center().bg(theme.surface_inset);
        let face = face.text_color(theme.text_faint).child(icon(card.symbol.clone(), t::ICON_SIZE_LARGE)).children(tile).child(ring);
        let title = div().max_w_full().truncate().text_size(px(t::TEXT_SIZE_2)).font_weight(FontWeight::SEMIBOLD).child(SharedString::from(&card.title));
        let name = if card.banner_alt.is_empty() { &card.title } else { &card.banner_alt };
        let label = [name.as_str(), &card.subtitle].into_iter().filter(|own| !own.is_empty()).collect::<Vec<_>>().join(", ");
        let (act, on, stop) = (self.act.clone(), card.on_click.clone(), self.stop(at));
        let own = self.touched(div().id(at.id()), at).role(Role::Button).aria_label(label).w(size).mx_auto().flex().flex_col().items_center();
        let own = own.gap(px(t::UIGAP_HALF)).child(face).when(!card.title.is_empty(), |own| own.child(title)).cursor_pointer();
        self.asks_menu(stop.on(own).on_click(move |_, _, cx| act.send(&on, Value::Null, cx)), &card.on_context_menu).into_any_element()
    }

    fn media_card(&mut self, card: &PaperMediaCard, at: Place) -> AnyElement {
        const BANNER: f32 = t::UIGAP * 8.;
        if card.round {
            return self.round_card(card, at);
        }
        let plain = card.plain_icon;
        let icon_size = if plain { t::CONTROL_SIZE_XLARGE } else { t::CONTROL_SIZE_LARGE };
        let theme = self.theme;
        let corner = px(t::BORDER_RADIUS - t::BORDER_WIDTH);
        let several: Vec<_> = card.banners.iter().filter_map(|own| self.view.picture_of(own, self.cx)).take(3).collect();
        let banner = self.of_theme(&card.banner, &card.banner_dark);
        let banner = match self.view.picture_of(banner, self.cx) {
            Some(own) if !several.is_empty() => {
                let all: Vec<_> = [own].into_iter().chain(several).collect();
                let rounds = rounds(all.len(), corner);
                Some(mosaic(all.into_iter().zip(rounds).map(|(own, round)| own.cover(round).into_any_element()).collect()))
            }
            Some(own) => {
                let round = Corners { top_left: corner, top_right: corner, ..Default::default() };
                Some(if card.banner_top { own.cover_top(round).into_any_element() } else { own.cover(round).into_any_element() })
            }
            None if !card.tiles.is_empty() => Some(self.tiles(&card.tiles, corner)),
            None => (!card.instead.is_empty()).then(|| {
                let instead = self.nodes(&card.instead, at.child("instead"));
                div().size_full().flex().flex_col().items_center().justify_center().children(instead).into_any_element()
            }),
        };
        // Its icon lies over the edge of that, or comes first without one
        let has_banner = !card.banner.is_empty() || !card.tiles.is_empty() || !card.instead.is_empty();
        let icon_in = icon_size - t::THICK_BORDER_WIDTH * 2.;
        let icon_of: Vec<AnyElement> = card
            .icon
            .iter()
            .map(|node| match node {
                Node::PaperAvatar(avatar) if has_banner => self.avatar(avatar, at.child("icon"), Some((icon_in, t::BORDER_RADIUS - t::THICK_BORDER_WIDTH))),
                node => self.node(node, at.child("icon")),
            })
            .collect();
        let of_card = match self.view.picture_of(&card.picture, self.cx) {
            Some(own) => {
                Some(div().flex_none().size(px(icon_size)).child(own.cover(Corners::all(px(if plain { 0. } else { t::BORDER_RADIUS })))).into_any_element())
            }
            None => (!card.symbol.is_empty()).then(|| icon(card.symbol.clone(), t::ICON_SIZE_HUGE).into_any_element()),
        };
        let icon_of: Vec<AnyElement> = icon_of.into_iter().chain(of_card).collect();
        let (over, first) = if has_banner { (icon_of, Vec::new()) } else { (Vec::new(), icon_of) };
        let badge = self.nodes(&card.badge, at.child("badge"));
        let (left, right) = (self.nodes(&card.footer_left, at.child("left")), self.nodes(&card.footer_right, at.child("right")));
        let overline = (!card.overline.is_empty()).then(|| {
            let words = div().min_w_0().truncate().child(SharedString::from(card.overline.to_uppercase()));
            let line = div().flex().items_center().gap(px(t::UIGAP_ONEFOURTH)).text_size(px(t::TEXT_SIZE_1)).font_weight(FontWeight::BOLD);
            let line = line.text_color(theme.text_subtle);
            line.when(!card.overline_icon.is_empty(), |own| own.child(icon(card.overline_icon.clone(), t::ICON_SIZE_SMALL))).child(words)
        });
        let size = if card.tiles.is_empty() { t::TEXT_SIZE_4 } else { t::TEXT_SIZE_3 };
        let title = div().text_size(px(size)).font_weight(FontWeight::BOLD).line_height(relative(1.25)).child(SharedString::from(&card.title));
        let title = title.when(card.truncate, |own| own.truncate());
        let subtitle = div().text_size(px(t::TEXT_SIZE_1)).text_color(theme.text_subtle).child(SharedString::from(&card.subtitle));
        let subtitle = subtitle.when(card.truncate, |own| own.truncate());
        let words = div().flex_1().min_w_0().flex().flex_col().gap(px(t::UIGAP_ONEFOURTH)).children(overline).child(title);
        let words = words.when(!card.subtitle.is_empty(), |own| own.child(subtitle));
        let description = div().text_size(px(t::TEXT_SIZE_2)).line_height(relative(1.45)).line_clamp(3).text_color(theme.text_subtle);
        let footer = div().flex().flex_wrap().items_center().justify_between().gap(px(t::UIGAP_HALF)).mt_auto().pt(px(t::UIGAP_HALF));
        let side = || div().flex().flex_wrap().items_center().gap(px(t::UIGAP_ONEFOURTH)).min_w_0();
        let body = div()
            .flex_1()
            .flex()
            .flex_col()
            .gap(px(t::UIGAP_HALF))
            .p(px(t::UIGAP))
            .when(!over.is_empty(), |own| own.pt(px(t::UIGAP + icon_size / 2.)))
            .when(!first.is_empty(), |own| own.child(div().flex().mb(px(t::UIGAP_HALF)).children(first)))
            .child(div().flex().items_start().justify_between().gap(px(t::UIGAP_HALF)).child(words).children(badge))
            .when(!card.description.is_empty(), |own| own.child(description.text_ellipsis().child(flowing(&card.description))))
            .when(!left.is_empty() || !right.is_empty(), |own| {
                own.child(footer.border_t_1().border_color(theme.border).child(side().children(left)).child(side().children(right)))
            });
        let picture = div().flex_none().w_full().h(px(BANNER)).rounded_t(corner).bg(theme.surface_sunken).border_b_1().border_color(theme.border);
        let picture = picture.children(banner);
        let badge_of = div()
            .absolute()
            .left(px(t::UIGAP))
            .top(px(BANNER - icon_size / 2.))
            .size(px(icon_size))
            .flex()
            .items_center()
            .justify_center()
            .when(!plain, |own| own.rounded(px(t::BORDER_RADIUS)).bg(theme.surface_raised).shadow(vec![shadow(0., 0., t::BORDER_WIDTH, theme.border)]));
        let (act, on, mut stop) = (self.act.clone(), card.on_click.clone(), self.stop(at));
        let chosen = card.selected == Some(true);
        let able = !card.disabled && !on.is_none();
        let share = if able { self.view.touch.share(&at.id(), self.window) } else { 0. };
        let outline = if able { self.view.touch.over(&at.id(), self.window) } else { 0. };
        let sinks = able && card.effect != Some(false);
        let face = div()
            .relative()
            .flex()
            .flex_col()
            .flex_grow(1.)
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(mix(theme.primary, if chosen { 1. } else { outline }, theme.border))
            .bg(theme.surface_raised)
            .when(chosen, |own| own.shadow(vec![shadow(0., 0., t::BORDER_WIDTH, theme.primary)]))
            .when(has_banner, |own| own.child(picture))
            .child(body)
            .when(!over.is_empty(), |own| own.child(badge_of.children(over)))
            .when(sinks, |own| lifted(own, share, self.window));
        div()
            .id(at.id())
            .role(Role::Button)
            .aria_label(card.title.clone())
            .when_some(card.selected, |own, on| own.aria_toggled(if on { Toggled::True } else { Toggled::False }))
            .flex()
            .flex_col()
            .flex_grow(1.)
            .when(sinks, |own| own.child(sheet(theme.border_strong, t::BORDER_RADIUS)))
            .child(stop.shows_on(face))
            .when(card.disabled, |own| own.opacity(0.5))
            .when(able, |own| {
                let own = self.view.touch.follow(stop.on(own), &at.id(), if sinks { PRESSED } else { 1. }, self.window);
                own.cursor_pointer().on_click(move |_, _, cx| act.send(&on, Value::Null, cx))
            })
            .map(|own| self.asks_menu(own, &card.on_context_menu))
            .into_any_element()
    }

    /// `fit` is a size and corners other than its own.
    fn avatar(&mut self, avatar: &PaperAvatar, at: Place, fit: Option<(f32, f32)>) -> AnyElement {
        let theme = self.theme;
        let size = match avatar.size {
            AvatarSize::Small => t::AVATAR_SIZE_SMALL,
            AvatarSize::Medium => t::AVATAR_SIZE_MEDIUM,
            AvatarSize::Large => t::AVATAR_SIZE_LARGE,
            AvatarSize::Xlarge => t::AVATAR_SIZE_XLARGE,
        };
        let round = match avatar.shape {
            AvatarShape::Circle => size / 2.,
            AvatarShape::Square => t::BORDER_RADIUS_HALF,
            AvatarShape::Sharp => 0.,
        };
        let (size, round) = fit.unwrap_or((size, round));
        let glyph = match avatar.size {
            AvatarSize::Small => t::ICON_SIZE_SMALL,
            AvatarSize::Medium => t::ICON_SIZE_MEDIUM,
            AvatarSize::Large | AvatarSize::Xlarge => t::ICON_SIZE_LARGE,
        };
        let own = div().id(at.id()).relative().flex_none().size(px(size)).rounded(px(round)).flex().items_center().justify_center();
        let own = self.asks_menu(own, &avatar.on_context_menu);
        let own = match self.view.picture_of(&avatar.src, self.cx) {
            Some(picture) => own.child(picture.cover(Corners::all(px(round)))),
            None if !avatar.tile.is_empty() => {
                let own = own.bg(theme.surface_element).text_color(theme.text_faint).child(icon(avatar.fallback_icon.clone(), glyph));
                own.child(div().absolute().inset_0().child(self.tile(&avatar.tile, Corners::all(px(round)))))
            }
            None => {
                let accent = avatar.accent.map(|accent| theme.role(accent));
                let (front, back): (Hsla, Hsla) = accent.map_or((theme.text_faint.into(), theme.surface_element.into()), |own| (own.into(), tint(own, 0.16)));
                own.bg(back).text_color(front).child(icon(avatar.fallback_icon.clone(), glyph))
            }
        };
        if avatar.on_edit.is_none() {
            return own.into_any_element();
        }
        // Over all of it, and seen while the pointer or the keyboard is on it
        let (act, on, picks, stop) = (self.act.clone(), avatar.on_edit.clone(), avatar.picks, self.stop(at.child("edit")).bare());
        let edit = div()
            .id(at.child("edit").id())
            .role(Role::Button)
            .aria_label(avatar.edit_label.clone())
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(round))
            .bg(theme.scrim)
            .text_color(theme.on_color)
            .cursor_pointer()
            .map(|own| self.warms(own, at.child("edit"), |own, share| own.opacity(share)))
            .map(|own| stop.on(own))
            .focus_visible(|style| style.opacity(1.))
            .on_click(move |_, _, cx| act.press(&on, picks, cx))
            .when(self.hints && !avatar.edit_label.is_empty(), |own| own.tooltip(hint(&avatar.edit_label)))
            .child(icon("edit", glyph));
        own.child(edit).into_any_element()
    }

    fn stat_tile(&mut self, tile: &PaperStatTile, at: Place) -> AnyElement {
        let theme = self.theme;
        let ink = tile.tone.map_or(theme.text_subtle.into(), |tone| mix(theme.role(tone), 0.7, theme.contrast));
        let value = div().text_size(px(t::TEXT_SIZE_5)).line_height(relative(1.15)).font_weight(FontWeight::BOLD).child(SharedString::from(&tile.value));
        let label = div().text_size(px(t::TEXT_SIZE_1)).font_weight(FontWeight::MEDIUM).text_color(theme.text_subtle).child(SharedString::from(&tile.label));
        let meter = tile.meter.as_ref().map(|meter| div().mt(px(t::UIGAP_ONEFOURTH)).child(self.progress(meter, at)));
        let front = div().flex_none().size(px(t::CONTROL_SIZE_MEDIUM)).flex().items_center().justify_center().text_color(ink);
        div()
            .flex()
            .flex_grow(1.)
            .items_center()
            .min_w_0()
            .gap(px(t::UIGAP_THREEFOURTHS))
            .p(px(t::UIGAP))
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .when(!tile.icon.is_empty(), |own| own.child(front.child(icon(tile.icon.clone(), t::ICON_SIZE_MEDIUM))))
            .child(div().flex_1().min_w_0().flex().flex_col().gap(px(t::UIGAP_ONEFOURTH)).child(value).child(label).children(meter))
            .into_any_element()
    }

    fn code(&mut self, own: &PaperCode, at: Place) -> AnyElement {
        let theme = self.theme;
        let copy = PaperCopyButton { text: own.children.clone(), title: self.view.say("terminal.copy"), ..Default::default() };
        let copy = self.copy_button(&copy, at.child("copy"));
        let scroll = self.scroll(at);
        let beside = if own.wrap && scroll.max_offset().y > px(0.5) { crate::scroll::GUTTER } else { 0. };
        let words = div()
            .flex()
            .flex_none()
            .items_center()
            .min_w_full()
            .min_h(px(t::CONTROL_SIZE_TINY + t::UIGAP))
            .py(px(t::UIGAP_THREEFOURTHS))
            .pl(px(t::UIGAP))
            .pr(px(t::CONTROL_SIZE_TINY + t::UIGAP))
            .when(!own.wrap, |words| words.whitespace_nowrap())
            .font_family(crate::FONT_CODE)
            .text_size(px(t::TEXT_SIZE_2))
            .font_weight(FontWeight::MEDIUM)
            .child(SharedString::from(&own.children));
        div()
            .relative()
            .w_full()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface)
            .overflow_hidden()
            .map(|code| match own.wrap {
                true => {
                    let page = div().id(at.id()).max_h(px(t::SIZE_PANEL_HEIGHT_SMALL)).child(words.block());
                    code.child(self.rolls(page, Axis::Vertical, &scroll, at))
                }
                false => code.child(self.rolls(div().id(at.id()).flex().child(words), Axis::Horizontal, &scroll, at)),
            })
            .child(div().absolute().top(px(t::UIGAP_HALF)).right(px(t::UIGAP_HALF + beside)).child(copy))
            .into_any_element()
    }

    fn collapsible(&mut self, own: &PaperCollapsible, at: Place) -> AnyElement {
        let theme = self.theme;
        let open = self.window.use_keyed_state(at.child("open").id(), self.cx, |_, _| false);
        let is_open = *open.read(self.cx);
        let to = f32::from(u8::from(is_open));
        let share = toward(at.child("opens").id(), to, to, t::MID_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let turned = toward(at.child("turns").id(), to, to, t::SHORT_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let inside = if share > 0. || is_open { self.nodes(&own.children, at) } else { Vec::new() };
        let height = self.window.use_keyed_state(at.child("height").id(), self.cx, |_, _| px(0.));
        let stop = self.stop(at);
        let touched = self.view.touch.share(&at.id(), self.window);
        let header = div()
            .id(at.id())
            .role(Role::Button)
            .aria_label(SharedString::from(&own.title))
            .aria_expanded(is_open)
            .flex()
            .items_center()
            .self_start()
            .max_w_full()
            .gap(px(t::UIGAP_HALF))
            .px(px(t::UIGAP_HALF))
            .py(px(t::UIGAP_ONEFOURTH))
            .rounded(px(t::BORDER_RADIUS))
            .cursor_pointer()
            .text_size(px(t::TEXT_SIZE_2))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(mix(theme.text, touched, theme.text_subtle))
            .bg(tint(theme.contrast, 0.04 * touched))
            .map(|own| self.touched(own, at))
            .on_click(move |_, _, cx| {
                open.update(cx, |open, cx| {
                    *open = !*open;
                    cx.notify();
                });
            })
            .child(chevron(t::ICON_SIZE_MEDIUM, turned, theme.text_faint))
            .when(!own.icon.is_empty(), |header| header.child(icon(own.icon.clone(), t::ICON_SIZE_MEDIUM)))
            .child(SharedString::from(&own.title));
        div()
            .flex()
            .flex_col()
            .min_w_0()
            .child(stop.on(header))
            .when(!inside.is_empty(), |own| {
                let tall = *height.read(self.cx);
                let measure = canvas(move |bounds, _, cx| height.update(cx, |own, _| *own = bounds.size.height), |_, _, _, _| {});
                let inside = div().relative().flex().flex_col().pt(px(t::UIGAP_HALF)).child(measure.absolute().inset_0()).children(inside);
                if share == 1. {
                    return own.child(inside);
                }
                own.child(div().relative().overflow_hidden().h(tall * share).child(inside.absolute().top_0().left_0().right_0()))
            })
            .into_any_element()
    }

    fn copy_button(&mut self, own: &PaperCopyButton, at: Place) -> AnyElement {
        let copied = self.window.use_keyed_state(at.child("copied").id(), self.cx, |_, _| 0_u32);
        let is_copied = *copied.read(self.cx) > 0;
        let symbol = if is_copied { "check" } else { "content_copy" };
        let mut button = PaperButton {
            size: ControlSize::Tiny,
            variant: own.variant,
            icon: true,
            disabled: own.disabled,
            title: if is_copied { self.view.say("copied") } else { own.title.clone() },
            children: nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }],
            ..Default::default()
        };
        if !own.label.is_empty() {
            let words = if is_copied { self.view.say("copied") } else { own.label.clone() };
            (button.size, button.icon) = (ControlSize::Medium, false);
            button.children.push(Node::Text(words));
        }
        let text = own.text.clone();
        self.button_that(&button, at, move |_, cx| {
            cx.write_to_clipboard(ClipboardItem::new_string(text.clone()));
            copied.update(cx, |copied, cx| {
                *copied += 1;
                cx.notify();
            });
            let copied = copied.downgrade();
            cx.spawn(async move |cx| {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                // quiet: it isn't in view anymore
                let _ = copied.update(cx, |copied, cx| {
                    *copied -= 1;
                    cx.notify();
                });
            })
            .detach();
        })
    }

    fn markdown(&mut self, own: &PaperMarkdown, at: Place) -> AnyElement {
        // Read once for each text
        let read = self.window.use_keyed_state(at.child(&own.text).id(), self.cx, |_, _| document::page(&own.text));
        let mut pictures = HashMap::new();
        let mut names = Vec::new();
        document::pictures(read.read(self.cx), &mut |shown| names.extend(own.pictures.get(&shown.address).map(|name| (shown.address.clone(), name.clone()))));
        for (address, name) in names {
            pictures.extend(self.view.picture_of(&name, self.cx).map(|picture| (address, picture)));
        }
        let look = document::Look { theme: self.theme, page: true, pictures: &pictures };
        let at = format!("{}", at.0);
        let own = document::stack(read.read(self.cx), &at, &look, self.window);
        own.text_size(px(t::TEXT_SIZE_3)).line_height(relative(1.45)).into_any_element()
    }

    /// The name of the picture for this theme.
    fn of_theme<'a>(&self, light: &'a String, dark: &'a String) -> &'a String {
        if self.theme.dark && !dark.is_empty() { dark } else { light }
    }

    fn gallery(&mut self, own: &PaperGallery, at: Place) -> AnyElement {
        /// How much of a narrow row one has.
        const SHARE: f32 = 0.85;
        let (theme, scroll) = (self.theme, self.scroll(at));
        let room = scroll.bounds().size.width;
        // Nothing is known of it yet when it's first drawn
        let width = if room > px(0.) { px(t::SIZE_PANEL_MEDIUM).min(room * SHARE) } else { px(t::SIZE_PANEL_MEDIUM) };
        let size = size(width, width * 0.75);
        let shots: Vec<_> = own
            .pictures
            .iter()
            .enumerate()
            .map(|(place, shot)| {
                let picture = self.view.picture_of(self.of_theme(&shot.src, &shot.dark), self.cx);
                let (act, on, stop, line) = (self.act.clone(), own.on_open.clone(), self.stop(at.child(place)), px(t::BORDER_WIDTH));
                div()
                    .id(at.child(place).id())
                    .role(Role::Button)
                    .aria_label(shot.alt.clone())
                    .relative()
                    .flex_none()
                    .w(size.width)
                    .h(size.height)
                    .border(line)
                    .border_color(theme.border_subtle)
                    .rounded(px(t::BORDER_RADIUS))
                    .bg(theme.surface_inset)
                    .cursor_pointer()
                    .map(|own| stop.on(own))
                    .on_click(move |_, _, cx| act.send(&on, place, cx))
                    .children(picture.map(|own| own.cover_top(Corners::all(px(t::BORDER_RADIUS) - line))))
            })
            .collect();
        let step = width + px(t::UIGAP);
        // Where a button brings it, from where, and since when
        let goes = self.window.use_keyed_state(at.child("goes").id(), self.cx, |_, _| None::<(Pixels, Pixels, Instant)>);
        if let Some((from, to, since)) = *goes.read(self.cx) {
            let along = if crate::is_still(self.cx) { 1. } else { (since.elapsed().as_secs_f32() / t::MID_TRANSITION.as_secs_f32()).min(1.) };
            scroll.set_offset(point(from + (to - from) * t::EASE_SYMMETRIC.at(along), scroll.offset().y));
            if along < 1. {
                self.window.request_animation_frame();
            } else {
                goes.update(self.cx, |own, _| *own = None);
            }
        }
        let mut arrow = |symbol: &str, title: &String, disabled: bool, by: Pixels| {
            let button = PaperButton {
                icon: true,
                variant: PaperButtonVariant::Text,
                title: title.clone(),
                disabled,
                children: vec![PaperIcon { symbol: symbol.into(), ..Default::default() }.into()],
                ..Default::default()
            };
            let (scroll, goes, view) = (scroll.clone(), goes.clone(), self.cx.entity_id());
            self.button_that(&button, at.child(symbol), move |_, cx| {
                goes.update(cx, |own, _| {
                    let now = scroll.offset().x;
                    // To where one begins
                    let next = (((own.map_or(now, |own| own.1) + by) / step).round() * step).clamp(-scroll.max_offset().x, px(0.));
                    *own = Some((now, next, Instant::now()));
                });
                cx.notify(view);
            })
        };
        let left = arrow("chevron_left", &own.previous, scroll.offset().x >= px(-1.), step);
        let right = arrow("chevron_right", &own.next, room > px(0.) && scroll.offset().x <= px(1.) - scroll.max_offset().x, -step);
        if room == px(0.) {
            self.window.request_animation_frame();
        }
        let row = div().id(at.id()).flex().flex_1().min_w_0().gap(px(t::UIGAP)).track_scroll(&scroll).overflow_x_scroll().restrict_scroll_to_axis();
        let shown = div().id(at.child("gallery").id()).role(Role::Region).aria_label(own.label.clone());
        shown.flex().items_center().w_full().gap(px(t::UIGAP_HALF)).child(left).child(row.children(shots)).child(right).into_any_element()
    }

    fn image(&mut self, own: &PaperImage, at: Place) -> AnyElement {
        let name = self.of_theme(&own.src, &own.dark);
        let picture = self.view.picture_of(name, self.cx);
        if own.square {
            let mut shown = div().id(at.id()).relative().flex_none().w_full().rounded(px(t::BORDER_RADIUS)).bg(self.theme.surface_inset);
            shown.style().aspect_ratio = Some(1.);
            let inside = match picture {
                Some(picture) => {
                    shown = shown.role(Role::Image).aria_label(own.alt.clone());
                    vec![div().absolute().inset_0().child(picture.cover(Corners::all(px(t::BORDER_RADIUS)))).into_any_element()]
                }
                None => {
                    let children = self.nodes(&own.children, at);
                    let middle = div().absolute().inset_0().flex().flex_col().items_center().justify_center().gap(px(t::UIGAP_HALF));
                    vec![middle.children(children).into_any_element()]
                }
            };
            return shown.children(inside).into_any_element();
        }
        let Some(picture) = picture else { return div().into_any_element() };
        let whole = picture.size() / f32::from(own.scale.unwrap_or(1).max(1));
        if own.plain {
            // Not its own width and at most all there is: what's around it would then be as high as if it had its own width
            let mut shown = div().id(at.id()).role(Role::Image).aria_label(own.alt.clone()).flex_none().w_full().max_w(whole.width);
            shown.style().aspect_ratio = Some(whole.width / whole.height);
            let corners = if own.round { Corners::all(px(t::BORDER_RADIUS)) } else { Corners::default() };
            return shown.child(picture.cover(corners)).into_any_element();
        }
        // A press shows it larger
        let open = self.window.use_keyed_state(at.child("larger").id(), self.cx, |_, _| false);
        let turn = |to: bool| {
            let open = open.clone();
            move |cx: &mut App| {
                open.update(cx, |own, cx| {
                    *own = to;
                    cx.notify();
                });
            }
        };
        let (opens, closes) = (turn(true), turn(false));
        let larger = open.read(self.cx).then(|| {
            let shown = PaperImage { plain: true, scale: None, ..own.clone() };
            let modal =
                PaperModal { title: own.alt.clone(), size: ModalSize::Full, on_close: Action::new(true), children: nodes![shown], ..Default::default() };
            let act = std::mem::replace(&mut self.act, view::Act(Rc::new(move |_, cx| closes(cx))));
            let drawn = self.node(&modal.into(), at.child("modal"));
            self.act = act;
            drawn
        });
        let stop = self.stop(at);
        let mut shown = div().id(at.id()).role(Role::Button).aria_label(own.alt.clone()).relative().flex_none().w(whole.width).max_w_full();
        shown.style().aspect_ratio = Some(whole.width / whole.height);
        let shown = shown.rounded(px(t::BORDER_RADIUS)).cursor_pointer().on_click(move |_, _, cx| opens(cx)).map(|own| stop.on(own));
        let shown = self.warms(shown, at, |own, share| own.opacity(1. - (1. - t::OPACITY_SOFT) * share));
        div().flex().flex_col().min_w_0().child(shown.child(picture.cover(Corners::all(px(t::BORDER_RADIUS))))).children(larger).into_any_element()
    }

    fn table(&mut self, own: &PaperTable, at: Place) -> AnyElement {
        type Row<'a> = (&'a String, &'a str, Option<&'a Vec<Node>>);
        let theme = self.theme;
        let more = own.children.iter().filter_map(|row| if let Node::PaperTableRow(own) = row { Some(own) } else { None });
        let words = own.rows.iter().map(|[name, value]| (name, value.as_str(), None));
        let rows: Vec<Row> = words.chain(more.map(|own| (&own.label, "", Some(&own.children)))).collect();
        // Both sides share the width by how long their longest words are, like a table in a browser
        let widest = |own: fn(&Row) -> String, weight| {
            let long = rows.iter().map(|row| {
                let line = own(row).replace('\n', " ");
                let run = TextRun {
                    len: line.len(),
                    font: Font { weight, ..font(FONT) },
                    color: theme.text.into(),
                    background_color: None,
                    underline: None,
                    strikethrough: None,
                };
                self.window.text_system().shape_line(line.into(), px(t::TEXT_SIZE_2), &[run], None).width()
            });
            f32::from(long.fold(px(0.), Pixels::max).ceil()) + t::UIGAP_THREEFOURTHS * 2.
        };
        let (name, value) = (widest(|row| row.0.clone(), FontWeight(t::WEIGHT_BOLD)), widest(|row| row.1.into(), FontWeight::NORMAL).max(t::SIZE_SIDEBAR));
        let last = rows.len().saturating_sub(1);
        let cell = || div().flex_basis(px(0.)).px(px(t::UIGAP_THREEFOURTHS)).py(px(t::UIGAP_HALF));
        let lines = rows.iter().enumerate().map(|(place, (label, words, children))| {
            let label = cell()
                .relative()
                .child(self.lies(theme.surface, None))
                .flex()
                .items_center()
                .flex_grow(name)
                .flex_shrink_0()
                .min_w(px(name))
                .child(SharedString::from(*label));
            let label = label.font_weight(FontWeight(t::WEIGHT_BOLD)).text_color(theme.text_muted).whitespace_nowrap();
            let line = at.child("line").child(place);
            let own = cell().flex_grow(value).flex_shrink(1.).min_w_0().bg(tint(theme.contrast, 0.03 * self.view.touch.over(&line.id(), self.window)));
            let own = match children {
                Some(children) => own.flex().items_center().children(self.nodes(children, at.child(place))),
                None => own.child(SharedString::from(words.to_string())),
            };
            let whole = self.touched(div().id(line.id()), line).flex().w_full();
            whole.when(place < last, |own| own.border_b_1().border_color(theme.border)).child(label).child(own)
        });
        let lines = lines.collect::<Vec<_>>();
        let own = div()
            .flex()
            .flex_col()
            .w_full()
            .flex_shrink_0()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .overflow_hidden()
            .child(self.cuts());
        own.text_size(px(t::TEXT_SIZE_2)).children(lines).into_any_element()
    }

    fn link(&mut self, own: &PaperLink, at: Place) -> AnyElement {
        let stop = self.stop(at);
        let theme = self.theme;
        let href = own.href.clone();
        div()
            .id(at.id())
            .role(Role::Link)
            .aria_label(own.children.clone())
            .flex()
            .items_center()
            // As wide as its words, in a column too
            .self_start()
            .gap(px(t::UIGAP_ONEFOURTH))
            .rounded(px(t::BORDER_RADIUS_HALF))
            .when_some(own.size, |link, step| link.text_size(px(TEXT_SIZES[usize::from(step).min(TEXT_SIZES.len() - 1)])))
            .font_weight(FontWeight(t::WEIGHT_SEMIBOLD))
            .cursor_pointer()
            .map(|own| stop.on(own))
            .map(|own| self.warms(own, at, |own, share| own.text_color(mix(theme.primary_ink, share, theme.primary)).when(share > 0., Styled::underline)))
            .on_click(move |_, _, cx| {
                cx.stop_propagation();
                browse(&href, cx);
            })
            .child(SharedString::from(own.children.clone()))
            .child(LeadsOut(theme.text_faint.into()))
            .into_any_element()
    }

    fn console(&mut self, own: &PaperConsole, at: Place) -> AnyElement {
        let console = self.view.console(&own.key, self.cx);
        console.update(self.cx, |console, cx| console.describe(own, cx));
        let lines = div().relative().flex_1().min_h_0().w_full();
        let lines = match console.read(self.cx).is_empty() {
            // Until it's known, nothing is said about it
            true if !console.read(self.cx).is_known => lines,
            true => lines.flex().items_center().justify_center().children(self.nodes(&own.empty, at.child("empty"))),
            false => lines.child(console.clone()),
        };
        let input = console.read(self.cx).input.clone();
        let input = div().flex_none().w_full().pt(px(t::UIGAP_ONEFOURTH)).child(input);
        let input = input.on_key_down(move |event, _, cx| console.update(cx, |console, cx| console.recall(event, cx)));
        div().flex().flex_col().flex_1().min_h_0().w_full().child(lines).when(own.show_input, |own| own.child(input)).into_any_element()
    }

    /// One step of a wizard, and the bar with the way on.
    fn wizard_step(&mut self, step: &PaperWizardStep, at: Place) -> AnyElement {
        let scroll = self.scroll(at);
        let children = self.within((!step.fill).then_some(&scroll), |own| own.nodes(&step.children, at));
        let footer = self.nodes(&step.footer, at.child("footer"));
        let back = self.nodes(&step.back, at.child("back"));
        let middle = div().id(at.child("middle").id()).flex().flex_col().w_full().max_w(length(step.width)).max_h_full().p(px(t::UIGAP));
        let middle = middle.children(children);
        let middle = match step.fill {
            true => middle.h_full(),
            false => self.rolls(middle.when_some(step.height, |own, height| own.h(length(height))), Axis::Vertical, &scroll, at),
        };
        // Without the keyboard it wouldn't hear Escape
        let focus = (!step.on_escape.is_none()).then(|| {
            let focus = self.window.use_keyed_state(at.child("focus").id(), self.cx, |window, cx| {
                let focus = cx.focus_handle();
                window.focus(&focus, cx);
                focus
            });
            focus.read(self.cx).clone()
        });
        let theme = self.theme;
        let dots = (step.steps > 0).then(|| {
            // They're the same ones in every step
            let mut turn = |name: &'static str, place: u8, is_on: bool, ease| {
                let to = f32::from(u8::from(is_on));
                toward((name, usize::from(place)), to, to, t::MEDIUM_TRANSITION, ease, self.window, self.cx)
            };
            let dot = |place: u8| {
                let wide = turn("dot now", place, place == step.step, t::EASE_EMPHASIZED);
                let (is_there, is_done) = (turn("dot there", place, place <= step.step, EASE), turn("dot done", place, place < step.step, EASE));
                let dot = div().h(px(t::UIGAP_HALF)).w(px(t::UIGAP_HALF + (t::UIGAP_SIXFOURTHS - t::UIGAP_HALF) * wide)).rounded_full();
                dot.bg(mix(theme.primary, is_there, theme.border_strong)).opacity(1. - (1. - t::OPACITY_MUTED) * is_done)
            };
            div().flex().flex_none().items_center().gap(px(t::UIGAP_HALF)).children((0..step.steps).map(dot))
        });
        let (act, on) = (self.act.clone(), step.on_escape.clone());
        let share = toward(at.child("comes").id(), 0., 1., t::SHORT_TRANSITION, t::EASE_EMPHASIZED, self.window, self.cx);
        div()
            .id(at.id())
            .when_some(focus, |own, focus| {
                own.track_focus(&focus).on_key_down(move |event, _, cx| {
                    if event.keystroke.key == "escape" {
                        cx.stop_propagation();
                        act.send(&on, Value::Null, cx);
                    }
                })
            })
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .child(
                div()
                    .relative()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .items_center()
                    .justify_center()
                    .when(share < 1., |own| own.opacity(share).left(px(t::UIGAP_SIXFOURTHS * (1. - share))))
                    .child(middle),
            )
            .when(!footer.is_empty(), |own| {
                // Both ends have as much room, so the dots are in the middle
                let end = || div().flex().flex_1().items_center().gap(px(t::UIGAP_HALF));
                let bar = div().flex().flex_none().items_center().p(px(t::UIGAP)).border_t_1().border_color(theme.border);
                own.child(bar.child(end().children(back)).children(dots).child(end().justify_end().children(footer)))
            })
            .into_any_element()
    }

    fn card(&mut self, card: &PaperCard, at: Place) -> AnyElement {
        let children = self.nodes(&card.children, at);
        let theme = self.theme;
        let accent = card.accent.map(|accent| theme.role(accent));
        let surface = match card.surface {
            CardSurface::Front => theme.surface,
            CardSurface::Frontest => theme.surface_raised,
            CardSurface::Back => theme.surface_sunken,
            CardSurface::Element => theme.surface_element,
            CardSurface::Transparent => rgba(0),
        };
        let (act, on) = (self.act.clone(), card.on_click.clone());
        div()
            .id(at.id())
            .flex()
            .flex_col()
            .map(|own| match (card.flex, card.shrink) {
                (true, _) => own.flex_1().min_h(card.min_height.map_or(px(0.), length)),
                (_, true) => own.flex_initial().min_h_0(),
                _ => own.flex_none(),
            })
            .w_full()
            .overflow_hidden()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(accent.map_or(theme.border.into(), |accent| tint(accent, 0.45)))
            .bg(accent.map_or(surface.into(), |accent| mix(accent, 0.05, theme.surface)))
            .p(space(card.padding.unwrap_or(PaperSpacing::Full)))
            .gap(space(card.gap))
            .child(self.cuts())
            .children(children)
            .when(!on.is_none(), |own| own.cursor_pointer().on_click(move |_, _, cx| act.send(&on, Value::Null, cx)))
            .into_any_element()
    }

    fn dot(&self, swatch: &PaperSwatch) -> AnyElement {
        let size = match swatch.size {
            AvatarSize::Small => t::SWATCH_SIZE_SMALL,
            AvatarSize::Medium => t::SWATCH_SIZE_MEDIUM,
            AvatarSize::Large | AvatarSize::Xlarge => t::SWATCH_SIZE_LARGE,
        };
        let own = u32::from_str_radix(swatch.own.trim_start_matches('#'), 16).ok().map(rgb);
        div().flex_none().size(px(size)).rounded_full().bg(own.unwrap_or_else(|| self.theme.color(swatch.color))).into_any_element()
    }

    fn separator(&self, separator: &PaperSeparator) -> AnyElement {
        let line = div().flex_none().bg(self.theme.border);
        match separator.direction {
            SeparatorDirection::Horizontal => line.h(px(t::BORDER_WIDTH)).w_full().when(!separator.flush, |own| own.my(px(t::UIGAP_HALF))),
            SeparatorDirection::Vertical if separator.flush => line.w(px(t::BORDER_WIDTH)).self_stretch(),
            SeparatorDirection::Vertical => line.w(px(t::BORDER_WIDTH)).h(px(t::ICON_SIZE_SMALL)).self_center().mx(px(t::UIGAP_HALF)),
        }
        .into_any_element()
    }

    fn text(&self, text: &PaperText) -> AnyElement {
        if text.wide && self.slim {
            return Empty.into_any_element();
        }
        let (size, weight) = preset(text.preset);
        let default = match text.preset {
            PaperTextPreset::Heading | PaperTextPreset::Section | PaperTextPreset::Hint => self.theme.text_subtle,
            PaperTextPreset::Error => self.theme.danger_ink,
            _ => self.theme.text,
        };
        let (words, looks) = match text.preset {
            PaperTextPreset::Section => (text.children.to_uppercase().into(), Vec::new()),
            _ => crate::styled::shown(&text.children, &text.colors, &self.theme),
        };
        div()
            .text_size(px(TEXT_SIZES[usize::from(text.size.unwrap_or(size)).min(TEXT_SIZES.len() - 1)] * self.tiled.zoom))
            .font_weight(FontWeight(text.weight.map_or(weight, f32::from)))
            .when(text.family == TextFamily::Code, |own| own.font_family(FONT_CODE))
            .when(text.family == TextFamily::Rounded, |own| own.font_family(FONT_ROUNDED))
            .when(text.preset == PaperTextPreset::Body, |own| own.line_height(relative(1.75)))
            .text_color(text.color.map_or(default, |color| self.theme.color(color)))
            .when(text.truncate, |own| own.min_w_0().truncate())
            .when(text.inset, |own| own.px(px(t::INSET_OUTSIDE)))
            .map(|own| match text.align {
                Align::Center => own.text_center(),
                Align::End => own.text_right(),
                Align::Start | Align::Stretch | Align::Baseline => own,
            })
            .map(|own| match looks.is_empty() {
                true => own.child(words),
                false => own.child(StyledText::new(words).with_highlights(looks)),
            })
            // As v0.5 has text with colors of its own
            .when(!text.colors.is_empty(), |own| own.line_height(relative(t::LEADING_NORMAL)))
            .into_any_element()
    }

    /// The picture of an icon that has one, in its color.
    fn shape(&mut self, own: &PaperIcon, at: Place) -> Option<Picture> {
        let picture = self.view.picture_of(&own.src, self.cx)?;
        let Some(color) = own.color.map(|color| self.theme.color(color)) else { return Some(picture) };
        // Made once for each color
        let made = self.window.use_keyed_state(at.child((&own.src, u32::from(color))).id(), self.cx, |_, _| picture.shape(color));
        Some(made.read(self.cx).clone())
    }

    fn icon(&mut self, own: &PaperIcon, size: f32, at: Place) -> AnyElement {
        let size = own.size.map_or(size, |size| match size {
            ControlSize::Tiny | ControlSize::Small => t::ICON_SIZE_SMALL,
            ControlSize::Medium => t::ICON_SIZE_MEDIUM,
            ControlSize::Large => t::ICON_SIZE_LARGE,
        });
        let size = own.text_size.map_or(size, |step| TEXT_SIZES[usize::from(step).min(TEXT_SIZES.len() - 1)]);
        if !own.src.is_empty() {
            let picture = self.shape(own, at);
            return div().flex_none().size(px(size)).children(picture.map(|own| own.cover(Corners::default()))).into_any_element();
        }
        icon(own.symbol.clone(), size).when_some(own.color, |icon, color| icon.text_color(self.theme.color(color))).into_any_element()
    }

    fn quote(&mut self, quote: &PaperQuote, at: Place) -> AnyElement {
        let children = self.nodes(&quote.children, at);
        let dismiss = PaperButton {
            size: ControlSize::Tiny,
            variant: PaperButtonVariant::Text,
            icon: true,
            title: self.view.say("dismiss"),
            on_click: quote.on_dismiss.clone(),
            children: nodes![PaperIcon { symbol: "close".into(), ..Default::default() }],
            ..Default::default()
        };
        let dismiss = (!quote.on_dismiss.is_none()).then(|| self.button(&dismiss, at.child("dismiss")));
        let theme = self.theme;
        let role = quote.variant.map(|variant| theme.role(variant));
        let accent = role.unwrap_or(theme.border_emphasis);
        let background = role.map_or(theme.surface.into(), |role| mix(role, 0.08, theme.surface_raised));
        let title = div().text_size(px(t::TEXT_SIZE_3)).font_weight(FontWeight::BOLD).child(SharedString::from(&quote.title));
        let words = div().flex_1().min_w_0().flex().flex_col().gap(px(t::UIGAP_ONEFOURTH)).when(!quote.title.is_empty(), |own| own.child(title));
        let inside = div()
            .flex()
            .map(|own| if quote.title.is_empty() { own.items_center() } else { own.items_start() })
            .gap(px(t::UIGAP))
            .p(px(t::UIGAP_SIXFOURTHS))
            .pl(px(t::UIGAP_SIXFOURTHS - t::THICKEST_BORDER_WIDTH))
            .rounded_r(px(t::BORDER_RADIUS))
            .bg(background)
            .when(!quote.icon.is_empty(), |own| {
                // An icon is a letter in the browser, on a line of its own height
                let lower = if quote.title.is_empty() { 0. } else { t::BORDER_WIDTH + t::ICON_SIZE_LARGE * 0.1 };
                own.child(icon(quote.icon.clone(), t::ICON_SIZE_LARGE).mt(px(lower)).text_color(accent))
            })
            .child(words.child(div().text_size(px(t::TEXT_SIZE_2)).font_weight(FontWeight::MEDIUM).children(children)))
            .children(dismiss);
        // The accent is what's left of the shape that the background doesn't cover
        div().flex_none().rounded(px(t::BORDER_RADIUS)).bg(accent).child(div().ml(px(t::THICKEST_BORDER_WIDTH)).child(inside)).into_any_element()
    }

    fn error(&mut self, own: &PaperError, at: Place) -> AnyElement {
        let theme = self.theme;
        let (first, rest) = own.error.split_once('\n').unwrap_or((&own.error, ""));
        let button = PaperButton {
            key: "act".into(),
            size: if own.fill { ControlSize::Medium } else { ControlSize::Small },
            disabled: own.busy,
            on_click: own.on_action.clone(),
            children: vec![Node::Text(own.action.clone())],
            ..Default::default()
        };
        let button = (!own.action.is_empty()).then(|| self.button(&button, at.child("act")));
        let details = (!rest.trim().is_empty()).then(|| {
            let code = PaperCode { children: rest.into(), wrap: true };
            let own = PaperCollapsible { title: self.view.say("details"), children: nodes![code], ..Default::default() };
            div().w_full().text_left().child(self.collapsible(&own, at.child("details")))
        });
        let words = |preset, words: &str| self.text(&PaperText { preset, children: words.into(), ..Default::default() });
        let gap = if own.fill { t::UIGAP_HALF } else { t::UIGAP_ONEFOURTH };
        let body = div()
            .flex()
            .flex_col()
            .min_w_0()
            .gap(px(t::UIGAP_ONEFOURTH))
            .child(words(PaperTextPreset::Label, &own.title))
            .when(!first.is_empty(), |own| own.child(words(PaperTextPreset::Hint, first)))
            .when_some(button, |own, button| own.child(div().flex().pt(px(gap)).child(button)))
            .children(details);
        let symbol = |size| icon("error", size).text_color(theme.danger_ink);
        let whole = div().flex().w_full();
        match own.fill {
            true => whole
                .flex_grow(1.)
                .flex_shrink_0()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(t::UIGAP_HALF))
                .px(px(t::UIGAP))
                .py(px(t::UIGAP_DOUBLE))
                .text_center()
                .child(symbol(t::ICON_SIZE_HUGE))
                .child(body.w_full().max_w(px(t::SIZE_MENU_MAX)).items_center()),
            false => whole
                .flex_none()
                .items_start()
                .gap(px(t::UIGAP_HALF))
                .px(px(t::UIGAP))
                .py(px(t::UIGAP_THREEFOURTHS))
                .border(px(t::BORDER_WIDTH))
                .border_color(theme.border)
                .rounded(px(t::BORDER_RADIUS))
                .child(symbol(t::ICON_SIZE_SMALL).pt(px(t::UIGAP_SIXTH)))
                .child(body.flex_1()),
        }
        .into_any_element()
    }

    fn empty_state(&mut self, state: &PaperEmptyState, at: Place) -> AnyElement {
        let actions = self.nodes(&state.children, at);
        self.empty_state_with(state, actions)
    }

    fn empty_state_with(&self, state: &PaperEmptyState, actions: Vec<AnyElement>) -> AnyElement {
        let theme = self.theme;
        div()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            // In the middle of the room that's left
            .flex_grow(1.)
            .flex_shrink_0()
            .w_full()
            .gap(px(t::UIGAP_HALF))
            .px(px(t::UIGAP))
            .py(px(t::UIGAP_DOUBLE))
            .text_center()
            .when(!state.icon.is_empty(), |own| own.child(icon(state.icon.clone(), t::ICON_SIZE_HUGE).text_color(theme.text_faint)))
            .child(div().text_size(px(t::TEXT_SIZE_4)).font_weight(FontWeight::SEMIBOLD).child(SharedString::from(&state.title)))
            .when(!state.description.is_empty(), |own| {
                let words = div().max_w(px(t::SIZE_PANEL_SMALL)).text_size(px(t::TEXT_SIZE_2)).text_color(theme.text_subtle);
                own.child(words.child(SharedString::from(&state.description)))
            })
            .when(!actions.is_empty(), |own| own.child(div().flex().items_center().gap(px(t::UIGAP_HALF)).mt(px(t::UIGAP_ONEFOURTH)).children(actions)))
            .into_any_element()
    }

    fn button(&mut self, button: &PaperButton, at: Place) -> AnyElement {
        if !button.href.is_empty() {
            let href = button.href.clone();
            return self.button_that(button, at, move |_, cx| browse(&href, cx));
        }
        let (act, on, picks, of) = (self.act.clone(), button.on_click.clone(), button.picks, button.of.clone());
        if of.is_empty() {
            return self.button_that(button, at, move |_, cx| act.press(&on, picks, cx));
        }
        let view = self.cx.weak_entity();
        self.button_that(button, at, move |_, cx| {
            let files = view.read_with(cx, |own, cx| own.files.values().find(|own| own.read(cx).is(&of)).map(|own| own.read(cx).refs()));
            // quiet: it's in the view that was pressed
            act.send(&on, serde_json::json!(files.ok().flatten().unwrap_or_default()), cx);
        })
    }

    /// A button that does something else than telling the panel.
    fn button_that(&mut self, button: &PaperButton, at: Place, press: impl Fn(&mut Window, &mut App) + 'static) -> AnyElement {
        let theme = self.theme;
        let (height, padding, text, glyph) = match button.size {
            ControlSize::Tiny => (t::CONTROL_SIZE_TINY, t::UIGAP_THREEFOURTHS, t::TEXT_SIZE_2, t::ICON_SIZE_SMALL),
            ControlSize::Small => (t::FIELD_SIZE_SMALL, t::UIGAP, t::TEXT_SIZE_2, t::ICON_SIZE_SMALL),
            ControlSize::Medium => (t::FIELD_SIZE_MEDIUM, t::UIGAP_SIXFOURTHS, t::TEXT_SIZE_3, t::ICON_SIZE_MEDIUM),
            ControlSize::Large => (t::FIELD_SIZE_LARGE, t::UIGAP_DOUBLE, t::TEXT_SIZE_4, t::ICON_SIZE_LARGE),
        };
        let tiny = button.size == ControlSize::Tiny;
        let fill = if button.done { Some(theme.success) } else { role(&theme, button.variant) };
        // A tiny one is only filled while it's on
        let fill = if tiny { button.pressed.filter(|on| *on).map(|_| fill.unwrap_or(theme.primary)) } else { fill };
        // One that's quickly done doesn't flash
        let spins = self.window.use_keyed_state(at.child("spins").id(), self.cx, |_, _| None::<Instant>).update(self.cx, |since, _| {
            if button.busy {
                since.get_or_insert_with(Instant::now);
            }
            *since = since.filter(|since| button.busy || since.elapsed() < t::LONG_TRANSITION);
            since.is_some()
        });
        let able = !button.disabled && !button.busy;
        let sinks = button.effect && fill.is_some();
        // Such as Stop where Start was
        let face = (button.children.clone(), button.variant, sinks);
        let measured = self.window.use_keyed_state(at.child("measured").id(), self.cx, |_, _| (face.clone(), Rc::new(Cell::new(Size::default()))));
        let measured = measured.update(self.cx, |own, _| {
            if own.0 != face {
                *own = (face, Rc::default());
                self.view.touch.replaced(&at.id());
            }
            own.1.clone()
        });
        let share = if able { self.view.touch.share(&at.id(), self.window) } else { 0. };
        let hovered = share.clamp(0., 1.);
        let (ground, ink, pressed, shrinks) = match (fill, button.variant) {
            (Some(fill), _) => {
                let ink = if fill == theme.primary { theme.on_primary } else { theme.on_color };
                let ground = if tiny { mix(theme.contrast, 0.08 * share, fill) } else { fill.into() };
                (
                    ground,
                    ink.into(),
                    if sinks {
                        PRESSED
                    } else if tiny {
                        0.14 / 0.08
                    } else {
                        -1.
                    },
                    0.05 * -share.min(0.),
                )
            }
            (None, PaperButtonVariant::Outline) => {
                (tint(theme.contrast, 0.06 * share), mix(theme.text, hovered, theme.text_subtle), 2., 0.02 * (share - 1.).max(0.))
            }
            (None, variant) => {
                let ink = match variant {
                    PaperButtonVariant::Text if tiny => mix(theme.text, hovered, theme.text_subtle),
                    _ if tiny => theme.text_subtle.into(),
                    _ => theme.text.into(),
                };
                let shrinks = if variant == PaperButtonVariant::Text { 0.02 * (share - 1.).max(0.) / (PRESSED_TINT - 1.) } else { 0. };
                (tint(theme.contrast, 0.08 * share), ink, PRESSED_TINT, shrinks)
            }
        };
        let shrinks = if sinks || measured.get().width == px(0.) { 0. } else { shrinks };
        let [height, padding, text, glyph] = [height, padding, text, glyph].map(|own| own * self.tiled.zoom * (1. - shrinks));
        let marked = spins || button.done;
        let mut children = Vec::new();
        if marked {
            children.push(if !spins {
                icon("check", glyph).into_any_element()
            } else {
                // On a color, it has that of the words
                let ink = fill.map(|fill| if fill == theme.primary { theme.on_primary } else { theme.on_color });
                let inks = ink.map_or(theme, |ink| Theme { primary: ink, surface_inset: tint(ink, 0.3).into(), ..theme });
                loader(at.child("mark").id(), LoaderStatus::Indeterminate, t::ICON_SIZE_SMALL, None, inks, self.window, self.cx)
            });
        }
        for (place, node) in button.children.iter().enumerate() {
            match node {
                Node::PaperIcon(_) if marked => {}
                // Set in a little, as a glyph has room of its own around it. PaperUI does that to no link's
                Node::PaperIcon(own) if !button.icon && button.href.is_empty() => {
                    children.push(div().mx(px(-t::UIGAP_ONEFOURTH)).child(self.icon(own, glyph, at.child(place))).into_any_element())
                }
                Node::PaperIcon(own) => children.push(self.icon(own, glyph, at.child(place))),
                Node::Text(_) if button.wide_words && self.slim => {}
                node => children.push(self.node(node, at.child(place))),
            }
        }
        let mut stop = self.stop(at);
        let round = if tiny { t::BORDER_RADIUS_HALF } else { t::CONTROL_RADIUS };
        let words: String = button.children.iter().filter_map(|node| if let Node::Text(text) = node { Some(text.as_str()) } else { None }).collect();
        let places = (!button.key.is_empty()).then(|| (self.view.places.clone(), button.key.clone()));
        let face = div()
            .relative()
            .flex()
            .items_center()
            .justify_center()
            .map(|own| if shrinks > 0. { own.flex_none().w(measured.get().width * (1. - shrinks)) } else { own.flex_1().min_w_0() })
            .h(px(height))
            .map(|own| if button.icon { own.w(px(height)) } else { own.px(px(padding)).gap(px(t::UIGAP_HALF)) })
            .rounded(px(round))
            .font_family(FONT_ROUNDED)
            .font_weight(FontWeight::MEDIUM)
            .text_size(px(text))
            .whitespace_nowrap()
            .bg(ground)
            .text_color(ink)
            .when(fill.is_none() && button.variant == PaperButtonVariant::Outline, |own| own.border_1().border_color(theme.border))
            .when(sinks, |own| lifted(own, share, self.window))
            .children(children);
        div()
            .id(at.id())
            .role(if button.href.is_empty() { Role::Button } else { Role::Link })
            .aria_label(if words.is_empty() { button.title.clone() } else { words })
            .when_some(button.pressed, |own, pressed| own.aria_toggled(if pressed { Toggled::True } else { Toggled::False }))
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .max_w_full()
            .map(|own| match shrinks > 0. {
                true => own.w(measured.get().width).h(measured.get().height),
                false => own.when(button.full_width, |own| own.w_full()),
            })
            .child(
                canvas(
                    move |bounds, _, _| {
                        if shrinks == 0. {
                            measured.set(bounds.size)
                        }
                    },
                    |_, _, _, _| {},
                )
                .absolute()
                .size_full(),
            )
            .when(sinks, |own| own.child(sheet(if able { deep(&theme, button.variant) } else { theme.border_strong }, round)))
            .child(stop.shows_on(face))
            .when(!able, |own| own.opacity(t::OPACITY_DISABLED).cursor_not_allowed())
            .when(able, |own| {
                self.view
                    .touch
                    .follow(stop.on(own).cursor_pointer(), &at.id(), pressed, self.window)
                    .when(fill.is_some() && !sinks && !tiny, |own| own.opacity(1. - 0.2 * hovered))
                    .on_click(move |_, window, cx| {
                        cx.stop_propagation();
                        press(window, cx);
                    })
            })
            .when(self.hints && !button.title.is_empty(), |own| {
                own.tooltip(hint(&if button.keybind.is_empty() {
                    button.title.clone()
                } else {
                    format!("{} ({})", button.title, self.shortcut(&button.keybind))
                }))
            })
            .when_some(places, |own, (places, key)| {
                let note = canvas(
                    move |bounds, _, _| {
                        places.borrow_mut().insert(key, bounds);
                    },
                    |_, _, _, _| {},
                );
                own.child(note.absolute().size_full())
            })
            .into_any_element()
    }

    fn toggle(&mut self, toggle: &PaperToggle, at: Place) -> AnyElement {
        let theme = self.theme;
        let stop = self.stop(at);
        let (act, on, checked) = (self.act.clone(), toggle.on_change.clone(), toggle.checked);
        // Without color and paler, like all that can't be used. Its parts lie over each other, so none can be seen through
        let ink = |color: Hsla| match toggle.disabled {
            true => mix(Rgba::from(Hsla { s: 0., ..color }), t::OPACITY_DISABLED, theme.surface_raised),
            false => color,
        };
        let to = f32::from(u8::from(checked));
        let mut goes = |name: &'static str, to: f32, time, ease| toward(at.child(name).id(), to, to, time, ease, self.window, self.cx);
        let slides = goes("slides", to, SLIDES, t::EASE_SLIDE);
        let turns = goes("turns", to, t::MID_TRANSITION, EASE);
        // It lies flat while it's held down and on its way, and rises under the pointer
        let flat = goes("flat", f32::from(u8::from(slides != to)), t::SHORT_TRANSITION, EASE);
        let touch = if toggle.disabled { 0. } else { self.view.touch.share(&at.id(), self.window) };
        let lift = (t::THICK_BORDER_WIDTH + (t::THICKEST_BORDER_WIDTH - t::THICK_BORDER_WIDTH) * touch).max(0.) * (1. - flat);
        let (lift, size) = (self.window.pixel_snap(px(lift)), px(t::CONTROL_SIZE_TINY));
        let edge = ink(mix(theme.primary_deep, turns, theme.border_strong));
        let (glyph, color) = if checked { ("check", theme.success_ink) } else { ("close", theme.text_faint) };
        let round = || div().absolute().rounded(px(t::TOGGLE_RADIUS));
        let knob = round()
            .top(-lift)
            .size(size)
            .flex()
            .items_center()
            .justify_center()
            .bg(ink(theme.on_color.into()))
            .border_2()
            .border_color(edge)
            .child(icon(glyph, t::ICON_SIZE_SMALL).font_weight(FontWeight(t::WEIGHT_EXTRABOLD)).text_color(ink(color.into())));
        let off = mix(theme.border_emphasis, 0.5, theme.surface_raised);
        let track = round().inset_0().border_1().border_color(ink(theme.border_strong.into())).bg(ink(mix(theme.primary, turns, off)));
        // What the knob rises from stays where it is
        let knob = div().absolute().top_0().left(self.window.pixel_snap(size * slides)).size(size).child(round().inset_0().bg(edge)).child(knob);
        div()
            .id(at.id())
            .role(Role::Switch)
            .aria_toggled(if checked { Toggled::True } else { Toggled::False })
            .aria_label(self.name_of(&toggle.title))
            .relative()
            .flex_none()
            .h(size)
            .w(size * 2.)
            .rounded(px(t::TOGGLE_RADIUS))
            .child(track)
            .child(knob)
            .when(self.hints && !toggle.title.is_empty(), |own| own.tooltip(hint(&toggle.title)))
            .map(|own| match toggle.disabled {
                true => own.cursor_not_allowed(),
                false => {
                    let own = self.view.touch.follow(stop.on(own).cursor_pointer(), &at.id(), PRESSES, self.window);
                    own.on_click(move |_, _, cx| act.send(&on, !checked, cx))
                }
            })
            .into_any_element()
    }

    fn input(&mut self, own: &PaperInput, at: Place) -> AnyElement {
        let theme = self.theme;
        let alone = self.setting.as_ref().is_some_and(|own| own.alone);
        // As PaperUI has them. A folder's is a field of its own there
        let gap = if own.action.is_empty() { t::UIGAP } else { t::UIGAP_HALF };
        let mut beside = self.nodes(&own.action, at.child("action"));
        let field = match own.r#type {
            InputType::Symbol => self.symbol_field(own, at),
            _ => {
                let (field, choose) = self.typed_field(own, at);
                beside.splice(0..0, choose);
                field
            }
        };
        let error = (!own.error.is_empty())
            .then(|| div().px(px(t::UIGAP)).text_size(px(t::TEXT_SIZE_2)).text_color(theme.danger_ink).child(SharedString::from(&own.error)));
        div()
            .flex()
            .flex_col()
            .gap(px(t::UIGAP_ONEFOURTH))
            .map(|field| if own.full_width || alone { field.w_full() } else { field.w(px(t::SIZE_FIELD_WIDE)) })
            .when(!own.label.is_empty(), |field| field.pt(px(name::HEIGHT / 2.)))
            .when(!own.on_escape.is_none(), |field| {
                let (act, on) = (self.act.clone(), own.on_escape.clone());
                field.on_key_down(move |event, _, cx| {
                    if event.keystroke.key == "escape" {
                        cx.stop_propagation();
                        act.send(&on, Value::Null, cx);
                    }
                })
            })
            .child(match beside.is_empty() {
                true => field,
                false => div().flex().gap(px(gap)).child(div().flex_1().min_w_0().child(field)).children(beside).into_any_element(),
            })
            .children(error)
            .into_any_element()
    }

    /// One that's typed in, and the button that has a folder picked for it.
    fn typed_field(&mut self, own: &PaperInput, at: Place) -> (AnyElement, Option<AnyElement>) {
        self.seen.insert(at.id());
        let entity = match self.view.inputs.get(&at.id()) {
            Some(entity) => entity.clone(),
            None => {
                let entity = self.cx.new(|cx| Input::new(own, cx));
                let act = self.act.clone();
                self.cx
                    .subscribe(&entity, move |_, input, typed, cx| {
                        let own = &input.read(cx).own;
                        let on = match typed {
                            Typed::Changed => &own.on_input,
                            Typed::Submitted => &own.on_submit,
                            Typed::Done => &own.on_change,
                            Typed::Left => &own.on_blur,
                        };
                        if on.is_none() {
                            return;
                        }
                        let (on, clears) = (on.clone(), own.clears && matches!(typed, Typed::Submitted | Typed::Done));
                        let text = input.update(cx, |input, _| input.tell());
                        act.send(&on, text, cx);
                        if clears {
                            input.update(cx, |input, cx| input.clear(cx));
                        }
                    })
                    .detach();
                if own.auto_focus || self.opens && !own.disabled {
                    self.opens = false;
                    entity.update(self.cx, |input, _| input.select_all());
                    let focus = entity.focus_handle(self.cx);
                    self.window.focus(&focus, self.cx);
                }
                self.view.inputs.insert(at.id(), entity.clone());
                entity
            }
        };
        let name = self.setting.as_ref().map(|own| own.name.clone()).unwrap_or_default();
        entity.update(self.cx, |input, _| {
            input.describe(own);
            input.name = name;
        });
        let choose = (!own.choose.is_empty()).then(|| {
            let button = PaperButton {
                variant: PaperButtonVariant::Outline,
                size: own.size,
                disabled: own.disabled,
                children: nodes![own.choose.clone()],
                ..Default::default()
            };
            let (input, act, lang) = (entity.clone(), self.act.clone(), self.view.lang().clone());
            self.button_that(&button, at.child("choose"), move |_, cx| pick_folder(input.clone(), act.clone(), lang.clone(), cx))
        });
        let focus = entity.focus_handle(self.cx);
        let follow = self.follow(&focus);
        (div().child(entity).children(follow).into_any_element(), choose)
    }

    fn list(&mut self, list: &PaperList, at: Place) -> AnyElement {
        let theme = self.theme;
        let (menu, across) = (list.variant == ListVariant::Menu, list.direction == Direction::Horizontal);
        // What it opens covers it, so it has all the room
        let alone = self.pages.is_some();
        let values: Vec<&str> =
            list.children.iter().filter_map(|node| if let Node::PaperListItem(item) = node { Some(item.value.as_str()) } else { None }).collect();
        let scroll = list.scrollable.then(|| self.scroll(at));
        let of = |own: &PaperListItem| (own.value.clone(), at.child(&own.value));
        let items = list.children.iter().filter_map(|node| if let Node::PaperListItem(own) = node { Some(own) } else { None });
        // Those that only choose
        let rows: Vec<_> = items.filter(|own| !own.disabled && own.on_click.is_none()).map(of).collect();
        let holder = rows.iter().find(|(value, _)| *value == list.value).or(rows.first()).map(|(value, _)| value.clone());
        let before = (self.tabs, self.order.take());
        self.order = (!list.on_reorder.is_none()).then(|| {
            let order = self.window.use_keyed_state(at.child("order").id(), self.cx, |_, _| order::Order::default());
            let values: Vec<String> = values.iter().map(|own| own.to_string()).collect();
            order.update(self.cx, |order, _| order.settle(values));
            order
        });
        let children: Vec<AnyElement> = self.within(scroll.as_ref(), |own| {
            let draw = |(place, node): (usize, &Node)| match node {
                Node::PaperListItem(item) => {
                    // Tab gets to one of those to choose from, and the arrow keys to the others
                    own.tabs = before.0 && (list.on_value_change.is_none() || rows.is_empty() || holder.as_ref() == Some(&item.value));
                    let drawn = own.list_item(item, list, false, at.child(&item.value));
                    own.tabs = before.0;
                    drawn
                }
                Node::PaperListAction(action) => own.list_action(action, list, at.child(&action.key)),
                // A line is between it and what's under it too
                Node::PaperListLabel(label) if !menu && !across => own.list_label(label).into_any_element(),
                Node::PaperListLabel(label) if menu => own.list_label(label).pb(px(t::UIGAP_ONEFOURTH)).into_any_element(),
                node => own.node(node, at.child(place)),
            };
            list.children.iter().enumerate().map(draw).collect()
        });
        if let Some(scroll) = &scroll
            && let Some(place) = list.children.iter().position(|node| matches!(node, Node::PaperListItem(item) if item.value == list.value))
        {
            // The chosen one is brought into view when it or the room changes, not held there
            let shown = self.window.use_keyed_state(at.child("shown").id(), self.cx, |_, _| Default::default());
            let now = (list.value.clone(), list.children.len(), crate::inside(self.window).size);
            if *shown.read(self.cx) != now {
                shown.update(self.cx, |shown, _| *shown = now);
                scroll.scroll_to_item(place);
            }
        }
        let moves = self.order.take().map(|order| self.follows(order, &list.on_reorder, across));
        self.order = before.1;
        let tabs = across && !menu;
        let fades = scroll.clone().filter(|_| tabs).map(|scroll| fades(scroll, theme.surface_inset.into()));
        let own = div()
            .id(at.id())
            .role(Role::List)
            .flex()
            .map(|own| match across {
                true if tabs => own.flex_row().items_center().p(px(t::BORDER_WIDTH)),
                true => own.flex_row().items_stretch(),
                false => own.flex_col(),
            })
            .map(|own| match (across, list.full_width || list.standalone || alone && !menu) {
                (true, _) | (_, true) => own.w_full(),
                // As wide as its longest one, so that no language cuts one off
                _ if menu => own.flex_none().when(alone, |own| own.w_full()).min_w(px(t::SIZE_SIDEBAR)).max_w(px(t::SIZE_SIDEBAR * 1.5)),
                _ => own.w(px(t::SIZE_SIDEBAR)),
            })
            .when(!across && !list.standalone && !list.flex, |own| own.h_full())
            .when(list.flex, |own| own.flex_1().min_w_0().min_h_0())
            .when(!list.clear, |own| {
                let color = if menu || list.standalone { theme.surface } else { theme.surface_inset };
                match &scroll {
                    _ if list.standalone => own.bg(color),
                    scroll => own.child(self.lies(color, scroll.clone())),
                }
            })
            .when(menu, |own| own.p(px(t::UIGAP_HALF)).gap(px(if across { t::UIGAP_HALF } else { t::UIGAP_ONEFOURTH })))
            .when(menu && across && !list.borderless, |own| own.border_b_1().border_color(theme.border))
            .when(list.standalone, |own| {
                own.border_1().border_color(theme.border).rounded(px(t::BORDER_RADIUS)).overflow_hidden().flex_none().child(self.cuts())
            })
            .when(!across && !list.standalone && !list.borderless && !alone, |own| own.border_r_1().border_color(theme.border))
            .children(children)
            .children(moves)
            .map(|own| self.roves(own, &rows, &list.value, &list.on_value_change))
            .when_some(scroll, |own, scroll| match across {
                true => own.track_scroll(&scroll).overflow_x_scroll(),
                false => self.rolls(own, Axis::Vertical, &scroll, at),
            });
        match fades {
            Some(fades) => div().relative().flex().when(list.flex, |own| own.flex_1()).min_w_0().child(own).child(fades).into_any_element(),
            None => own.into_any_element(),
        }
    }

    fn list_action(&mut self, action: &PaperListAction, list: &PaperList, at: Place) -> AnyElement {
        let (value, icon, children) = (action.key.clone(), action.icon.clone(), action.children.clone());
        let row = PaperListItem { value, icon, children, disabled: action.disabled, on_click: action.on_click.clone(), ..Default::default() };
        self.grayed(row.disabled, |own| own.list_item(&row, list, true, at))
    }

    /// One that `acts` isn't chosen, and opens no page.
    fn list_item(&mut self, item: &PaperListItem, list: &PaperList, acts: bool, at: Place) -> AnyElement {
        let theme = self.theme;
        let (menu, across) = (list.variant == ListVariant::Menu, list.direction == Direction::Horizontal);
        // What a phone's menu opens covers it, so none stays chosen
        let selected = !acts && !(menu && self.pages.is_some()) && !list.value.is_empty() && list.value == item.value;
        // The card's corners aren't cut from what's in it
        let is_own = |node: Option<&Node>| match node {
            Some(Node::PaperListItem(own)) => !acts && own.value == item.value,
            Some(Node::PaperListAction(own)) => acts && own.key == item.value,
            _ => false,
        };
        let (first, last) = (is_own(list.children.first()), is_own(list.children.last()));
        let corner = px(t::BORDER_RADIUS - 1.);
        let on_change = if acts { Action::default() } else { list.on_value_change.clone() };
        let chooses = !item.disabled && (!item.on_click.is_none() || !on_change.is_none());
        let actions = self.nodes(&item.actions, at.child("actions"));
        let about = self.nodes(&item.about, at.child("about"));
        let glyph = match (menu, list.compact) {
            (true, _) => t::ICON_SIZE_MEDIUM,
            (_, true) => t::ICON_SIZE_SMALL,
            _ => t::ICON_SIZE_LARGE,
        };
        let share = if chooses { self.view.touch.share(&at.id(), self.window) } else { 0. };
        let to = f32::from(u8::from(selected));
        let chosen = toward(at.child("chosen").id(), to, to, t::SHORT_TRANSITION, t::EASE_STANDARD, self.window, self.cx);
        let lit = if menu { chosen.max(share) } else { 1. };
        let ink = mix(theme.primary_ink, lit, theme.text_faint);
        let line = self.window.text_style().line_height.to_pixels(px(t::TEXT_SIZE_1).into(), self.window.rem_size());
        let front = match item.loader_status {
            // As wide as the icon it stands for, so the words of all rows start at one line
            Some(status) => {
                let loader = loader(at.child("status").id(), status, t::ICON_SIZE_SMALL, None, theme, self.window, self.cx);
                Some(div().flex_none().w(px(glyph)).flex().justify_center().child(loader).into_any_element())
            }
            None if !item.front.is_empty() => {
                let front = item.front.iter().enumerate().map(|(place, node)| match node {
                    Node::PaperIcon(own) => self.icon(own, glyph, at.child("front").child(place)),
                    node => self.node(node, at.child("front").child(place)),
                });
                Some(div().flex_none().text_color(ink).children(front).into_any_element())
            }
            // The words alone make the row's height
            None => (!item.icon.is_empty())
                .then(|| div().flex_none().h_0().flex().items_center().child(icon(item.icon.clone(), glyph).text_color(ink)).into_any_element()),
        };
        let close = (!item.on_closed.is_none()).then(|| {
            let close = PaperButton {
                size: ControlSize::Tiny,
                icon: true,
                on_click: item.on_closed.clone(),
                title: self.view.say("close"),
                children: nodes![PaperIcon { symbol: "close".into(), ..Default::default() }],
                ..Default::default()
            };
            self.button(&close, at.child("close"))
        });
        let closes = close.is_some();
        let (act, on_click, value) = (self.act.clone(), item.on_click.clone(), item.value.clone());
        let words = SharedString::from(&item.children);
        let (all_around, sides) = match (menu, list.compact, closes) {
            (true, ..) => (if self.pages.is_some() { t::UIGAP_THREEFOURTHS } else { t::UIGAP_HALF }, if across { t::UIGAP } else { t::UIGAP_THREEFOURTHS }),
            (_, true, true) => (t::UIGAP_ONEFOURTH, t::UIGAP_THREEFOURTHS),
            (_, true, false) => (t::UIGAP_HALF, t::UIGAP_THREEFOURTHS),
            (_, _, true) if across => (t::UIGAP_HALF, t::UIGAP_THREEFOURTHS),
            _ => (t::UIGAP_THREEFOURTHS, t::UIGAP_THREEFOURTHS),
        };
        let line = div()
            .id(at.id())
            .role(if acts { Role::Button } else { Role::ListItem })
            .aria_label(words.clone())
            .when(!acts, |own| own.aria_selected(selected))
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .py(px(all_around))
            .pl(px(sides))
            .pr(px(match (menu, across) {
                _ if closes => t::UIGAP_HALF,
                (true, false) => t::UIGAP_HALF,
                (false, true) if list.compact => t::UIGAP,
                (false, true) => t::UIGAP_DOUBLE,
                _ => sides,
            }))
            .map(|own| match menu {
                true => own.rounded(px(t::BORDER_RADIUS)).bg(tint(theme.primary, 0.1 * chosen + 0.05 * share * (1. - 2. * chosen))).text_color(mix(
                    theme.primary_ink,
                    lit,
                    theme.text_subtle,
                )),
                false if across => {
                    let outline = BoxShadow::new(px(0.), px(0.), theme.border.into()).spread_radius(px(t::BORDER_WIDTH));
                    own.bg(mix(theme.contrast, 0.03 * share, theme.surface_raised)).shadow(vec![outline])
                }
                // The lines lie over the rows next to it, and take no room of their own
                false => {
                    let line = || div().absolute().left_0().right_0().h(px(t::BORDER_WIDTH)).bg(theme.border);
                    own.child(self.lies(mix(theme.contrast, 0.03 * share, theme.surface_raised), None))
                        .when(!first, |own| own.child(line().top(px(-t::BORDER_WIDTH))))
                        .when(!(list.standalone && last), |own| own.child(line().bottom(px(-t::BORDER_WIDTH))))
                }
            })
            .when(list.standalone && first, |own| own.rounded_t(corner))
            .when(list.standalone && last, |own| own.rounded_b(corner))
            .when(item.disabled, |own| own.opacity(t::OPACITY_DISABLED).cursor_not_allowed())
            .when(chosen > 0. && !menu, |own| {
                own.child(edge(if across { Axis::Horizontal } else { Axis::Vertical }, t::THICKEST_BORDER_WIDTH * chosen, self.cut(), theme.primary))
            })
            .children(front)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .when(!across, |own| own.flex_1().min_w_0())
                    .when(menu, |own| own.pt(px(t::BORDER_WIDTH)))
                    .child(
                        div()
                            .truncate()
                            .font_weight(FontWeight::MEDIUM)
                            .text_size(px(if menu || list.compact { t::TEXT_SIZE_2 } else { t::TEXT_SIZE_3 }))
                            .child(words.clone()),
                    )
                    .when(!item.description.is_empty(), |own| {
                        own.child(
                            div()
                                .flex()
                                .gap(px(t::UIGAP_HALF))
                                // In the middle of the first line, however many there are
                                .children(item.status.map(|role| div().flex_none().flex().items_center().h(line).child(dot(theme.role(role)))))
                                .text_size(px(t::TEXT_SIZE_1))
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(theme.text_subtle)
                                .child(match item.truncate {
                                    true => div().min_w_0().truncate().child(SharedString::from(&item.description)),
                                    false => div()
                                        .min_w_0()
                                        .child(flowing(&item.description))
                                        .when(!item.more.is_empty(), |own| own.child(div().child(flowing(&item.more)))),
                                }),
                        )
                    })
                    .when(!about.is_empty(), |own| own.child(div().flex().flex_col().gap(px(t::UIGAP_HALF)).min_w_0().children(about))),
            )
            .children(close)
            .when(!actions.is_empty(), |own| own.child(div().flex().flex_none().items_center().gap(px(t::UIGAP_HALF)).children(actions)))
            .when(self.hints && !item.title.is_empty(), |own| own.tooltip(hint(&item.title)));
        let line = self.takes(line, files::Takes { on: &item.on_put, folder: "", list: None, moves: item.moves.clone() });
        if !chooses {
            return line.into_any_element();
        }
        let order = self.order.clone().filter(|_| !acts);
        let moves = order.clone();
        let (stop, opens) = (self.stop(at).bare(), self.pages.clone().filter(|_| !acts));
        let line = line
            .cursor_pointer()
            .map(|own| stop.on(own))
            .focus_visible(move |style| {
                style.shadow(vec![BoxShadow::new(px(0.), px(0.), theme.primary.into()).spread_radius(px(t::THICKEST_BORDER_WIDTH)).inset()])
            })
            .map(|own| self.touched(own, at))
            .on_click(move |_, _, cx| {
                // The one that ends moving it
                if moves.as_ref().is_some_and(|moves| moves.read(cx).ends) {
                    return;
                }
                if let Some(opens) = &opens {
                    opens.update(cx, |open, cx| {
                        *open = true;
                        cx.notify();
                    });
                }
                act.send(&on_click, Value::Null, cx);
                act.send(&on_change, value.clone(), cx);
            });
        let line = self.asks_menu(line, &item.on_context_menu);
        match order {
            Some(order) => self.moved(line, &order, item, across, at),
            None => line.into_any_element(),
        }
    }

    fn list_label(&self, label: &PaperListLabel) -> Div {
        div()
            .flex_none()
            .p(px(t::UIGAP_THREEFOURTHS))
            .text_size(px(t::TEXT_SIZE_1))
            .font_weight(FontWeight::BOLD)
            .text_color(self.theme.text_subtle)
            .child(SharedString::from(label.children.to_uppercase()))
    }

    fn modal(&mut self, modal: &PaperModal, at: Place) -> AnyElement {
        if self.covers()(modal) {
            return self.covering(modal, at);
        }
        let theme = self.theme;
        let mut opens = false;
        let handle = self.window.use_keyed_state(at.child("focus").id(), self.cx, |window, cx| {
            let handle = cx.focus_handle();
            window.focus(&handle, cx);
            opens = true;
            handle
        });
        let handle = handle.read(self.cx).clone();
        let (over, covered) = self.dialogs;
        let was_covered = self.window.use_keyed_state(at.child("covered").id(), self.cx, |_, _| covered);
        if was_covered.update(self.cx, |was, _| std::mem::replace(was, covered)) && !covered {
            self.window.focus(&handle, self.cx);
        }
        let (dim, ease) = if covered { (1., Ease(0.42, 0., 1., 1.)) } else { (0., EASE_OUT) };
        let dims = toward(at.child("dims").id(), dim, dim, t::SHORT_TRANSITION, ease, self.window, self.cx);
        let since = self.window.use_keyed_state(at.child("since").id(), self.cx, |_, _| Instant::now());
        self.tabs = !covered;
        self.hints = !self.menu && !covered;
        let scroll = self.scroll(at);
        let (width, height) = match modal.size {
            ModalSize::Small => (t::SIZE_PANEL_SMALL, t::SIZE_PANEL_HEIGHT),
            ModalSize::Medium => (t::SIZE_PANEL_MEDIUM, t::SIZE_PANEL_HEIGHT),
            ModalSize::Large => (t::SIZE_PANEL_LARGE, t::SIZE_PANEL_HEIGHT),
            ModalSize::Full => (t::SIZE_PANEL_WIDE, t::SIZE_PANEL_HEIGHT_WIDE),
        };
        let window = crate::inside(self.window).size;
        let rim = rim(window.width);
        let within = window.height - self.view.top - rim * 2.;
        let before = (self.slim, self.photos_edge);
        let width = width + t::BORDER_WIDTH * 2.;
        self.has_room(px(width).min(window.width - rim * 2.));
        self.opens = opens;
        let children = self.within((!modal.fill).then_some(&scroll), |own| own.nodes(&modal.children, at));
        self.opens = false;
        (self.slim, self.photos_edge) = before;
        let footer = self.nodes(&modal.footer, at.child("footer"));
        let answer =
            modal.footer.iter().find_map(|node| if let Node::PaperButton(own) = node { Some(own).filter(|own| own.auto_focus && !own.disabled) } else { None });
        let (answer, focus) = (answer.map(|own| own.on_click.clone()), handle.clone());
        let (act, on) = (self.act.clone(), modal.on_close.clone());
        let tool = |symbol: &str, title: String, on: &Action| PaperButton {
            size: ControlSize::Tiny,
            icon: true,
            variant: PaperButtonVariant::Text,
            title,
            on_click: on.clone(),
            children: nodes![PaperIcon { symbol: symbol.into(), ..Default::default() }],
            ..Default::default()
        };
        let close = tool("close", self.view.say("close"), &on);
        let back = tool("arrow_back", self.view.say("back"), &modal.on_back);
        let back = (!modal.on_back.is_none()).then(|| self.button(&back, at.child("back")));
        let close = (!modal.on_close.is_none()).then(|| self.button(&close, at.child("close")));
        let bare = modal.title.is_empty();
        let (floating, close) = if bare { (close, None) } else { (None, close) };
        let trail = self.trail(&modal.title, &modal.crumbs, &modal.on_navigate, at.child("trail"));
        let header = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_HALF))
            .pl(px(if back.is_some() { t::UIGAP_HALF } else { t::UIGAP }))
            .pr(px(t::UIGAP))
            .py(px(t::UIGAP_HALF))
            .rounded_t(px(t::BORDER_RADIUS - 1.))
            .bg(theme.surface_sunken)
            .border_b_1()
            .border_color(theme.border)
            .children(back)
            .when(!modal.icon.is_empty(), |own| own.child(icon(modal.icon.clone(), t::ICON_SIZE_SMALL)))
            .child(trail)
            .children(close);
        self.tabs = false;
        let body = div().id("body").flex().flex_col().flex_1().min_h_0().children(children);
        let body = match modal.fill {
            true => {
                let height = match modal.size {
                    _ if bare && rim < px(t::UIGAP) => within - px(t::BORDER_WIDTH * 2.),
                    _ if bare => px(WIZARD),
                    _ if !modal.on_navigate.is_none() => window.height * 0.75,
                    ModalSize::Full => px(height).min(window.height * 0.75),
                    _ => px(height).min(window.height * 0.6),
                };
                // It gives way to a footer
                body.flex_initial().h(height)
            }
            false => self.rolls(body.gap(px(t::UIGAP)).p(px(t::UIGAP_DOUBLE)), Axis::Vertical, &scroll, at),
        };
        let dialog = div()
            .id(at.id())
            .role(Role::Dialog)
            .aria_label(modal.title.clone())
            .track_focus(&handle)
            .on_key_down(move |event, window, cx| {
                let on = match (event.keystroke.key.as_str(), &answer) {
                    ("escape", _) => &on,
                    ("enter", Some(answer)) if focus.is_focused(window) => answer,
                    _ => return,
                };
                cx.stop_propagation();
                act.send(on, Value::Null, cx);
            })
            .occlude()
            .flex()
            .flex_col()
            .w_full()
            .max_w(px(width))
            .max_h(if rim < px(t::UIGAP) { within } else { within.min((window.height - self.view.top) * 0.85) })
            .overflow_hidden()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(theme.border)
            .bg(theme.surface_raised)
            .shadow(vec![element_shadow()])
            .when(!bare, |own| own.child(header))
            .child(body)
            .when(!footer.is_empty(), |own| {
                let line = div().flex().flex_wrap().flex_none().items_center().justify_end().gap(px(t::UIGAP_HALF)).p(px(t::UIGAP));
                own.child(line.rounded_b(px(t::BORDER_RADIUS - 1.)).bg(theme.surface).border_t_1().border_color(theme.border).children(footer))
            })
            .children(floating.map(|own| div().absolute().top(px(t::UIGAP)).right(px(t::UIGAP)).child(own)))
            // It steps back for the one that's asked from it
            .when(dims > 0., |own| own.child(div().absolute().inset_0().rounded(px(t::BORDER_RADIUS)).bg(tint(theme.scrim, dims))));
        let dialog = risen(dialog, self.share_of(at, t::EASE_EMPHASIZED), t::UIGAP_HALF);
        let share = self.share_of(at.child("scrim"), EASE_OUT);
        let top = self.view.top;
        let (act, on, since) = (self.act.clone(), modal.on_close.clone(), *since.read(self.cx));
        let scrim = self
            .over(at, "scrim", top)
            .when(!self.leaves, |own| {
                own.on_click(move |event, _, cx| {
                    // The second click on what opened it isn't about it
                    if event.click_count() < 2 || since.elapsed() > TWICE {
                        act.send(&on, Value::Null, cx);
                    }
                })
            })
            .when(!over, |own| own.child(ground(tint(theme.scrim, share))))
            .flex()
            .items_center()
            .justify_center()
            .p(rim)
            .child(dialog);
        deferred(anchored().position(inside(self.window).origin + point(px(0.), top)).child(scrim)).with_priority(1).into_any_element()
    }

    /// Covers the window, so that nothing else in it can be pressed.
    fn over(&self, at: Place, name: &str, top: Pixels) -> Stateful<Div> {
        let size = crate::inside(self.window).size;
        let own = div().id(at.child(name).id()).w(size.width).h(size.height - top);
        own.when(!self.leaves, |own| own.occlude().on_any_mouse_down(|_, _, cx| cx.stop_propagation()))
    }

    fn menu(&mut self, menu: &PaperContextMenu, at: Place) -> AnyElement {
        let slim = self.on_phone();
        let shown = menu.children.iter().filter(|node| !matches!(node, Node::PaperContextMenuItem(own) if own.wide && slim));
        let menu = &PaperContextMenu { children: shown.cloned().collect(), ..menu.clone() };
        let at_right = menu.placement == MenuPlacement::BelowRight && !menu.target.is_empty();
        let target = self.view.places.borrow().get(&menu.target).copied();
        // Which one the arrow keys are on
        let handle = self.window.use_keyed_state(at.child("focus").id(), self.cx, |window, cx| {
            let handle = cx.focus_handle();
            window.focus(&handle, cx);
            MenuAt { focus: handle, picked: None, sub: None, within: None, is_in: false, closes: None }
        });
        let MenuAt { focus, picked, sub, within, .. } = handle.read(self.cx);
        let (focus, picked, sub, within) = (focus.clone(), *picked, *sub, *within);
        let usable = |all: &[Node]| -> Vec<usize> {
            let can = |node: &Node| matches!(node, Node::PaperContextMenuSub(_)) || matches!(node, Node::PaperContextMenuItem(item) if !item.disabled);
            all.iter().enumerate().filter(|(_, node)| can(node)).map(|(place, _)| place).collect()
        };
        let children: Vec<_> = menu
            .children
            .iter()
            .enumerate()
            .map(|(place, node)| {
                let own = match node {
                    Node::PaperContextMenuItem(item) => self.menu_item(item, picked == Some(place), false, at.child(place)),
                    Node::PaperContextMenuSub(own) => self.menu_sub(own, picked == Some(place), sub == Some(place), within, &handle, at.child(place)),
                    node => self.node(node, at.child(place)),
                };
                let (state, press, opens) = (handle.clone(), handle.clone(), matches!(node, Node::PaperContextMenuSub(_)));
                let own = div().id(at.child(place).child("turns").id()).flex_none().child(own);
                let own = own.on_hover(move |is_over, _, cx| state.update(cx, |state, cx| state.turn(place, opens, *is_over, cx)));
                own.when(opens, |own| own.on_click(move |_, _, cx| press.update(cx, |state, cx| state.turn(place, true, true, cx)))).into_any_element()
            })
            .collect();
        // With the sub's own ones when the arrow keys are in that
        let inside = within.and(sub).and_then(|sub| if let Node::PaperContextMenuSub(own) = &menu.children[sub] { Some(own.children.clone()) } else { None });
        let all = inside.unwrap_or_else(|| menu.children.clone());
        let (places, picked) = (usable(&all), within.or(picked));
        let (act, on_close) = (self.act.clone(), menu.on_close.clone());
        let scroll = self.scroll(at);
        let seen = scroll.clone();
        let list = div()
            .id(at.id())
            .role(Role::Menu)
            .track_focus(&focus)
            .on_key_down(move |event, _, cx| {
                let now = places.iter().position(|place| picked == Some(*place));
                let next = match event.keystroke.key.as_str() {
                    "down" | "up" if places.is_empty() => return cx.stop_propagation(),
                    "down" => now.map_or(0, |now| (now + 1) % places.len()),
                    "up" => now.map_or(places.len() - 1, |now| (now + places.len() - 1) % places.len()),
                    "home" => 0,
                    "end" => places.len().saturating_sub(1),
                    "enter" | "space" | "right" if picked.is_some_and(|place| matches!(&all[place], Node::PaperContextMenuSub(_))) => {
                        handle.update(cx, |state, cx| {
                            (state.sub, state.within) = (picked, Some(0));
                            cx.notify();
                        });
                        return cx.stop_propagation();
                    }
                    "enter" | "space" if now.is_some() => {
                        if let Some(Node::PaperContextMenuItem(item)) = picked.map(|place| &all[place]) {
                            act.press(&item.on_click, item.picks, cx);
                        }
                        return cx.stop_propagation();
                    }
                    "left" | "escape" if within.is_some() => {
                        handle.update(cx, |state, cx| {
                            (state.sub, state.within) = (None, None);
                            cx.notify();
                        });
                        return cx.stop_propagation();
                    }
                    "escape" | "tab" => {
                        act.send(&on_close, Value::Null, cx);
                        return cx.stop_propagation();
                    }
                    _ => return,
                };
                cx.stop_propagation();
                if let Some(place) = places.get(next) {
                    handle.update(cx, |state, cx| {
                        if state.within.is_some() {
                            state.within = Some(*place);
                        } else {
                            state.picked = Some(*place);
                            seen.scroll_to_item(*place);
                        }
                        cx.notify();
                    });
                }
            })
            .children(children)
            .map(|own| self.menu_box(own))
            // One under a button is a list to pick from, and one at the pointer shows whole
            .when(target.is_some(), |own| own.max_h(px(t::CONTROL_SIZE_MEDIUM * 7.).min(crate::inside(self.window).size.height - px(t::UIGAP_DOUBLE))));
        let list = self.rolls(list, Axis::Vertical, &scroll, at);
        // On the other side of that when there's too little room
        let place = match target {
            Some(own) if at_right => anchored().attach(own, Anchor::BottomRight).anchor(Anchor::TopRight),
            Some(own) => anchored().attach(own, Anchor::BottomLeft),
            None => anchored().attach(Bounds::new(self.view.pointer, Size::default()), Anchor::BottomRight),
        };
        let place = place.offset(point(px(0.), px(if target.is_some() { t::UIGAP_ONEFOURTH } else { 0. })));
        let (act, on_close) = (self.act.clone(), menu.on_close.clone());
        let cover = self.over(at, "cover", px(0.)).on_any_mouse_down(move |_, _, cx| act.send(&on_close, Value::Null, cx));
        div()
            .child(deferred(anchored().position(crate::inside(self.window).origin).child(cover)).with_priority(2))
            .child(deferred(place.snap_to_window_with_margin(px(t::UIGAP)).child(list)).with_priority(3))
            .into_any_element()
    }

    fn menu_box(&self, own: Stateful<Div>) -> Stateful<Div> {
        own.occlude()
            .on_any_mouse_down(|_, _, cx| cx.stop_propagation())
            .flex()
            .flex_col()
            .gap(px(t::UIGAP_ONEFOURTH))
            .p(px(t::UIGAP_HALF))
            .min_w(px(t::SIZE_SIDEBAR * 0.7))
            .max_w(px(t::SIZE_MENU_MAX))
            .max_h(crate::inside(self.window).size.height - px(t::UIGAP_DOUBLE))
            .overflow_y_scroll()
            .rounded(px(t::BORDER_RADIUS))
            .border_1()
            .border_color(self.theme.border)
            .bg(self.theme.surface_raised)
            .shadow(vec![heavy_shadow()])
    }

    fn menu_sub(&mut self, sub: &PaperContextMenuSub, picked: bool, is_open: bool, within: Option<usize>, state: &Entity<MenuAt>, at: Place) -> AnyElement {
        let item = PaperContextMenuItem { icon: sub.icon.clone(), children: sub.label.clone(), ..Default::default() };
        let row = self.menu_item(&item, picked || is_open, true, at.child("row"));
        let bounds = self.window.use_keyed_state(at.child("bounds").id(), self.cx, |_, _| Rc::new(Cell::new(Bounds::default()))).read(self.cx).clone();
        let list = is_open.then(|| {
            let children = sub.children.iter().enumerate().map(|(place, node)| {
                let Node::PaperContextMenuItem(item) = node else { return self.node(node, at.child(place)) };
                let (row, state) = (self.menu_item(item, within == Some(place), false, at.child(place)), state.clone());
                let row = div().id(at.child(place).child("turns").id()).flex_none().child(row);
                row.on_hover(move |is_over, _, cx| {
                    state.update(cx, |state, cx| {
                        state.within = if *is_over { Some(place) } else { state.within.filter(|own| *own != place) };
                        cx.notify();
                    });
                })
                .into_any_element()
            });
            let children: Vec<_> = children.collect();
            let (state, gap) = (state.clone(), px(t::UIGAP_HALF));
            let list = self.menu_box(div().id(at.child("list").id()).role(Role::Menu)).children(children);
            let list = list.on_hover(move |is_over, _, cx| state.update(cx, |state, cx| state.enter(*is_over, cx)));
            let place = anchored().attach(bounds.get(), Anchor::TopRight).offset(point(gap, -gap)).snap_to_window_with_margin(px(t::UIGAP));
            deferred(place.child(list)).with_priority(4)
        });
        let measure = canvas(move |own, _, _| bounds.set(own), |_, _, _, _| {});
        div().relative().child(measure.absolute().inset_0()).child(row).children(list).into_any_element()
    }

    /// `opens` is for one that has more beside it.
    fn menu_item(&mut self, item: &PaperContextMenuItem, picked: bool, opens: bool, at: Place) -> AnyElement {
        let theme = self.theme;
        let (ink, over) = match item.danger {
            true => (theme.danger_ink, tint(theme.danger, 0.12)),
            false => (theme.primary_ink, mix(theme.contrast, 0.06, theme.surface_raised)),
        };
        let (act, on, picks) = (self.act.clone(), item.on_click.clone(), item.picks);
        let lit = f32::from(u8::from(picked));
        let lit = toward(at.child("lit").id(), lit, lit, t::TINY_TRANSITION, EASE, self.window, self.cx);
        div()
            .id(at.id())
            .role(Role::MenuItem)
            .aria_label(item.children.clone())
            .flex()
            .flex_none()
            .items_center()
            .gap(px(t::UIGAP_THREEFOURTHS))
            .px(px(t::UIGAP_THREEFOURTHS))
            .py(px(t::UIGAP_HALF))
            .rounded(px(t::BORDER_RADIUS_HALF))
            .when(item.danger, |own| own.text_color(theme.danger_ink))
            .bg(over.opacity(lit))
            .when(!item.icon.is_empty(), |own| own.child(icon(item.icon.clone(), t::ICON_SIZE_MEDIUM).text_color(ink)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().child(SharedString::from(&item.children)))
                    .when(!item.description.is_empty(), |own| {
                        own.child(div().truncate().text_size(px(t::TEXT_SIZE_1)).text_color(theme.text_subtle).child(SharedString::from(&item.description)))
                    }),
            )
            .when(!item.keybind.is_empty(), |own| {
                own.child(
                    div()
                        .flex_none()
                        .pl(px(t::UIGAP))
                        .text_size(px(t::TEXT_SIZE_2))
                        .text_color(theme.text_subtle)
                        .opacity(0.85)
                        .child(self.shortcut(&item.keybind)),
                )
            })
            .when(item.checked, |own| own.child(icon("check", t::ICON_SIZE_SMALL).text_color(theme.primary)))
            .when(opens, |own| own.child(icon("chevron_right", t::ICON_SIZE_SMALL).text_color(theme.text_subtle)))
            .map(|own| match item.disabled {
                _ if opens => own.cursor_pointer(),
                true => own.opacity(0.45).cursor_not_allowed(),
                false => own.cursor_pointer().on_click(move |_, _, cx| act.press(&on, picks, cx)),
            })
            .into_any_element()
    }

    /// What a shortcut is called on this computer. A panel writes "Mod+C".
    fn shortcut(&self, keys: &str) -> SharedString {
        match (keys, cfg!(target_os = "macos")) {
            ("Delete", true) => "⌘⌫".into(),
            (_, true) => keys.replace("Mod+Shift+", "⇧⌘").replace("Mod+", "⌘").replace("Enter", "↩").into(),
            ("Delete" | "Enter", false) => self.view.say(&format!("keys.{keys}")).into(),
            (_, false) => keys.replace("Mod", "Ctrl").replace("Shift", &self.view.say("keys.Shift")).into(),
        }
    }

    fn warms<E: IntoElement + StatefulInteractiveElement>(&self, own: E, at: Place, by: impl FnOnce(E, f32) -> E) -> E {
        self.view.touch.warms(own, at.id(), self.window, by)
    }

    /// Has something fade under the pointer, which it's then drawn by.
    fn touched(&self, own: Stateful<Div>, at: Place) -> Stateful<Div> {
        self.view.touch.follow(own, &at.id(), 1., self.window)
    }

    fn menu_header(&self, header: &PaperContextMenuHeader) -> AnyElement {
        div()
            .flex_none()
            .px(px(t::UIGAP_THREEFOURTHS))
            .pt(px(t::UIGAP_HALF))
            .pb(px(t::UIGAP_ONEFOURTH))
            .text_size(px(t::TEXT_SIZE_1))
            .font_weight(FontWeight::BOLD)
            .text_color(self.theme.text_subtle)
            .child(SharedString::from(header.children.to_uppercase()))
            .into_any_element()
    }

    fn terminal(&mut self, own: &PaperTerminal) -> AnyElement {
        self.streams.insert(own.stream);
        let entity = self.view.terminal(own.stream, self.cx);
        entity.update(self.cx, |terminal, _| terminal.describe(own));
        div().flex().flex_1().min_w_0().min_h_0().child(entity).into_any_element()
    }
}

/// A line along the bottom of something, or down its left side, cut by its round corners.
pub(crate) fn edge(axis: Axis, width: f32, cut: impl Fn(Bounds<Pixels>, &Window) -> Corners<Pixels> + 'static, color: Rgba) -> impl IntoElement {
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let whole = bounds.intersect(&window.content_mask().bounds);
        let corners = cut(whole, window);
        let line = match axis {
            Axis::Horizontal => Bounds::from_corners(point(whole.left(), whole.bottom() - px(width)), whole.bottom_right()),
            Axis::Vertical => Bounds::from_corners(whole.origin, point(whole.left() + px(width), whole.bottom())),
        };
        window.with_content_mask(Some(ContentMask { bounds: line }), |window| window.paint_quad(fill(whole, color).corner_radii(corners)));
    };
    canvas(|_, _, _| {}, paint).absolute().inset_0()
}

/// Fades what scrolls across where there's more of it.
fn fades(scroll: ScrollHandle, into: Hsla) -> impl IntoElement {
    let paint = move |bounds: Bounds<Pixels>, _: (), window: &mut Window, _: &mut App| {
        let (at, most, wide) = (-scroll.offset().x, scroll.max_offset().x, px(t::UIGAP_DOUBLE));
        let mut fade = |place: Pixels, angle: f32| {
            let clear = Hsla { a: 0., ..into };
            let color = linear_gradient(angle, linear_color_stop(into, 0.), linear_color_stop(clear, 1.));
            window.paint_quad(fill(Bounds::new(point(place, bounds.top()), size(wide, bounds.size.height)), color));
        };
        if at > px(1.) {
            fade(bounds.left(), 90.);
        }
        if at < most - px(1.) {
            fade(bounds.right() - wide, 270.);
        }
    };
    div().absolute().inset_0().child(canvas(|_, _, _| {}, paint).size_full())
}

/// Where someone is in a menu.
struct MenuAt {
    focus: FocusHandle,
    /// Which one the pointer or the arrow keys are on.
    picked: Option<usize>,
    /// The one whose own menu is open, and which one they're on in that.
    sub: Option<usize>,
    within: Option<usize>,
    /// The pointer is in that menu, which closes a moment after it has left it and its row.
    is_in: bool,
    closes: Option<Task<()>>,
}

impl MenuAt {
    /// The pointer came to a row, or left it.
    fn turn(&mut self, place: usize, opens: bool, is_over: bool, cx: &mut Context<Self>) {
        if is_over {
            (self.picked, self.within, self.closes, self.sub) = (Some(place), None, None, opens.then_some(place));
        } else {
            self.picked = self.picked.filter(|own| *own != place);
            if self.sub == Some(place) {
                self.close(cx);
            }
        }
        cx.notify();
    }

    fn enter(&mut self, is_in: bool, cx: &mut Context<Self>) {
        self.is_in = is_in;
        if !is_in {
            self.close(cx);
        }
    }

    fn close(&mut self, cx: &mut Context<Self>) {
        self.closes = Some(cx.spawn(async move |own, cx| {
            cx.background_executor().timer(t::TINY_TRANSITION).await;
            // quiet: the menu is gone by now
            let _ = own.update(cx, |own, cx| {
                if !own.is_in {
                    (own.sub, own.within) = (None, None);
                    cx.notify();
                }
            });
        }));
    }
}

fn key_of(node: &Node) -> Option<&str> {
    let key = match node {
        Node::PaperFlex(own) => &own.key,
        Node::PaperWizardStep(own) => &own.key,
        Node::PaperCard(own) => &own.key,
        Node::PaperButton(own) => &own.key,
        Node::PaperToggle(own) => &own.key,
        Node::PaperInput(own) => &own.key,
        Node::PaperStyledInput(own) => &own.key,
        Node::PaperList(own) => &own.key,
        Node::PaperModal(own) => &own.key,
        Node::PaperContextMenu(own) => &own.key,
        Node::PaperTerminal(own) => &own.key,
        Node::PaperGrid(own) => &own.key,
        Node::PaperMediaCard(own) => &own.key,
        Node::PaperConsole(own) => &own.key,
        Node::PaperSelector(own) => &own.key,
        Node::PaperSelectMenu(own) => &own.key,
        Node::PaperPanel(own) => &own.key,
        Node::PaperSplit(own) => &own.key,
        Node::PaperSettingList(own) => &own.key,
        Node::PaperSettingItem(own) => &own.key,
        Node::PaperRange(own) => &own.key,
        Node::PaperFileBar(own) => &own.key,
        Node::PaperAside(own) => &own.key,
        Node::PaperTabs(own) => &own.key,
        Node::PaperPlaces(own) => &own.key,
        Node::PaperFileView(own) => &own.key,
        Node::PaperFileBrowser(own) => &own.key,
        Node::PaperMap(own) => &own.key,
        Node::PaperWidgetPreview(own) => &own.key,
        _ => return None,
    };
    Some(key.as_str()).filter(|key| !key.is_empty())
}
