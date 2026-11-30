// Single source for native window chrome: the colors and the height the
// native layer needs and cannot read as CSS vars.
// Native title bar height in px. shell.css repeats it as --paperboard-titlebar-height.
export const TITLEBAR_HEIGHT = 38;

// The caption buttons draw over whatever is under them (the launcher, an
// opened panel's bar, a modal's backdrop), so their background has no alpha.
// Windows still takes the hover shade from its lightness.
export const TITLEBAR_OVERLAY_COLORS = {
    dark: "rgba(0, 0, 0, 0)",
    light: "rgba(255, 255, 255, 0)",
} as const;

export const TITLEBAR_SYMBOL_COLORS = {
    dark: "#f5f5f5",
    light: "#0f1319",
} as const;

// PaperUI's --paper-surface-app, which the launcher draws
export const WINDOW_BACKGROUND_COLORS = {
    dark: "#141517",
    light: "#eef0f3",
} as const;
