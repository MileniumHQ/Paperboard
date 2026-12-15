// The library's Styling: how the open page looks to its visitors, over
// PaperUI's own look. Each choice applies at once to the canvas and to
// Preview (canvas/look.tsx), never to the editor around them. The presets
// come first; More holds the finer choices, each of which, once made,
// takes over from its preset until the preset is picked again.
import { createSignal, For, Show, type JSX } from "solid-js";
import {
    getVar,
    hexToOklch,
    oklchToHex,
    PaperButton,
    PaperButtonGroup,
    PaperCollapsible,
    PaperColorPicker,
    PaperFlex,
    PaperIcon,
    PaperPopover,
    PaperRange,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperSwatch,
    PaperText,
} from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { ACCENT_ROLES, draftStyle, isPresetAccent } from "../canvas/look";
import { ensureFontPreviews, previewStack } from "../canvas/fonts";
import { GOOGLE_FONTS } from "../lib/fonts";
import { ACCENTS, CORNERS, DENSITIES, FONTS, HEADING_SPACINGS, MAX_RADIUS, MODES, SHADOWS, type HexColor, type PageStyle } from "../lib/contract";
import { t } from "../lang";

const ACCENT_LABELS: Record<(typeof ACCENTS)[number], () => string> = {
    blue: () => t("styling.accents.blue"),
    purple: () => t("styling.accents.purple"),
    green: () => t("styling.accents.green"),
    orange: () => t("styling.accents.orange"),
    pink: () => t("styling.accents.pink"),
    teal: () => t("styling.accents.teal"),
};
const CORNER_LABELS: Record<PageStyle["corners"], () => string> = {
    sharp: () => t("styling.cornerChoices.sharp"),
    normal: () => t("styling.cornerChoices.normal"),
    round: () => t("styling.cornerChoices.round"),
};
/** The radius each corners preset draws at PaperUI's own spacing, for the Radius slider to start from. */
const CORNER_RADIUS: Record<PageStyle["corners"], number> = { sharp: 4, normal: 12, round: 24 };
const FONT_LABELS: Record<PageStyle["font"], () => string> = {
    standard: () => t("styling.fonts.standard"),
    rounded: () => t("styling.fonts.rounded"),
    mono: () => t("styling.fonts.mono"),
};
const MODE_LABELS: Record<PageStyle["mode"], () => string> = {
    auto: () => t("styling.modes.auto"),
    light: () => t("styling.modes.light"),
    dark: () => t("styling.modes.dark"),
};
const MODE_ICONS: Record<PageStyle["mode"], string> = { auto: "brightness_auto", light: "light_mode", dark: "dark_mode" };
const SPACING_LABELS: Record<(typeof HEADING_SPACINGS)[number], () => string> = {
    tight: () => t("styling.headingSpacings.tight"),
    normal: () => t("styling.headingSpacings.normal"),
    wide: () => t("styling.headingSpacings.wide"),
};
const SHADOW_LABELS: Record<(typeof SHADOWS)[number], () => string> = {
    flat: () => t("styling.shadowChoices.flat"),
    soft: () => t("styling.shadowChoices.soft"),
    raised: () => t("styling.shadowChoices.raised"),
};
const DENSITY_LABELS: Record<(typeof DENSITIES)[number], () => string> = {
    compact: () => t("styling.densities.compact"),
    normal: () => t("styling.densities.normal"),
    roomy: () => t("styling.densities.roomy"),
};

/** `style` with `change` over it; a field changed to undefined is left out, as a saved page leaves it. */
function restyle(style: PageStyle, change: Partial<PageStyle>): PageStyle {
    const next: Record<string, unknown> = { ...style, ...change };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    return next as PageStyle;
}

/** The accent as a color, for the picker to start from: its own, or its preset's in Paperboard's theme. */
const accentHex = (accent: PageStyle["accent"]) => (isPresetAccent(accent) ? getVar(ACCENT_ROLES[accent]) : accent);

/** `color` lighter by `by` in OKLCH lightness. */
function lighten(color: string, by: number): string {
    const { l, c, h } = hexToOklch(color);
    return oklchToHex({ l: Math.min(1, Math.max(0, l + by)), c, h });
}

export function StylingPane() {
    const editor = useEditor();
    const save = (change: Partial<PageStyle>) => {
        const style = editor.document()?.style;
        if (!style) return;
        const next = restyle(style, change);
        if (JSON.stringify(next) !== JSON.stringify(style)) editor.apply((doc) => ({ ...doc, style: restyle(doc.style, change) }));
    };
    // a color being dragged shows on the page, and is saved once it's let go
    const show = (change: Partial<PageStyle>) => {
        const style = editor.document()?.style;
        if (style) draftStyle(restyle(style, change));
    };
    const settle = (change: Partial<PageStyle>) => {
        save(change);
        draftStyle(undefined);
    };
    return (
        <Show when={editor.document()?.style}>
            {(style) => {
                // backgrounds tinted with the accent, two light and two dark, as quick picks
                const backgrounds = () => {
                    const { c, h } = hexToOklch(accentHex(style().accent));
                    return [0.985, 0.95, 0.24, 0.17].map((l) => oklchToHex({ l, c: Math.min(c, 0.03), h }));
                };
                const cards = () => {
                    const page = style().surfaces?.page;
                    return page ? [-0.06, -0.03, 0.03, 0.06].map((by) => lighten(page, by)) : [];
                };
                return (
                    <PaperFlex direction="column" gap="full">
                        <Setting label={t("styling.accent")}>
                            <AccentPicker style={style()} onPreset={(accent) => save({ accent })} onInput={(accent) => show({ accent })} onChange={(accent) => settle({ accent })} />
                        </Setting>
                        <Setting label={t("styling.corners")}>
                            <PaperButtonGroup size="small" fullWidth aria-label={t("styling.corners")}>
                                <For each={CORNERS}>
                                    {(corners) => (
                                        <PaperButton aria-pressed={style().radius === undefined && style().corners === corners} onClick={() => save({ corners, radius: undefined })}>
                                            {CORNER_LABELS[corners]()}
                                        </PaperButton>
                                    )}
                                </For>
                            </PaperButtonGroup>
                        </Setting>
                        <Setting label={t("styling.font")}>
                            <PaperButtonGroup size="small" fullWidth aria-label={t("styling.font")}>
                                <For each={FONTS}>
                                    {(font) => (
                                        <PaperButton aria-pressed={!style().bodyFont && style().font === font} onClick={() => save({ font, bodyFont: undefined })}>
                                            {FONT_LABELS[font]()}
                                        </PaperButton>
                                    )}
                                </For>
                            </PaperButtonGroup>
                        </Setting>
                        <Setting label={t("styling.mode")}>
                            <PaperButtonGroup size="small" fullWidth aria-label={t("styling.mode")}>
                                <For each={MODES}>
                                    {(mode) => (
                                        <PaperButton
                                            aria-pressed={!style().surfaces && style().mode === mode}
                                            title={mode === "auto" ? t("styling.autoHint") : undefined}
                                            onClick={() => save({ mode, surfaces: undefined })}
                                        >
                                            <PaperIcon>{MODE_ICONS[mode]}</PaperIcon>
                                            {MODE_LABELS[mode]()}
                                        </PaperButton>
                                    )}
                                </For>
                            </PaperButtonGroup>
                        </Setting>
                        <PaperCollapsible title={t("styling.more")} onOpenChange={(open) => open && ensureFontPreviews()}>
                            <PaperFlex direction="column" gap="full">
                                <Group title={t("styling.groups.colors")}>
                                    <Setting label={t("styling.background")}>
                                        <ColorButton
                                            label={t("styling.background")}
                                            value={style().surfaces?.page}
                                            empty={t("styling.themeBackground")}
                                            start={() => getVar("surface-app")}
                                            swatches={backgrounds()}
                                            onInput={(page) => show({ surfaces: { ...style().surfaces, page } })}
                                            onChange={(page) => settle({ surfaces: { ...style().surfaces, page } })}
                                            onClear={() => save({ surfaces: undefined })}
                                        />
                                    </Setting>
                                    <Show when={style().surfaces}>
                                        {(surfaces) => (
                                            <Setting label={t("styling.cards")}>
                                                <ColorButton
                                                    label={t("styling.cards")}
                                                    value={surfaces().cards}
                                                    empty={t("styling.autoCards")}
                                                    start={() => lighten(surfaces().page, 0.04)}
                                                    swatches={cards()}
                                                    onInput={(cards) => show({ surfaces: { page: surfaces().page, cards } })}
                                                    onChange={(cards) => settle({ surfaces: { page: surfaces().page, cards } })}
                                                    onClear={() => save({ surfaces: { page: surfaces().page } })}
                                                />
                                            </Setting>
                                        )}
                                    </Show>
                                </Group>
                                <Group title={t("styling.groups.type")}>
                                    <Setting label={t("styling.headingFont")}>
                                        <FontMenu name="headingFont" value={style().headingFont} empty={t("styling.sameAsBody")} onChange={(headingFont) => save({ headingFont })} />
                                    </Setting>
                                    <Setting label={t("styling.bodyFont")}>
                                        <FontMenu name="bodyFont" value={style().bodyFont} empty={FONT_LABELS[style().font]()} onChange={(bodyFont) => save({ bodyFont })} />
                                    </Setting>
                                    <Setting label={t("styling.headingSpacing")}>
                                        <PaperButtonGroup size="small" fullWidth aria-label={t("styling.headingSpacing")}>
                                            <For each={HEADING_SPACINGS}>
                                                {(spacing) => (
                                                    <PaperButton aria-pressed={(style().headingSpacing ?? "normal") === spacing} onClick={() => save({ headingSpacing: spacing === "normal" ? undefined : spacing })}>
                                                        {SPACING_LABELS[spacing]()}
                                                    </PaperButton>
                                                )}
                                            </For>
                                        </PaperButtonGroup>
                                    </Setting>
                                </Group>
                                <Group title={t("styling.groups.shape")}>
                                    <Setting label={t("styling.radius")}>
                                        <RadiusRange value={style().radius ?? CORNER_RADIUS[style().corners]} onInput={(radius) => show({ radius })} onChange={(radius) => settle({ radius })} />
                                    </Setting>
                                    <Setting label={t("styling.shadows")}>
                                        <PaperButtonGroup size="small" fullWidth aria-label={t("styling.shadows")}>
                                            <For each={SHADOWS}>
                                                {(shadows) => (
                                                    <PaperButton aria-pressed={(style().shadows ?? "flat") === shadows} onClick={() => save({ shadows: shadows === "flat" ? undefined : shadows })}>
                                                        {SHADOW_LABELS[shadows]()}
                                                    </PaperButton>
                                                )}
                                            </For>
                                        </PaperButtonGroup>
                                    </Setting>
                                </Group>
                                <Group title={t("styling.groups.spacing")}>
                                    <Setting label={t("styling.density")}>
                                        <PaperButtonGroup size="small" fullWidth aria-label={t("styling.density")}>
                                            <For each={DENSITIES}>
                                                {(density) => (
                                                    <PaperButton aria-pressed={(style().density ?? "normal") === density} onClick={() => save({ density: density === "normal" ? undefined : density })}>
                                                        {DENSITY_LABELS[density]()}
                                                    </PaperButton>
                                                )}
                                            </For>
                                        </PaperButtonGroup>
                                    </Setting>
                                </Group>
                            </PaperFlex>
                        </PaperCollapsible>
                    </PaperFlex>
                );
            }}
        </Show>
    );
}

/** The preset accents, and one more for any color, which opens a picker. */
function AccentPicker(props: {
    style: PageStyle;
    onPreset: (accent: (typeof ACCENTS)[number]) => void;
    onInput: (accent: HexColor) => void;
    onChange: (accent: HexColor) => void;
}) {
    const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
    const [open, setOpen] = createSignal(false);
    const custom = () => (isPresetAccent(props.style.accent) ? undefined : props.style.accent);
    return (
        <>
            <PaperButtonGroup size="small" fullWidth aria-label={t("styling.accent")}>
                <For each={ACCENTS}>
                    {(accent) => (
                        <PaperButton icon title={ACCENT_LABELS[accent]()} aria-label={ACCENT_LABELS[accent]()} aria-pressed={props.style.accent === accent} onClick={() => props.onPreset(accent)}>
                            <PaperSwatch size="large" color={ACCENT_ROLES[accent]} />
                        </PaperButton>
                    )}
                </For>
                <PaperButton ref={setAnchor} icon title={t("styling.customColor")} aria-label={t("styling.customColor")} aria-pressed={!!custom()} aria-expanded={open()} onClick={() => setOpen(!open())}>
                    <Show when={custom()} fallback={<PaperIcon>colorize</PaperIcon>}>
                        {(color) => <PaperSwatch size="large" color={color()} />}
                    </Show>
                </PaperButton>
            </PaperButtonGroup>
            <ColorPopover
                open={open()}
                anchor={anchor()}
                title={t("styling.accent")}
                value={accentHex(props.style.accent)}
                swatches={ACCENTS.map((accent) => getVar(ACCENT_ROLES[accent]))}
                onInput={props.onInput}
                onChange={props.onChange}
                onClose={() => setOpen(false)}
            />
        </>
    );
}

/** A color setting: its color and hex, opening a picker; with a way back to the theme's own. */
function ColorButton(props: {
    label: string;
    value: HexColor | undefined;
    /** what it says with no color of its own */
    empty: string;
    /** the color the picker starts from with none of its own */
    start: () => string;
    swatches: readonly string[];
    onInput: (color: HexColor) => void;
    onChange: (color: HexColor) => void;
    onClear: () => void;
}) {
    const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
    const [open, setOpen] = createSignal(false);
    return (
        <PaperFlex direction="row" gap="onefourth" align="center">
            <PaperButton ref={setAnchor} size="small" variant="outline" fullWidth aria-expanded={open()} onClick={() => setOpen(!open())}>
                <PaperSwatch size="large" color={props.value ?? props.start()} />
                {props.value ?? props.empty}
            </PaperButton>
            <Show when={props.value}>
                <PaperButton size="small" variant="text" icon title={t("styling.useTheme")} aria-label={t("styling.useTheme")} onClick={() => props.onClear()}>
                    <PaperIcon>format_color_reset</PaperIcon>
                </PaperButton>
            </Show>
            <ColorPopover
                open={open()}
                anchor={anchor()}
                title={props.label}
                value={props.value ?? props.start()}
                swatches={props.swatches}
                onInput={props.onInput}
                onChange={props.onChange}
                onClose={() => setOpen(false)}
            />
        </PaperFlex>
    );
}

function ColorPopover(props: {
    open: boolean;
    anchor: HTMLElement | undefined;
    title: string;
    value: string;
    swatches: readonly string[];
    onInput: (color: HexColor) => void;
    onChange: (color: HexColor) => void;
    onClose: () => void;
}) {
    const close = () => {
        // a drag still showing when the picker closes is dropped, not saved
        draftStyle(undefined);
        props.onClose();
    };
    return (
        <PaperPopover open={props.open} anchor={props.anchor} placement="below" title={props.title} onClose={close}>
            <PaperColorPicker
                value={props.value}
                swatches={props.swatches}
                onInput={(color) => props.onInput(color as HexColor)}
                onChange={(color) => props.onChange(color as HexColor)}
            />
        </PaperPopover>
    );
}

/** Builder's fonts, each name in its own font, searchable; the first choice keeps the page's own. */
function FontMenu(props: { name: string; value: string | undefined; empty: string; onChange: (family: string | undefined) => void }) {
    const NONE = "";
    return (
        <PaperSelectMenu
            name={props.name}
            fullWidth
            searchable
            searchPlaceholder={t("styling.searchFonts")}
            value={props.value ?? NONE}
            onValueChange={(value) => props.onChange(value === NONE ? undefined : String(value))}
        >
            <PaperSelectMenuItem value={NONE}>{props.empty}</PaperSelectMenuItem>
            <For each={GOOGLE_FONTS}>
                {(font) => (
                    <PaperSelectMenuItem value={font.family} keywords={font.category}>
                        <span style={{ "font-family": previewStack(font.family) }}>{font.family}</span>
                    </PaperSelectMenuItem>
                )}
            </For>
        </PaperSelectMenu>
    );
}

function RadiusRange(props: { value: number; onInput: (radius: number) => void; onChange: (radius: number) => void }) {
    return (
        <PaperRange
            aria-label={t("styling.radius")}
            value={props.value}
            min={0}
            max={MAX_RADIUS}
            step={1}
            valueText={(value) => t("styling.pixels", { value })}
            onInput={props.onInput}
            onChange={props.onChange}
        />
    );
}

/** A group of More's settings under its name. */
function Group(props: { title: string; children: JSX.Element }) {
    return (
        <PaperFlex direction="column" gap="half">
            <PaperText preset="heading">{props.title}</PaperText>
            {props.children}
        </PaperFlex>
    );
}

/** A setting's name over its choices. */
function Setting(props: { label: string; children: JSX.Element }) {
    return (
        <PaperFlex direction="column" gap="onefourth" minWidth={0}>
            <PaperText preset="caption">{props.label}</PaperText>
            {props.children}
        </PaperFlex>
    );
}
