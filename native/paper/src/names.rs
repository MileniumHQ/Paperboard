//! Written by tools/paperui.ts from packages/paperui. Don't edit it here.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum LoaderStatus {
    #[serde(rename = "loading")]
    Loading,
    #[default]
    #[serde(rename = "indeterminate")]
    Indeterminate,
    #[serde(rename = "success")]
    Success,
    #[serde(rename = "error")]
    Error,
    #[serde(rename = "waiting")]
    Waiting,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperSpacing {
    #[default]
    #[serde(rename = "none")]
    None,
    #[serde(rename = "onefourth")]
    Onefourth,
    #[serde(rename = "half")]
    Half,
    #[serde(rename = "threefourths")]
    Threefourths,
    #[serde(rename = "full")]
    Full,
    #[serde(rename = "sixfourths")]
    Sixfourths,
    #[serde(rename = "double")]
    Double,
    #[serde(rename = "triple")]
    Triple,
    #[serde(rename = "quadruple")]
    Quadruple,
    #[serde(rename = "inset")]
    Inset,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperSize {
    #[default]
    #[serde(rename = "panel")]
    Panel,
    #[serde(rename = "panel-height")]
    PanelHeight,
    #[serde(rename = "panel-small")]
    PanelSmall,
    #[serde(rename = "panel-height-small")]
    PanelHeightSmall,
    #[serde(rename = "panel-medium")]
    PanelMedium,
    #[serde(rename = "panel-height-medium")]
    PanelHeightMedium,
    #[serde(rename = "panel-large")]
    PanelLarge,
    #[serde(rename = "panel-height-large")]
    PanelHeightLarge,
    #[serde(rename = "panel-wide")]
    PanelWide,
    #[serde(rename = "panel-height-wide")]
    PanelHeightWide,
    #[serde(rename = "sidebar")]
    Sidebar,
    #[serde(rename = "loader")]
    Loader,
    #[serde(rename = "field-small")]
    FieldSmall,
    #[serde(rename = "field-medium")]
    FieldMedium,
    #[serde(rename = "field")]
    Field,
    #[serde(rename = "field-wide")]
    FieldWide,
    #[serde(rename = "bar")]
    Bar,
    #[serde(rename = "card-min")]
    CardMin,
    #[serde(rename = "split-side")]
    SplitSide,
    #[serde(rename = "menu-max")]
    MenuMax,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperRole {
    #[default]
    #[serde(rename = "primary")]
    Primary,
    #[serde(rename = "brand")]
    Brand,
    #[serde(rename = "success")]
    Success,
    #[serde(rename = "danger")]
    Danger,
    #[serde(rename = "warning")]
    Warning,
    #[serde(rename = "attention")]
    Attention,
    #[serde(rename = "extra-1")]
    Extra1,
    #[serde(rename = "extra-2")]
    Extra2,
    #[serde(rename = "extra-3")]
    Extra3,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperBackgroundSurface {
    #[default]
    #[serde(rename = "surface-raised")]
    SurfaceRaised,
    #[serde(rename = "surface")]
    Surface,
    #[serde(rename = "surface-sunken")]
    SurfaceSunken,
    #[serde(rename = "surface-app")]
    SurfaceApp,
    #[serde(rename = "surface-inset")]
    SurfaceInset,
    #[serde(rename = "surface-element")]
    SurfaceElement,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperColor {
    #[default]
    #[serde(rename = "primary")]
    Primary,
    #[serde(rename = "brand")]
    Brand,
    #[serde(rename = "success")]
    Success,
    #[serde(rename = "danger")]
    Danger,
    #[serde(rename = "warning")]
    Warning,
    #[serde(rename = "attention")]
    Attention,
    #[serde(rename = "extra-1")]
    Extra1,
    #[serde(rename = "extra-2")]
    Extra2,
    #[serde(rename = "extra-3")]
    Extra3,
    #[serde(rename = "surface-raised")]
    SurfaceRaised,
    #[serde(rename = "surface")]
    Surface,
    #[serde(rename = "surface-sunken")]
    SurfaceSunken,
    #[serde(rename = "surface-app")]
    SurfaceApp,
    #[serde(rename = "surface-inset")]
    SurfaceInset,
    #[serde(rename = "surface-element")]
    SurfaceElement,
    #[serde(rename = "border-subtle")]
    BorderSubtle,
    #[serde(rename = "border")]
    Border,
    #[serde(rename = "border-strong")]
    BorderStrong,
    #[serde(rename = "border-emphasis")]
    BorderEmphasis,
    #[serde(rename = "text")]
    Text,
    #[serde(rename = "text-muted")]
    TextMuted,
    #[serde(rename = "text-subtle")]
    TextSubtle,
    #[serde(rename = "text-faint")]
    TextFaint,
    #[serde(rename = "primary-ink")]
    PrimaryInk,
    #[serde(rename = "success-ink")]
    SuccessInk,
    #[serde(rename = "danger-ink")]
    DangerInk,
    #[serde(rename = "warning-ink")]
    WarningInk,
    #[serde(rename = "contrast")]
    Contrast,
    #[serde(rename = "on-color")]
    OnColor,
    #[serde(rename = "on-primary")]
    OnPrimary,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperTextPreset {
    #[serde(rename = "headline")]
    Headline,
    #[serde(rename = "header")]
    Header,
    #[serde(rename = "subheader")]
    Subheader,
    #[serde(rename = "title")]
    Title,
    #[serde(rename = "subtitle")]
    Subtitle,
    #[serde(rename = "heading")]
    Heading,
    #[serde(rename = "section")]
    Section,
    #[serde(rename = "label")]
    Label,
    #[default]
    #[serde(rename = "text")]
    Text,
    #[serde(rename = "body")]
    Body,
    #[serde(rename = "hint")]
    Hint,
    #[serde(rename = "error")]
    Error,
    #[serde(rename = "caption")]
    Caption,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperButtonVariant {
    #[default]
    #[serde(rename = "primary")]
    Primary,
    #[serde(rename = "brand")]
    Brand,
    #[serde(rename = "success")]
    Success,
    #[serde(rename = "danger")]
    Danger,
    #[serde(rename = "warning")]
    Warning,
    #[serde(rename = "attention")]
    Attention,
    #[serde(rename = "extra-1")]
    Extra1,
    #[serde(rename = "extra-2")]
    Extra2,
    #[serde(rename = "extra-3")]
    Extra3,
    #[serde(rename = "text")]
    Text,
    #[serde(rename = "outline")]
    Outline,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PaperBadgeVariant {
    #[default]
    #[serde(rename = "monochrome")]
    Monochrome,
    #[serde(rename = "primary")]
    Primary,
    #[serde(rename = "brand")]
    Brand,
    #[serde(rename = "success")]
    Success,
    #[serde(rename = "danger")]
    Danger,
    #[serde(rename = "warning")]
    Warning,
    #[serde(rename = "attention")]
    Attention,
    #[serde(rename = "extra-1")]
    Extra1,
    #[serde(rename = "extra-2")]
    Extra2,
    #[serde(rename = "extra-3")]
    Extra3,
}
