// One setting of a node, drawn by its control kind (lib/components.ts). A
// change goes to `set`, which applies it to the page at once.
import { For, Match, Show, Switch, type JSX } from "solid-js";
import {
    PaperFlex,
    PaperInput,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperSwatch,
    PaperText,
    PaperToggle,
    type PaperColor,
} from "@mileniumhq/paperui";
import { ALIGNS, BACKGROUNDS, SPACINGS, type Choice, type PropSpec } from "../lib/components";
import type { PropValue, ValueDefinition } from "../lib/contract";
import { RichTextField } from "../fields/RichTextField";
import { Segmented } from "./Segmented";
import { t } from "../lang";

/** What each Align choice looks like. */
const ALIGN_ICONS: Record<string, string> = { start: "align_horizontal_left", center: "align_horizontal_center", end: "align_horizontal_right" };
/** The surface each Background choice draws (PaperCard's surfaces). */
const BACKGROUND_COLORS: Record<string, PaperColor | undefined> = {
    front: "surface",
    frontest: "surface-raised",
    back: "surface-sunken",
    element: "surface-element",
    transparent: undefined,
};

const isRef = (value: PropValue | undefined): value is { value: string } => typeof value === "object" && value !== null && !Array.isArray(value);

/** A setting's name over its control, for the controls with no label of their own. */
function Labelled(props: { label: string; children: JSX.Element; aside?: string }) {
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

/** One of a few words, side by side. */
function Choices(props: { label: string; choices: readonly Choice[]; value: PropValue | undefined; set: (value: string) => void }) {
    return (
        <Labelled label={props.label}>
            <Segmented
                label={props.label}
                segments={props.choices.map((choice) => ({ value: choice.value, label: choice.label() }))}
                value={typeof props.value === "string" ? props.value : undefined}
                onChange={props.set}
            />
        </Labelled>
    );
}

export function PropControl(props: {
    /** the node's id, so two nodes' controls never share a group name */
    nodeId: string;
    spec: PropSpec;
    value: PropValue | undefined;
    set: (value: PropValue) => void;
    /** the page's values, for a setting that can show one */
    values: readonly ValueDefinition[];
}) {
    const name = () => `${props.nodeId}-${props.spec.key}`;
    const label = () => props.spec.label();
    const text = () => (typeof props.value === "string" ? props.value : "");
    return (
        <Switch>
            <Match when={props.spec.control === "richText"}>
                <RichTextField label={label()} value={Array.isArray(props.value) ? props.value : []} values={props.values} onChange={props.set} />
            </Match>
            <Match when={props.spec.control === "text"}>
                <PaperInput fullWidth label={label()} placeholder={label()} value={text()} onInput={(e) => props.set(e.currentTarget.value)} />
            </Match>
            <Match when={props.spec.control === "icon"}>
                <PaperInput
                    fullWidth
                    label={label()}
                    placeholder={t("inspector.iconPlaceholder")}
                    icon={text() || undefined}
                    value={text()}
                    onInput={(e) => props.set(e.currentTarget.value.trim())}
                />
            </Match>
            <Match when={props.spec.control === "choice" && props.spec.choices}>
                {(choices) => (
                    <Show
                        when={choices().length <= 3}
                        fallback={
                            <PaperSelectMenu name={name()} fullWidth label={label()} value={text()} onValueChange={(value) => props.set(String(value))}>
                                <For each={choices()}>{(choice) => <PaperSelectMenuItem value={choice.value}>{choice.label()}</PaperSelectMenuItem>}</For>
                            </PaperSelectMenu>
                        }
                    >
                        <Choices label={label()} choices={choices()} value={props.value} set={props.set} />
                    </Show>
                )}
            </Match>
            <Match when={props.spec.control === "spacing"}>
                <Choices label={label()} choices={SPACINGS} value={props.value} set={props.set} />
            </Match>
            <Match when={props.spec.control === "align"}>
                <Labelled label={label()} aside={ALIGNS.find((choice) => choice.value === props.value)?.label()}>
                    <Segmented
                        label={label()}
                        iconOnly
                        segments={ALIGNS.map((choice) => ({ value: choice.value, label: choice.label(), icon: ALIGN_ICONS[choice.value] }))}
                        value={text()}
                        onChange={props.set}
                    />
                </Labelled>
            </Match>
            <Match when={props.spec.control === "background"}>
                <Labelled label={label()} aside={BACKGROUNDS.find((choice) => choice.value === props.value)?.label()}>
                    <Segmented
                        label={label()}
                        iconOnly
                        segments={BACKGROUNDS.map((choice) => {
                            const color = BACKGROUND_COLORS[choice.value];
                            // no surface has nothing to draw, so it shows the "no fill" sign
                            return color ? { value: choice.value, label: choice.label(), picture: <PaperSwatch size="large" color={color} /> } : { value: choice.value, label: choice.label(), icon: "format_color_reset" };
                        })}
                        value={text()}
                        onChange={props.set}
                    />
                </Labelled>
            </Match>
            <Match when={props.spec.control === "toggle"}>
                <PaperFlex direction="row" align="center" justify="space-between" gap="half">
                    <PaperText preset="caption">{label()}</PaperText>
                    <PaperToggle aria-label={label()} checked={props.value === true} onChange={(checked) => props.set(checked)} />
                </PaperFlex>
            </Match>
            <Match when={props.spec.control === "number"}>
                <NumberControl name={name()} label={label()} value={props.value} set={props.set} values={props.values} />
            </Match>
            <Match when={props.spec.control === "valueList"}>
                <Show
                    when={props.values.some((value) => value.type === "list")}
                    fallback={
                        <Labelled label={label()}>
                            <PaperText preset="hint">{t("inspector.noLists")}</PaperText>
                        </Labelled>
                    }
                >
                    <PaperSelectMenu
                        name={name()}
                        fullWidth
                        label={label()}
                        placeholder={t("inspector.pickList")}
                        value={isRef(props.value) ? props.value.value : undefined}
                        onValueChange={(value) => props.set({ value: String(value) })}
                    >
                        <For each={props.values.filter((value) => value.type === "list")}>
                            {(value) => (
                                <PaperSelectMenuItem value={value.name} icon="list">
                                    {value.name}
                                </PaperSelectMenuItem>
                            )}
                        </For>
                    </PaperSelectMenu>
                </Show>
            </Match>
        </Switch>
    );
}

const FIXED = "";

/** A fixed number, or one of the page's number values. */
function NumberControl(props: { name: string; label: string; value: PropValue | undefined; set: (value: PropValue) => void; values: readonly ValueDefinition[] }) {
    const numbers = () => props.values.filter((value) => value.type === "number");
    const source = () => (isRef(props.value) ? props.value.value : FIXED);
    return (
        <PaperFlex direction="column" gap="half">
            <Show when={numbers().length > 0}>
                <PaperSelectMenu
                    name={props.name}
                    fullWidth
                    label={props.label}
                    value={source()}
                    onValueChange={(value) => props.set(value === FIXED ? 0 : { value: String(value) })}
                >
                    <PaperSelectMenuItem value={FIXED} icon="pin">
                        {t("inspector.fixedNumber")}
                    </PaperSelectMenuItem>
                    <For each={numbers()}>
                        {(value) => (
                            <PaperSelectMenuItem value={value.name} icon="123">
                                {value.name}
                            </PaperSelectMenuItem>
                        )}
                    </For>
                </PaperSelectMenu>
            </Show>
            <Show when={source() === FIXED}>
                <PaperInput
                    fullWidth
                    type="number"
                    label={numbers().length > 0 ? undefined : props.label}
                    aria-label={props.label}
                    value={typeof props.value === "number" ? props.value : 0}
                    onInput={(e) => {
                        const number = e.currentTarget.valueAsNumber;
                        if (Number.isFinite(number)) props.set(number);
                    }}
                />
            </Show>
        </PaperFlex>
    );
}
