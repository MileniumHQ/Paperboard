// The Icon setting: a searchable list of icons by their names in plain
// words, each drawn beside its name. The page stores the icon's id.
import { For, Show } from "solid-js";
import { PaperSelectMenu, PaperSelectMenuItem } from "@mileniumhq/paperui";
import { ICONS } from "./icons";
import { t } from "../lang";

/** No icon; offered only where a component can go without one. */
const NONE = "";

export function IconField(props: {
    /** the menu's name, so two nodes' menus never share one */
    name: string;
    label: string;
    value: string;
    /** "None" is a choice: the component draws fine without an icon */
    optional: boolean;
    onChange: (icon: string) => void;
}) {
    return (
        <PaperSelectMenu
            name={props.name}
            fullWidth
            searchable
            searchPlaceholder={t("inspector.searchIcons")}
            label={props.label}
            value={props.value}
            onValueChange={(value) => props.onChange(String(value))}
        >
            <Show when={props.optional}>
                <PaperSelectMenuItem value={NONE} icon="block">
                    {t("inspector.noIcon")}
                </PaperSelectMenuItem>
            </Show>
            {/* an icon from outside this list (a page made elsewhere) still shows what it is */}
            <Show when={props.value !== NONE && !ICONS.has(props.value)}>
                <PaperSelectMenuItem value={props.value} icon={props.value}>
                    {props.value}
                </PaperSelectMenuItem>
            </Show>
            <For each={[...ICONS]}>
                {([icon, label]) => (
                    <PaperSelectMenuItem value={icon} icon={icon} keywords={icon.replaceAll("_", " ")}>
                        {label()}
                    </PaperSelectMenuItem>
                )}
            </For>
        </PaperSelectMenu>
    );
}
