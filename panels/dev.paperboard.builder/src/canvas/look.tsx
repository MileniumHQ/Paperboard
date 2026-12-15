// A page's look (its document's style) as PaperUI draws it: a PaperProvider
// around the page alone, with its own theme and tokens over PaperUI's.
// The canvas and Preview both wrap the page in it, so the editor around the
// page keeps Paperboard's look while the page shows its own.
import { createEffect, createSignal, on, type JSX } from "solid-js";
import {
    contrastRatio,
    cx,
    getVarCss,
    hexToOklch,
    mixHex,
    oklchToHex,
    PaperProvider,
    type PaperRole,
    type PaperTokens,
} from "@mileniumhq/paperui";
import type { PageStyle } from "../lib/contract";
import { ensureFont, fontStack } from "./fonts";
import styles from "./render.module.css";

type Preset = Exclude<PageStyle["accent"], `#${string}`>;

/** The PaperUI role each accent is; blue is PaperUI's own primary. */
export const ACCENT_ROLES: Record<Preset, PaperRole> = {
    blue: "primary",
    purple: "extra-2",
    green: "success",
    orange: "attention",
    pink: "extra-3",
    teal: "extra-1",
};

export const isPresetAccent = (accent: PageStyle["accent"]): accent is Preset => !accent.startsWith("#");

// paper-literal-ok: the ends of the contrast scale the color math measures against, not styles
const WHITE = "#ffffff";
const BLACK = "#000000";

/** Text on a custom accent: white while it reads as a button's bold label (3:1), else black. */
const LABEL_CONTRAST = 3;
/** Body text: WCAG AA. */
const TEXT_CONTRAST = 4.5;

/** Whether text on `color` reads best light, so the page around it is dark. */
const isDark = (color: string) => contrastRatio(color, WHITE) >= contrastRatio(color, BLACK);

/** `color` lighter (or darker, below 0) by `by` in OKLCH lightness, same hue and chroma. */
function lighten(color: string, by: number): string {
    const { l, c, h } = hexToOklch(color);
    return oklchToHex({ l: Math.min(1, Math.max(0, l + by)), c, h });
}

/** `from` mixed toward `to` by `amount`, or less, until it reads at `ratio` on `on`. */
function readable(from: string, to: string, amount: number, on: string, ratio: number): string {
    for (let t = amount; t > 0; t -= 0.05) {
        const color = mixHex(from, to, t);
        if (contrastRatio(color, on) >= ratio) return color;
    }
    return from;
}

/** `color` mixed toward `toward` until it reads at `ratio` on every one of `on`. */
function inked(color: string, toward: string, on: string[], ratio: number): string {
    for (let t = 0; t <= 1; t += 0.05) {
        const ink = mixHex(color, toward, t);
        if (on.every((surface) => contrastRatio(ink, surface) >= ratio)) return ink;
    }
    return toward;
}

// How far each surface sits from the page's background in OKLCH lightness,
// as PaperUI's own light and dark themes space theirs.
const LIGHT_STEPS = { surface: 0.026, raised: 0.048, inset: -0.018, sunken: -0.032, element: -0.092 };
const DARK_STEPS = { surface: 0.05, raised: 0.08, inset: -0.025, sunken: 0.025, element: 0.12 };
// How much text each border mixes into the cards' color.
const LIGHT_BORDERS = [0.16, 0.22, 0.31, 0.52];
const DARK_BORDERS = [0.09, 0.12, 0.21, 0.33];

/** Every surface, text and border token from a page's background, and its cards' color if it has one. */
function surfaceTokens(page: string, cards: string | undefined, accent: string | undefined): PaperTokens {
    const dark = isDark(page);
    const steps = dark ? DARK_STEPS : LIGHT_STEPS;
    // a background as light as cards get leaves cards a step darker, or they'd vanish into it
    const nearWhite = !dark && hexToOklch(page).l + steps.surface > 1;
    const surface = cards ?? lighten(page, nearWhite ? -steps.surface : steps.surface);
    const raised = cards ? lighten(cards, dark ? 0.03 : 0.022) : lighten(page, nearWhite ? 0 : steps.raised);
    const sunken = lighten(page, steps.sunken);
    const { h, c } = hexToOklch(page);
    const text = oklchToHex({ l: dark ? 0.96 : 0.2, c: Math.min(c, dark ? 0.01 : 0.02), h });
    const [subtle, normal, strong, emphasis] = (dark ? DARK_BORDERS : LIGHT_BORDERS).map((amount) => mixHex(surface, text, amount));
    const tokens: PaperTokens = {
        "surface-app": page,
        surface,
        "surface-raised": raised,
        "surface-inset": lighten(page, steps.inset),
        "surface-sunken": sunken,
        "surface-element": lighten(page, steps.element),
        field: dark ? sunken : raised,
        text,
        "text-muted": readable(text, surface, 0.15, surface, TEXT_CONTRAST),
        "text-subtle": readable(text, surface, 0.38, surface, TEXT_CONTRAST),
        "text-faint": readable(text, surface, 0.45, surface, TEXT_CONTRAST),
        contrast: dark ? WHITE : BLACK,
        "border-subtle": subtle,
        border: normal,
        "border-strong": strong,
        "border-emphasis": emphasis,
    };
    // a custom accent as text (links, ticks) reads on the page and its cards
    if (accent) tokens["primary-ink"] = inked(accent, dark ? WHITE : BLACK, [page, surface], TEXT_CONTRAST);
    return tokens;
}

// paper-literal-ok: the values these choices write into PaperUI's own tracking and gap tokens; a token can't be set from itself
const SPACING = { tight: "-0.02em", normal: undefined, wide: "0.02em" } as const;
const DENSITY = { compact: "8px", normal: undefined, roomy: "16px" } as const;
const SHADOW = { flat: undefined, soft: "element-shadow", raised: "heavy-element-shadow" } as const;

/** The light or dark theme a look draws in: its background's, else its mode; undefined follows Paperboard's. */
export function lookTheme(style: PageStyle): "light" | "dark" | undefined {
    if (style.surfaces) return isDark(style.surfaces.page) ? "dark" : "light";
    return style.mode === "auto" ? undefined : style.mode;
}

/** The tokens a look sets over PaperUI's own. */
export function lookTokens(style: PageStyle): PaperTokens {
    const tokens: PaperTokens = {};
    const custom = isPresetAccent(style.accent) ? undefined : style.accent;
    if (custom) {
        tokens.primary = custom;
        tokens["on-primary"] = contrastRatio(custom, WHITE) >= LABEL_CONTRAST ? WHITE : BLACK;
    } else if (isPresetAccent(style.accent) && style.accent !== "blue") {
        tokens.primary = getVarCss(ACCENT_ROLES[style.accent]);
    }
    if (style.surfaces) Object.assign(tokens, surfaceTokens(style.surfaces.page, style.surfaces.cards, custom));
    if (style.radius !== undefined) {
        tokens["border-radius"] = `${style.radius}px`;
    } else if (style.corners === "sharp") {
        tokens["border-radius"] = getVarCss("uigap-third");
    } else if (style.corners === "round") {
        tokens["border-radius"] = getVarCss("uigap-double");
        tokens["control-radius"] = getVarCss("border-radius-pill");
        tokens["toggle-radius"] = getVarCss("border-radius-pill");
    }
    if (style.bodyFont) {
        tokens["font-family"] = fontStack(style.bodyFont);
        tokens["font-family-rounded"] = fontStack(style.bodyFont);
    } else if (style.font === "rounded") {
        tokens["font-family"] = getVarCss("font-family-rounded");
    } else if (style.font === "mono") {
        tokens["font-family"] = getVarCss("font-family-code");
    }
    if (style.headingFont) tokens["font-family-display"] = fontStack(style.headingFont);
    const spacing = style.headingSpacing && SPACING[style.headingSpacing];
    if (spacing) tokens["tracking-display"] = spacing;
    const density = style.density && DENSITY[style.density];
    if (density) tokens.uigap = density;
    const shadow = style.shadows && SHADOW[style.shadows];
    if (shadow) tokens["card-shadow"] = getVarCss(shadow);
    return tokens;
}

// A look being picked (a color dragged) shows on the page before it is saved.
const [draft, setDraft] = createSignal<PageStyle>();
/** Shows `style` on the page until it's saved, or the pick is dropped with undefined. */
export const draftStyle = setDraft;

/** The page, in its own look. Without a style yet (a page still loading), PaperUI's. */
export function PageLook(props: { style: PageStyle | undefined; class?: string; children: JSX.Element }) {
    const style = () => draft() ?? props.style;
    createEffect(
        on(
            () => [style()?.headingFont, style()?.bodyFont] as const,
            (fonts) => fonts.forEach((family) => family && ensureFont(family)),
        ),
    );
    return (
        <PaperProvider
            class={cx(styles.look, props.class)}
            theme={style() ? lookTheme(style()!) : undefined}
            tokens={style() ? lookTokens(style()!) : undefined}
        >
            {props.children}
        </PaperProvider>
    );
}
