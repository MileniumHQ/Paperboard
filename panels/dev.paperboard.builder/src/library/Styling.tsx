// The library's Styling: how the open page looks to its visitors, over
// PaperUI's own look. Each choice applies at once to the canvas and to
// Preview (canvas/look.tsx), never to the editor around them.
import { For, Show, type JSX } from "solid-js";
import { PaperButton, PaperButtonGroup, PaperFlex, PaperIcon, PaperSwatch, PaperText } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { ACCENT_ROLES } from "../canvas/look";
import { ACCENTS, CORNERS, FONTS, MODES, type PageStyle } from "../lib/contract";
import { t } from "../lang";

const ACCENT_LABELS: Record<PageStyle["accent"], () => string> = {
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

export function StylingPane() {
    const editor = useEditor();
    const set = <K extends keyof PageStyle>(key: K, value: PageStyle[K]) => {
        if (editor.document()?.style[key] === value) return;
        editor.apply((doc) => ({ ...doc, style: { ...doc.style, [key]: value } }));
    };
    return (
        <Show when={editor.document()?.style}>
            {(style) => (
                <PaperFlex direction="column" gap="full">
                    <Setting label={t("styling.accent")} aside={ACCENT_LABELS[style().accent]()}>
                        <PaperButtonGroup size="small" fullWidth aria-label={t("styling.accent")}>
                            <For each={ACCENTS}>
                                {(accent) => (
                                    <PaperButton icon title={ACCENT_LABELS[accent]()} aria-label={ACCENT_LABELS[accent]()} aria-pressed={style().accent === accent} onClick={() => set("accent", accent)}>
                                        <PaperSwatch size="large" color={ACCENT_ROLES[accent]} />
                                    </PaperButton>
                                )}
                            </For>
                        </PaperButtonGroup>
                    </Setting>
                    <Setting label={t("styling.corners")}>
                        <PaperButtonGroup size="small" fullWidth aria-label={t("styling.corners")}>
                            <For each={CORNERS}>
                                {(corners) => (
                                    <PaperButton aria-pressed={style().corners === corners} onClick={() => set("corners", corners)}>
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
                                    <PaperButton aria-pressed={style().font === font} onClick={() => set("font", font)}>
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
                                    <PaperButton aria-pressed={style().mode === mode} title={mode === "auto" ? t("styling.autoHint") : undefined} onClick={() => set("mode", mode)}>
                                        <PaperIcon>{MODE_ICONS[mode]}</PaperIcon>
                                        {MODE_LABELS[mode]()}
                                    </PaperButton>
                                )}
                            </For>
                        </PaperButtonGroup>
                    </Setting>
                </PaperFlex>
            )}
        </Show>
    );
}

/** A setting's name over its choices, with the picked one's name beside it when the choices are pictures. */
function Setting(props: { label: string; aside?: string; children: JSX.Element }) {
    return (
        <PaperFlex direction="column" gap="onefourth" minWidth={0}>
            <PaperFlex direction="row" align="center" justify="space-between" gap="half">
                <PaperText preset="caption">{props.label}</PaperText>
                <Show when={props.aside}>
                    <PaperText preset="caption" color="text-subtle">{props.aside}</PaperText>
                </Show>
            </PaperFlex>
            {props.children}
        </PaperFlex>
    );
}
