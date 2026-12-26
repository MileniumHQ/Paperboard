//! Written by scripts/dev/paperui.ts from packages/paperui. Don't edit it here.

use std::time::Duration;

use gpui::{Rgba, rgba};
use paper::{PaperColor, PaperTextPreset};

use crate::motion::Ease;

#[derive(Clone, Copy, Debug)]
pub struct Theme {
    pub dark: bool,
    pub primary: Rgba,
    pub brand: Rgba,
    pub success: Rgba,
    pub danger: Rgba,
    pub warning: Rgba,
    pub attention: Rgba,
    pub extra_1: Rgba,
    pub extra_2: Rgba,
    pub extra_3: Rgba,
    pub surface_raised: Rgba,
    pub surface: Rgba,
    pub surface_sunken: Rgba,
    pub surface_app: Rgba,
    pub surface_inset: Rgba,
    pub surface_element: Rgba,
    pub border_subtle: Rgba,
    pub border: Rgba,
    pub border_strong: Rgba,
    pub border_emphasis: Rgba,
    pub text: Rgba,
    pub text_muted: Rgba,
    pub text_subtle: Rgba,
    pub text_faint: Rgba,
    pub primary_ink: Rgba,
    pub success_ink: Rgba,
    pub danger_ink: Rgba,
    pub contrast: Rgba,
    pub on_color: Rgba,
    pub on_primary: Rgba,
    pub brand_deep: Rgba,
    pub field: Rgba,
    pub scrim: Rgba,
    pub selection: Rgba,
    pub primary_deep: Rgba,
    pub success_deep: Rgba,
    pub danger_deep: Rgba,
    pub warning_deep: Rgba,
    pub attention_deep: Rgba,
    pub extra_1_deep: Rgba,
    pub extra_2_deep: Rgba,
    pub extra_3_deep: Rgba,
}

pub fn light() -> Theme {
    Theme {
        dark: false,
        primary: rgba(0x217bf4ff),
        brand: rgba(0x217bf4ff),
        success: rgba(0x059a46ff),
        danger: rgba(0xe6293fff),
        warning: rgba(0xe7a203ff),
        attention: rgba(0xe66006ff),
        extra_1: rgba(0x039b8cff),
        extra_2: rgba(0x8a3febff),
        extra_3: rgba(0xd82aafff),
        surface_raised: rgba(0xffffffff),
        surface: rgba(0xf6f8faff),
        surface_sunken: rgba(0xe2e5eaff),
        surface_app: rgba(0xeef0f3ff),
        surface_inset: rgba(0xe7eaeeff),
        surface_element: rgba(0xcdd3dbff),
        border_subtle: rgba(0xd2d6ddff),
        border: rgba(0xc4c9d2ff),
        border_strong: rgba(0xadb3beff),
        border_emphasis: rgba(0x7d8492ff),
        text: rgba(0x0f1319ff),
        text_muted: rgba(0x2e3440ff),
        text_subtle: rgba(0x525a68ff),
        text_faint: rgba(0x626a78ff),
        primary_ink: rgba(0x1a62c3ff),
        success_ink: rgba(0x047b38ff),
        danger_ink: rgba(0xb82132ff),
        contrast: rgba(0x000000ff),
        on_color: rgba(0xffffffff),
        on_primary: rgba(0xffffffff),
        brand_deep: rgba(0x1a62c3ff),
        field: rgba(0xffffffff),
        scrim: rgba(0x00000073),
        selection: rgba(0x217bf44d),
        primary_deep: rgba(0x1a62c3ff),
        success_deep: rgba(0x047b38ff),
        danger_deep: rgba(0xb82132ff),
        warning_deep: rgba(0xb98202ff),
        attention_deep: rgba(0xb84d05ff),
        extra_1_deep: rgba(0x027c70ff),
        extra_2_deep: rgba(0x6e32bcff),
        extra_3_deep: rgba(0xad228cff),
    }
}

pub fn dark() -> Theme {
    Theme {
        dark: true,
        primary: rgba(0x3e89f7ff),
        brand: rgba(0x3e89f7ff),
        success: rgba(0x15a84fff),
        danger: rgba(0xec4a52ff),
        warning: rgba(0xf3b031ff),
        attention: rgba(0xf26f27ff),
        extra_1: rgba(0x04a999ff),
        extra_2: rgba(0x9357edff),
        extra_3: rgba(0xdf4ab8ff),
        surface_raised: rgba(0x27282bff),
        surface: rgba(0x202124ff),
        surface_sunken: rgba(0x1a1b1eff),
        surface_app: rgba(0x141517ff),
        surface_inset: rgba(0x0f1011ff),
        surface_element: rgba(0x323337ff),
        border_subtle: rgba(0x33353aff),
        border: rgba(0x3a3c40ff),
        border_strong: rgba(0x4d5055ff),
        border_emphasis: rgba(0x676a70ff),
        text: rgba(0xf5f5f5ff),
        text_muted: rgba(0xd4d4d4ff),
        text_subtle: rgba(0xa1a1a1ff),
        text_faint: rgba(0x959595ff),
        primary_ink: rgba(0x6ea7f9ff),
        success_ink: rgba(0x50be7bff),
        danger_ink: rgba(0xf1777dff),
        contrast: rgba(0xffffffff),
        on_color: rgba(0xffffffff),
        on_primary: rgba(0xffffffff),
        brand_deep: rgba(0x326ec6ff),
        field: rgba(0x1a1b1eff),
        scrim: rgba(0x00000099),
        selection: rgba(0x3e89f74d),
        primary_deep: rgba(0x326ec6ff),
        success_deep: rgba(0x11863fff),
        danger_deep: rgba(0xbd3b42ff),
        warning_deep: rgba(0xc28d27ff),
        attention_deep: rgba(0xc2591fff),
        extra_1_deep: rgba(0x03877aff),
        extra_2_deep: rgba(0x7646beff),
        extra_3_deep: rgba(0xb23b93ff),
    }
}

impl Theme {
    /// Every color as it would look without its color, like `grayscale(1)` in a browser.
    pub fn grayed(&self) -> Self {
        let gray = |own: Rgba| {
            let level = own.r * 0.2126 + own.g * 0.7152 + own.b * 0.0722;
            Rgba { r: level, g: level, b: level, a: own.a }
        };
        Self {
            dark: self.dark,
            primary: gray(self.primary),
            brand: gray(self.brand),
            success: gray(self.success),
            danger: gray(self.danger),
            warning: gray(self.warning),
            attention: gray(self.attention),
            extra_1: gray(self.extra_1),
            extra_2: gray(self.extra_2),
            extra_3: gray(self.extra_3),
            surface_raised: gray(self.surface_raised),
            surface: gray(self.surface),
            surface_sunken: gray(self.surface_sunken),
            surface_app: gray(self.surface_app),
            surface_inset: gray(self.surface_inset),
            surface_element: gray(self.surface_element),
            border_subtle: gray(self.border_subtle),
            border: gray(self.border),
            border_strong: gray(self.border_strong),
            border_emphasis: gray(self.border_emphasis),
            text: gray(self.text),
            text_muted: gray(self.text_muted),
            text_subtle: gray(self.text_subtle),
            text_faint: gray(self.text_faint),
            primary_ink: gray(self.primary_ink),
            success_ink: gray(self.success_ink),
            danger_ink: gray(self.danger_ink),
            contrast: gray(self.contrast),
            on_color: gray(self.on_color),
            on_primary: gray(self.on_primary),
            brand_deep: gray(self.brand_deep),
            field: gray(self.field),
            scrim: gray(self.scrim),
            selection: gray(self.selection),
            primary_deep: gray(self.primary_deep),
            success_deep: gray(self.success_deep),
            danger_deep: gray(self.danger_deep),
            warning_deep: gray(self.warning_deep),
            attention_deep: gray(self.attention_deep),
            extra_1_deep: gray(self.extra_1_deep),
            extra_2_deep: gray(self.extra_2_deep),
            extra_3_deep: gray(self.extra_3_deep),
        }
    }

    /// The value of a color a prop names.
    pub fn color(&self, name: PaperColor) -> Rgba {
        match name {
            PaperColor::Primary => self.primary,
            PaperColor::Brand => self.brand,
            PaperColor::Success => self.success,
            PaperColor::Danger => self.danger,
            PaperColor::Warning => self.warning,
            PaperColor::Attention => self.attention,
            PaperColor::Extra1 => self.extra_1,
            PaperColor::Extra2 => self.extra_2,
            PaperColor::Extra3 => self.extra_3,
            PaperColor::SurfaceRaised => self.surface_raised,
            PaperColor::Surface => self.surface,
            PaperColor::SurfaceSunken => self.surface_sunken,
            PaperColor::SurfaceApp => self.surface_app,
            PaperColor::SurfaceInset => self.surface_inset,
            PaperColor::SurfaceElement => self.surface_element,
            PaperColor::BorderSubtle => self.border_subtle,
            PaperColor::Border => self.border,
            PaperColor::BorderStrong => self.border_strong,
            PaperColor::BorderEmphasis => self.border_emphasis,
            PaperColor::Text => self.text,
            PaperColor::TextMuted => self.text_muted,
            PaperColor::TextSubtle => self.text_subtle,
            PaperColor::TextFaint => self.text_faint,
            PaperColor::PrimaryInk => self.primary_ink,
            PaperColor::SuccessInk => self.success_ink,
            PaperColor::DangerInk => self.danger_ink,
            PaperColor::Contrast => self.contrast,
            PaperColor::OnColor => self.on_color,
            PaperColor::OnPrimary => self.on_primary,
        }
    }
}

/// A preset's text size step and weight.
pub fn preset(name: PaperTextPreset) -> (u8, f32) {
    match name {
        PaperTextPreset::Headline => (12, 800.0),
        PaperTextPreset::Header => (10, 700.0),
        PaperTextPreset::Subheader => (7, 600.0),
        PaperTextPreset::Title => (6, 700.0),
        PaperTextPreset::Subtitle => (3, 500.0),
        PaperTextPreset::Heading => (2, 700.0),
        PaperTextPreset::Section => (1, 700.0),
        PaperTextPreset::Label => (4, 600.0),
        PaperTextPreset::Text => (3, 400.0),
        PaperTextPreset::Body => (3, 400.0),
        PaperTextPreset::Hint => (2, 400.0),
        PaperTextPreset::Error => (2, 400.0),
        PaperTextPreset::Caption => (1, 500.0),
    }
}

/// The text sizes, by step.
pub const TEXT_SIZES: [f32; 18] = [0.0, 12.0, 14.0, 16.0, 18.0, 20.0, 22.0, 24.0, 26.0, 30.0, 34.0, 38.0, 42.0, 50.0, 58.0, 66.0, 74.0, 82.0];

pub const BORDER_RADIUS: f32 = 12.0;
pub const BORDER_RADIUS_PILL: f32 = 999.0;
pub const BORDER_WIDTH: f32 = 1.0;
pub const THICK_BORDER_WIDTH: f32 = 2.0;
pub const THICKEST_BORDER_WIDTH: f32 = 3.0;
pub const UIGAP: f32 = 12.0;
pub const TEXT_SIZE_0: f32 = 0.0;
pub const TEXT_SIZE_1: f32 = 12.0;
pub const TEXT_SIZE_2: f32 = 14.0;
pub const TEXT_SIZE_3: f32 = 16.0;
pub const TEXT_SIZE_4: f32 = 18.0;
pub const TEXT_SIZE_5: f32 = 20.0;
pub const TEXT_SIZE_6: f32 = 22.0;
pub const TEXT_SIZE_7: f32 = 24.0;
pub const TEXT_SIZE_8: f32 = 26.0;
pub const TEXT_SIZE_9: f32 = 30.0;
pub const TEXT_SIZE_10: f32 = 34.0;
pub const TEXT_SIZE_11: f32 = 38.0;
pub const TEXT_SIZE_12: f32 = 42.0;
pub const TEXT_SIZE_13: f32 = 50.0;
pub const TEXT_SIZE_14: f32 = 58.0;
pub const TEXT_SIZE_15: f32 = 66.0;
pub const TEXT_SIZE_16: f32 = 74.0;
pub const TEXT_SIZE_17: f32 = 82.0;
pub const ICON_SIZE_SMALL: f32 = 18.0;
pub const ICON_SIZE_MEDIUM: f32 = 22.0;
pub const ICON_SIZE_LARGE: f32 = 26.0;
pub const ICON_SIZE_XLARGE: f32 = 28.0;
pub const ICON_SIZE_HUGE: f32 = 30.0;
pub const SIZE_PANEL: f32 = 600.0;
pub const SIZE_PANEL_HEIGHT: f32 = 400.0;
pub const SIZE_PANEL_SMALL: f32 = 420.0;
pub const SIZE_PANEL_HEIGHT_SMALL: f32 = 300.0;
pub const SIZE_PANEL_MEDIUM: f32 = 600.0;
pub const SIZE_PANEL_HEIGHT_MEDIUM: f32 = 400.0;
pub const SIZE_PANEL_LARGE: f32 = 760.0;
pub const SIZE_PANEL_HEIGHT_LARGE: f32 = 520.0;
pub const SIZE_PANEL_WIDE: f32 = 920.0;
pub const SIZE_PANEL_HEIGHT_WIDE: f32 = 580.0;
pub const SIZE_SIDEBAR: f32 = 190.0;
pub const SIZE_LOADER: f32 = 400.0;
pub const SIZE_FIELD_SMALL: f32 = 88.0;
pub const SIZE_FIELD_MEDIUM: f32 = 120.0;
pub const SIZE_FIELD: f32 = 160.0;
pub const SIZE_FIELD_WIDE: f32 = 240.0;
pub const SIZE_BAR: f32 = 54.0;
pub const SIZE_CARD_MIN: f32 = 256.0;
pub const SIZE_SPLIT_SIDE: f32 = 320.0;
pub const SIZE_MENU_MAX: f32 = 416.0;
pub const GRID_MIN: f32 = 200.0;
pub const RAIL_ITEM_HEIGHT: f32 = 50.0;
pub const RAIL_ICON_SIZE: f32 = 24.0;
pub const RAIL_LABEL_SIZE: f32 = 10.0;
pub const PAGE_WIDTH: f32 = 992.0;
pub const PAGE_WIDTH_WIDE: f32 = 1400.0;
pub const AVATAR_SIZE_SMALL: f32 = 24.0;
pub const AVATAR_SIZE_MEDIUM: f32 = 32.0;
pub const AVATAR_SIZE_LARGE: f32 = 48.0;
pub const AVATAR_SIZE_XLARGE: f32 = 64.0;
pub const SWATCH_SIZE_SMALL: f32 = 8.0;
pub const SWATCH_SIZE_MEDIUM: f32 = 12.0;
pub const SWATCH_SIZE_LARGE: f32 = 16.0;
pub const CONTROL_SIZE_TINY: f32 = 28.0;
pub const CONTROL_SIZE_SMALL: f32 = 32.0;
pub const CONTROL_SIZE_MEDIUM: f32 = 36.0;
pub const CONTROL_SIZE_LARGE: f32 = 48.0;
pub const CONTROL_SIZE_XLARGE: f32 = 64.0;
pub const FIELD_SIZE_MEDIUM: f32 = 40.0;
pub const CONTROL_SIZE_INLINE: f32 = 22.0;
pub const ICON_SIZE_TINY: f32 = 16.0;
pub const WEIGHT_REGULAR: f32 = 400.0;
pub const WEIGHT_MEDIUM: f32 = 500.0;
pub const WEIGHT_SEMIBOLD: f32 = 600.0;
pub const WEIGHT_BOLD: f32 = 700.0;
pub const WEIGHT_EXTRABOLD: f32 = 800.0;
pub const WEIGHT_BLACK: f32 = 900.0;
pub const LEADING_NONE: f32 = 1.0;
pub const LEADING_TIGHT: f32 = 1.1;
pub const LEADING_SNUG: f32 = 1.25;
pub const LEADING_NORMAL: f32 = 1.45;
pub const LEADING_RELAXED: f32 = 1.6;
pub const OPACITY_FAINT: f32 = 0.35;
pub const OPACITY_DIM: f32 = 0.5;
pub const OPACITY_DISABLED: f32 = 0.6;
pub const OPACITY_MUTED: f32 = 0.65;
pub const OPACITY_SOFT: f32 = 0.85;
pub const Z_RAISED: f32 = 1.0;
pub const Z_FLOAT: f32 = 10.0;
pub const Z_STICKY: f32 = 50.0;
pub const Z_DRAG: f32 = 100.0;
pub const Z_MENU: f32 = 1000.0;
pub const Z_CHROME: f32 = 2000.0;
pub const Z_GHOST: f32 = 3000.0;
pub const SCALE_PRESS: f32 = 0.98;
pub const SCALE_HOVER: f32 = 1.03;
pub const SCALE_EMPHASIS: f32 = 1.2;
pub const UIGAP_SIXTH: f32 = 2.0;
pub const UIGAP_THIRD: f32 = 4.0;
pub const UIGAP_ONEFOURTH: f32 = 3.0;
pub const UIGAP_HALF: f32 = 6.0;
pub const UIGAP_THREEFOURTHS: f32 = 9.0;
pub const UIGAP_SIXFOURTHS: f32 = 18.0;
pub const UIGAP_DOUBLE: f32 = 24.0;
pub const UIGAP_TRIPLE: f32 = 36.0;
pub const UIGAP_QUADRUPLE: f32 = 48.0;
pub const INSET: f32 = 18.0;
pub const INSET_OUTSIDE: f32 = 19.0;
pub const BORDER_RADIUS_HALF: f32 = 6.0;
pub const CONTROL_RADIUS: f32 = 12.0;
pub const TOGGLE_RADIUS: f32 = 6.0;
pub const FIELD_SIZE_SMALL: f32 = 32.0;
pub const FIELD_SIZE_LARGE: f32 = 48.0;
pub const EFFECT_DEPTH: f32 = 3.0;

pub const TINY_TRANSITION: Duration = Duration::from_millis(150);
pub const SHORT_TRANSITION: Duration = Duration::from_millis(200);
pub const MID_TRANSITION: Duration = Duration::from_millis(300);
pub const MEDIUM_TRANSITION: Duration = Duration::from_millis(400);
pub const LONG_TRANSITION: Duration = Duration::from_millis(600);
pub const EASE_STANDARD: Ease = Ease(0.2, 0.0, 0.0, 1.0);
pub const EASE_EMPHASIZED: Ease = Ease(0.16, 1.0, 0.3, 1.0);
pub const EASE_SYMMETRIC: Ease = Ease(0.2, 0.0, 0.2, 1.0);
pub const EASE_SLIDE: Ease = Ease(0.7, 0.0, 0.2, 1.0);
pub const EASE_INDETERMINATE: Ease = Ease(0.4, 0.0, 0.6, 1.0);
