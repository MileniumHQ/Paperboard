//! Draws PaperUI's components with GPUI. What each looks like is `packages/paperui`'s to say.
mod canvas;
mod console;
pub mod dates;
mod draw;
mod files;
mod finding;
mod input;
mod keys;
mod lines;
mod map;
pub mod motion;
mod picture;
pub mod scroll;
mod styled;
mod symbols;
mod terminal;
mod tokens;
mod view;

use std::{borrow::Cow, sync::LazyLock};

use gpui::{
    App, Background, Bounds, Corners, Decorations, Global, Hsla, IntoElement, KeyBinding, MenuItem, OsAction, Pixels, Point, Rgba, Styled, TextRenderingMode,
    Window, WindowAppearance, actions, canvas, fill, point, px, rgba,
};
use paper::{PaperRole, Preferences, ThemeChoice, lang::Strings, strings};

pub use canvas::Rise;
pub use draw::{BAND, Face, Ring, badge, browse, hint, icon, layered, left_steps, loader, progress, trail_mark};
pub use files::Handed;
pub use motion::Touch;
pub use picture::Picture;
pub use tokens::*;
pub use view::{Out, PaperView};

pub(crate) static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

actions!(paper, [FocusNext, FocusPrevious]);

pub const FONT: &str = "Nunito Sans";
/// How tall its lines are for their size, as a browser has them: what's over and under a line, each a whole number.
pub const LEADING: f32 = 1.35;
pub const FONT_ROUNDED: &str = "Nunito";
pub const FONT_CODE: &str = "SUSE Mono";
pub const FONT_ICONS: &str = "Material Symbols Rounded";

impl Global for Theme {}

/// What a person chose over what the system has.
#[derive(Clone, Copy, Default)]
struct Look {
    theme: ThemeChoice,
    /// Nothing moves only to look nice.
    still: bool,
}

impl Global for Look {}

/// Draws as someone likes it, from now on.
pub fn look(preferences: &Preferences, appearance: WindowAppearance, cx: &mut App) {
    let still = preferences.disable_animations.unwrap_or_default();
    cx.set_global(Look { theme: preferences.theme, still });
    // What turns while something goes on stands still too, as in PaperUI
    cx.set_reduce_motion(still);
    Theme::follow(appearance, cx);
}

/// For the bar at the top of a Mac's screen: they act on what has the keyboard.
pub fn edit_menu(lang: &str) -> [MenuItem; 4] {
    let say = |key| WORDS.get(lang, key, &[]);
    [
        MenuItem::os_action(say("edit.cut"), input::Cut, OsAction::Cut),
        MenuItem::os_action(say("terminal.copy"), input::Copy, OsAction::Copy),
        MenuItem::os_action(say("terminal.paste"), input::Paste, OsAction::Paste),
        MenuItem::os_action(say("console.selectAll"), input::SelectAll, OsAction::SelectAll),
    ]
}

pub fn is_still(cx: &App) -> bool {
    cx.try_global::<Look>().is_some_and(|look| look.still)
}

impl Theme {
    pub fn now(cx: &App) -> Self {
        *cx.global::<Self>()
    }

    /// Takes the system's light or dark, unless someone chose one.
    pub fn follow(appearance: WindowAppearance, cx: &mut App) {
        let dark = match cx.try_global::<Look>().copied().unwrap_or_default().theme {
            ThemeChoice::System => matches!(appearance, WindowAppearance::Dark | WindowAppearance::VibrantDark),
            ThemeChoice::Light => false,
            ThemeChoice::Dark => true,
        };
        #[cfg(debug_assertions)]
        let dark = std::env::var("PAPERBOARD_THEME").map_or(dark, |theme| theme == "dark");
        if cx.try_global::<Self>().is_none_or(|now| now.dark != dark) {
            cx.set_global(if dark { self::dark() } else { light() });
            cx.refresh_windows();
        }
    }

    pub fn role(&self, role: PaperRole) -> Rgba {
        match role {
            PaperRole::Primary => self.primary,
            PaperRole::Brand => self.brand,
            PaperRole::Success => self.success,
            PaperRole::Danger => self.danger,
            PaperRole::Warning => self.warning,
            PaperRole::Attention => self.attention,
            PaperRole::Extra1 => self.extra_1,
            PaperRole::Extra2 => self.extra_2,
            PaperRole::Extra3 => self.extra_3,
        }
    }
}

/// CSS's `color-mix(in srgb, a share, b)`.
pub fn mix(a: impl Into<Rgba>, share: f32, b: impl Into<Rgba>) -> Hsla {
    let (a, b): (Rgba, Rgba) = (a.into(), b.into());
    let alpha = a.a * share + b.a * (1. - share);
    let part = |a_part: f32, b_part: f32| if alpha == 0. { 0. } else { (a_part * a.a * share + b_part * b.a * (1. - share)) / alpha };
    Rgba { r: part(a.r, b.r), g: part(a.g, b.g), b: part(a.b, b.b), a: alpha }.into()
}

/// The same, with nothing on the other side.
pub fn tint(color: impl Into<Rgba>, share: f32) -> Hsla {
    mix(color, share, rgba(0))
}

/// The part of a window that's within its frame. On Linux, the shadow around that is drawn in the window too.
pub fn inside(window: &Window) -> Bounds<Pixels> {
    let whole = window.viewport_size();
    let (Some(shadow), Decorations::Client { tiling }) = (window.client_inset(), window.window_decorations()) else {
        return Bounds { origin: Point::default(), size: whole };
    };
    let edge = |is_held: bool| if is_held || window.is_maximized() || window.is_fullscreen() { px(0.) } else { shadow };
    Bounds::from_corners(point(edge(tiling.left), edge(tiling.top)), point(whole.width - edge(tiling.right), whole.height - edge(tiling.bottom)))
}

/// How round the corners of that are.
pub fn corners(window: &Window) -> Corners<Pixels> {
    corners_of(inside(window), window)
}

/// How round something that fills `own` is: only where it gets to a corner of the window.
pub fn corners_of(own: Bounds<Pixels>, window: &Window) -> Corners<Pixels> {
    let (inside, whole) = (inside(window), window.viewport_size());
    let near = |a: Pixels, b: Pixels| (a - b).abs() < px(2.);
    let top = near(own.top(), inside.top()) && inside.top() > px(0.);
    let left = near(own.left(), inside.left()) && inside.left() > px(0.);
    let bottom = near(own.bottom(), inside.bottom()) && inside.bottom() < whole.height;
    let right = near(own.right(), inside.right()) && inside.right() < whole.width;
    let round = |is_there: bool| px(if is_there { BORDER_RADIUS } else { 0. });
    Corners { top_left: round(top && left), top_right: round(top && right), bottom_right: round(bottom && right), bottom_left: round(bottom && left) }
}

/// The color behind something large. GPUI only cuts along straight lines, so where this gets to a corner of the window it's
/// round by itself.
pub fn ground(color: impl Into<Background>) -> impl IntoElement {
    let color = color.into();
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let seen = bounds.intersect(&window.content_mask().bounds);
        window.paint_quad(fill(seen, color).corner_radii(corners_of(seen, window)));
    };
    canvas(|_, _, _| {}, paint).absolute().inset_0()
}

/// Before anything is drawn: the fonts, the theme and the keys.
pub fn init(cx: &mut App) -> gpui::Result<()> {
    let fonts: [&'static [u8]; 15] = [
        include_bytes!("../fonts/MaterialSymbolsRounded-Regular.ttf"),
        include_bytes!("../fonts/Nunito-Bold.ttf"),
        include_bytes!("../fonts/Nunito-Medium.ttf"),
        include_bytes!("../fonts/NunitoSans-Bold.ttf"),
        include_bytes!("../fonts/NunitoSans-BoldItalic.ttf"),
        include_bytes!("../fonts/NunitoSans-ExtraBold.ttf"),
        include_bytes!("../fonts/NunitoSans-Italic.ttf"),
        include_bytes!("../fonts/NunitoSans-Medium.ttf"),
        include_bytes!("../fonts/NunitoSans-Regular.ttf"),
        include_bytes!("../fonts/NunitoSans-SemiBold.ttf"),
        include_bytes!("../fonts/SUSEMono-Bold.ttf"),
        include_bytes!("../fonts/SUSEMono-Medium.ttf"),
        include_bytes!("../fonts/SUSEMono-MediumItalic.ttf"),
        include_bytes!("../fonts/SUSEMono-Regular.ttf"),
        include_bytes!("../fonts/SUSEMono-SemiBold.ttf"),
    ];
    cx.text_system().add_fonts(fonts.into_iter().map(Cow::Borrowed).collect())?;
    // As a browser does there; GPUI's own choice gives letters colored edges
    if cfg!(target_os = "linux") {
        cx.set_text_rendering_mode(TextRenderingMode::Grayscale);
    }
    Theme::follow(cx.window_appearance(), cx);
    // A terminal reads Tab itself
    cx.bind_keys([KeyBinding::new("tab", FocusNext, Some("!Terminal")), KeyBinding::new("shift-tab", FocusPrevious, Some("!Terminal"))]);
    input::bind_keys(cx);
    Ok(())
}
