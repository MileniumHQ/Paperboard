//! Draws PaperUI's components with GPUI. What each looks like is `packages/paperui`'s to say.
mod canvas;
mod console;
pub mod dates;
mod draw;
mod files;
mod input;
mod keys;
mod lines;
mod map;
mod picture;
mod styled;
mod symbols;
mod terminal;
mod tokens;
mod view;

use std::{borrow::Cow, sync::LazyLock};

use gpui::{App, Global, Hsla, KeyBinding, MenuItem, OsAction, Rgba, TextRenderingMode, WindowAppearance, actions, rgba};
use paper::{PaperRole, Preferences, ThemeChoice, lang::Strings, strings};

pub use canvas::Rise;
pub use draw::{BAND, Face, Ring, badge, browse, hint, icon, layered, loader};
pub use files::Handed;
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
    cx.set_global(Look { theme: preferences.theme, still: preferences.disable_animations.unwrap_or_default() });
    Theme::follow(appearance, cx);
}

/// For the bar at the top of a Mac's screen: they act on what has the keyboard.
pub fn copy_and_paste(lang: &str) -> [MenuItem; 2] {
    let say = |key| WORDS.get(lang, key, &[]);
    [MenuItem::os_action(say("terminal.copy"), input::Copy, OsAction::Copy), MenuItem::os_action(say("terminal.paste"), input::Paste, OsAction::Paste)]
}

pub(crate) fn is_still(cx: &App) -> bool {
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
pub fn mix(a: Rgba, share: f32, b: Rgba) -> Hsla {
    let alpha = a.a * share + b.a * (1. - share);
    let part = |a_part: f32, b_part: f32| if alpha == 0. { 0. } else { (a_part * a.a * share + b_part * b.a * (1. - share)) / alpha };
    Rgba { r: part(a.r, b.r), g: part(a.g, b.g), b: part(a.b, b.b), a: alpha }.into()
}

/// The same, with nothing on the other side.
pub fn tint(color: Rgba, share: f32) -> Hsla {
    mix(color, share, rgba(0))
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
