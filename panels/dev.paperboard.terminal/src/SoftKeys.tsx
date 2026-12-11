// The row above a phone's on-screen keyboard: the keys a shell needs that the
// keyboard doesn't have. It never takes the keyboard's cursor from the screen
// (a press is cancelled before it can move focus), so the keyboard stays up.
import { For } from "solid-js";
import { PaperButton, PaperFlex, PaperIcon } from "@mileniumhq/paperui";
import type { NamedKey } from "./lib/softKeys";
import { t } from "./lang";

type Press = { key: NamedKey } | { type: string } | { modifier: "ctrl" | "alt" } | { action: "paste" | "copy" };

interface KeyDef {
    label: string;
    /** the glyph, when the key is drawn as one */
    icon?: string;
    /** what the key is called to a screen reader */
    name: string;
    press: Press;
}

// the order is how often a shell needs them: what fits the width of a phone
// without scrolling comes first, the rest scrolls
function softKeys(): KeyDef[] {
    return [
        { label: t("softKeys.esc"), name: t("softKeys.escName"), press: { key: "esc" } },
        { label: t("softKeys.tab"), name: t("softKeys.tab"), press: { key: "tab" } },
        { label: t("softKeys.ctrl"), name: t("softKeys.ctrlName"), press: { modifier: "ctrl" } },
        { label: "←", icon: "arrow_back", name: t("softKeys.left"), press: { key: "left" } },
        { label: "↓", icon: "arrow_downward", name: t("softKeys.down"), press: { key: "down" } },
        { label: "↑", icon: "arrow_upward", name: t("softKeys.up"), press: { key: "up" } },
        { label: "→", icon: "arrow_forward", name: t("softKeys.right"), press: { key: "right" } },
        { label: t("common.paste"), icon: "content_paste", name: t("common.paste"), press: { action: "paste" } },
        { label: t("common.copy"), icon: "content_copy", name: t("softKeys.copyName"), press: { action: "copy" } },
        { label: t("softKeys.alt"), name: t("softKeys.alt"), press: { modifier: "alt" } },
        { label: "|", name: t("softKeys.pipe"), press: { type: "|" } },
        { label: "~", name: t("softKeys.tilde"), press: { type: "~" } },
        { label: "/", name: t("softKeys.slash"), press: { type: "/" } },
        { label: "-", name: t("softKeys.dash"), press: { type: "-" } },
        { label: t("softKeys.home"), name: t("softKeys.home"), press: { key: "home" } },
        { label: t("softKeys.end"), name: t("softKeys.end"), press: { key: "end" } },
        { label: t("softKeys.pageUp"), name: t("softKeys.pageUpName"), press: { key: "pageUp" } },
        { label: t("softKeys.pageDown"), name: t("softKeys.pageDownName"), press: { key: "pageDown" } },
    ];
}

export interface SoftKeysProps {
    ctrl: boolean;
    alt: boolean;
    onToggle: (modifier: "ctrl" | "alt") => void;
    onKey: (key: NamedKey) => void;
    onType: (text: string) => void;
    onCopy: () => void;
    onPaste: () => void;
    onHideKeyboard: () => void;
}

export default function SoftKeys(props: SoftKeysProps) {
    const run = (press: Press) => {
        if ("key" in press) props.onKey(press.key);
        else if ("type" in press) props.onType(press.type);
        else if ("modifier" in press) props.onToggle(press.modifier);
        else if (press.action === "copy") props.onCopy();
        else props.onPaste();
    };
    const latched = (press: Press) => "modifier" in press && props[press.modifier];
    const keys = softKeys();
    return (
        <PaperFlex
            direction="row"
            align="center"
            gap="half"
            padding="half"
            fullWidth
            background="surface-sunken"
            role="toolbar"
            aria-label={t("softKeys.label")}
            // a press must not move the cursor out of the screen, or the keyboard goes
            onMouseDown={(e: MouseEvent) => e.preventDefault()}
        >
            <PaperFlex direction="row" align="center" gap="half" flex minWidth={0} overflowX="auto">
                <For each={keys}>
                    {(def) => (
                        <PaperButton
                            size="small"
                            variant={latched(def.press) ? "primary" : "outline"}
                            icon={Boolean(def.icon)}
                            aria-label={def.name}
                            aria-pressed={"modifier" in def.press ? latched(def.press) : undefined}
                            title={def.name}
                            onClick={() => run(def.press)}
                        >
                            {def.icon ? <PaperIcon>{def.icon}</PaperIcon> : def.label}
                        </PaperButton>
                    )}
                </For>
            </PaperFlex>
            <PaperButton size="small" variant="outline" icon aria-label={t("softKeys.hideKeyboard")} title={t("softKeys.hideKeyboard")} onClick={props.onHideKeyboard}>
                <PaperIcon>keyboard_hide</PaperIcon>
            </PaperButton>
        </PaperFlex>
    );
}
