// The site's look (its document's style), which each of its pages shares,
// as PaperUI draws it: a PaperProvider around the page alone, with its own
// theme and tokens over PaperUI's.
// The canvas and Preview both wrap the page in it, so the editor around the
// page keeps Paperboard's look while the page shows its own.
import { children as resolve, createContext, createEffect, on, Show, useContext, type Accessor, type JSX } from "solid-js";
import {
    contrastRatio,
    cx,
    getVar,
    getVarCss,
    hexToOklch,
    mixHex,
    oklchToHex,
    PaperProvider,
    type PaperRole,
    type PaperTokens,
} from "@mileniumhq/paperui";
import type { Fill, GRADIENT_DIRECTIONS, PageStyle } from "../lib/contract";
import { useAverageColor, useImageUrl } from "../editor/images";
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

/** The accent as a color, for a picker to start from: its own, or its preset's in Paperboard's theme. */
export const accentHex = (accent: PageStyle["accent"]) => (isPresetAccent(accent) ? getVar(ACCENT_ROLES[accent]) : accent);

/** Backgrounds tinted with the accent, two light and two dark, as a picker's quick picks. */
export function backgroundSwatches(accent: PageStyle["accent"]): string[] {
    const { c, h } = hexToOklch(accentHex(accent));
    return [0.985, 0.95, 0.24, 0.17].map((l) => oklchToHex({ l, c: Math.min(c, 0.03), h }));
}

// paper-literal-ok: the ends of the contrast scale the color math measures against, not styles
const WHITE = "#ffffff";
const BLACK = "#000000";

/** Text on a custom accent: white while it reads as a button's bold label (3:1), else black. */
const LABEL_CONTRAST = 3;
/** Body text: WCAG AA. */
const TEXT_CONTRAST = 4.5;

/** Whether text on `color` reads best light, so the page around it is dark. */
export const isDark = (color: string) => contrastRatio(color, WHITE) >= contrastRatio(color, BLACK);

/** `color` lighter (or darker, below 0) by `by` in OKLCH lightness, same hue and chroma. */
export function lighten(color: string, by: number): string {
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

/** Whether `cards` sit on the other side of light and dark from `page` (white cards on a black page). */
const across = (page: string, cards: string) => isDark(cards) !== isDark(page);

/**
 * Every surface, text and border token from a page's background, and its
 * cards' color if it has one. Text is the page's, and every surface PaperUI
 * paints (a tile, a list's rows, a code block) carries it, so cards across
 * light and dark from the page leave the surfaces a step off the page: only
 * a box set to the cards color (CardsLook) is drawn in it.
 */
function surfaceTokens(page: string, cards: string | undefined, accent: string | undefined): PaperTokens {
    const dark = isDark(page);
    const steps = dark ? DARK_STEPS : LIGHT_STEPS;
    const own = cards && !across(page, cards) ? cards : undefined;
    // a background as light as cards get leaves cards a step darker, or they'd vanish into it
    const nearWhite = !dark && hexToOklch(page).l + steps.surface > 1;
    const surface = own ?? lighten(page, nearWhite ? -steps.surface : steps.surface);
    const raised = own ? lighten(own, dark ? 0.03 : 0.022) : lighten(page, nearWhite ? 0 : steps.raised);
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

/** The look the page is drawn in now, for what is drawn on a fill to work it out again. */
const Look = createContext<Accessor<PageStyle | undefined>>(() => undefined);
/** The owner's own cards color, where a card is drawn in it: the page's, but not on a fill (whose cards are a step off it). */
const CardsColor = createContext<Accessor<string | undefined>>(() => undefined);

/** The page, in its own look. Without a style yet (a page still loading), PaperUI's. */
export function PageLook(props: { style: PageStyle | undefined; class?: string; children: JSX.Element }) {
    const style = () => props.style;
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
            <Look.Provider value={style}>
                <CardsColor.Provider value={() => style()?.surfaces?.cards}>{props.children}</CardsColor.Provider>
            </Look.Provider>
        </PaperProvider>
    );
}

// paper-literal-ok: CSS gradient directions, not styles
const GRADIENT: Record<(typeof GRADIENT_DIRECTIONS)[number], string> = { down: "to bottom", across: "to right", diagonal: "to bottom right" };
/** How much of a picture's own average color lies over it, so text reads on any part of it. */
const SCRIM = "40%";

/**
 * A fill of the owner's own and what is drawn on it, in the page's look
 * worked out again from the fill's color (a gradient's middle, a picture's
 * average): its text reads on it and its cards sit a step off it. The box
 * paints the fill itself.
 */
export function Filled(props: { fill: Fill; class?: string; children: JSX.Element }) {
    const style = useContext(Look);
    const url = useImageUrl(() => ("image" in props.fill ? props.fill.image : undefined));
    const average = useAverageColor(url);
    const color = (): string | undefined => {
        const fill = props.fill;
        if ("color" in fill) return fill.color;
        if ("from" in fill) return mixHex(fill.from, fill.to, 0.5);
        return average();
    };
    const tokens = (): PaperTokens | undefined => {
        const look = style();
        const on = color();
        const page = look ? lookTokens(look) : {};
        if (!on) return look ? page : undefined;
        const accent = look && !isPresetAccent(look.accent) ? look.accent : undefined;
        return { ...page, ...surfaceTokens(on, undefined, accent) };
    };
    const theme = () => {
        const on = color();
        if (on) return isDark(on) ? "dark" : "light";
        return style() ? lookTheme(style()!) : undefined;
    };
    const background = (): JSX.CSSProperties => {
        const fill = props.fill;
        if ("from" in fill) return { "background-image": `linear-gradient(${GRADIENT[fill.direction]}, ${fill.from}, ${fill.to})` };
        if (!("image" in fill) || !url()) return {};
        const scrim = color() ? `color-mix(in srgb, ${color()} ${SCRIM}, transparent)` : "transparent";
        return {
            "background-image": `linear-gradient(${scrim}, ${scrim}), url("${url()}")`,
            "background-size": "cover",
            "background-position": "center",
        };
    };
    return (
        <PaperProvider class={props.class} theme={theme()} tokens={tokens()} style={background()}>
            <CardsColor.Provider value={() => undefined}>{props.children}</CardsColor.Provider>
        </PaperProvider>
    );
}

/**
 * A box drawn in the owner's own cards color (a card, section, navbar or
 * page set to Front or Frontest), and what is in it. Cards across light and
 * dark from the page get the look worked out from their color, as a fill
 * does, so text reads on them; on the page's side, the page's look already
 * draws them.
 */
export function CardsLook(props: { class?: string; children: JSX.Element }) {
    const style = useContext(Look);
    const cards = useContext(CardsColor);
    const view = resolve(() => props.children);
    const own = () => {
        const page = style()?.surfaces?.page;
        const color = cards();
        return page && color && across(page, color) ? color : undefined;
    };
    const tokens = (color: string): PaperTokens => {
        const look = style()!;
        const accent = isPresetAccent(look.accent) ? undefined : look.accent;
        return { ...lookTokens(look), ...surfaceTokens(color, color, accent) };
    };
    return (
        <Show when={own()} fallback={view()}>
            {(color) => (
                <PaperProvider class={props.class} theme={isDark(color()) ? "dark" : "light"} tokens={tokens(color())}>
                    {view()}
                </PaperProvider>
            )}
        </Show>
    );
}
