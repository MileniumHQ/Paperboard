// One setting of a node, drawn by its control kind (lib/components.ts). A
// change goes to `set`, which applies it to the page at once.
import { createEffect, createSignal, For, Match, on, onCleanup, Show, Switch, type JSX } from "solid-js";
import {
    getVarCss,
    PaperButton,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperCheckbox,
    PaperSwatch,
    PaperText,
    showError,
    type PaperColor,
} from "@mileniumhq/paperui";
import { ALIGNS, BACKGROUNDS, SPACINGS, type Choice, type PropSpec } from "../lib/components";
import type { PropValue, ValueDefinition } from "../lib/contract";
import { pickImage, useImageUrl } from "../editor/images";
import { RichTextField } from "../fields/RichTextField";
import { IconField } from "../fields/IconField";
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
    /** what a new component of this kind starts with here: an icon or image that starts empty can go back to none */
    initial: PropValue | undefined;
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
                <IconField name={name()} label={label()} value={text()} optional={props.initial === ""} onChange={props.set} />
            </Match>
            <Match when={props.spec.control === "image"}>
                <ImageControl label={label()} value={text()} optional={props.initial === ""} set={props.set} />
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
                <PaperCheckbox label={label()} checked={props.value === true} onChange={(checked) => props.set(checked)} />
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

/** A picture chosen from the owner's computer: a button when empty, or a small thumbnail with Replace and (when optional) Remove. */
function ImageControl(props: { label: string; value: string; optional: boolean; set: (value: string) => void }) {
    const url = useImageUrl(() => props.value || undefined);
    const [picking, setPicking] = createSignal(false);
    const [broken, setBroken] = createSignal(false);
    createEffect(
        on(
            () => props.value,
            () => setBroken(false),
            { defer: true },
        ),
    );

    let alive = true;
    onCleanup(() => {
        alive = false;
    });

    const pick = async () => {
        if (picking()) return;
        setPicking(true);
        try {
            const name = await pickImage();
            if (alive && name !== undefined) props.set(name);
        } catch (err: unknown) {
            if (alive) showError(t("images.pickFailed"), err);
        } finally {
            if (alive) setPicking(false);
        }
    };

    return (
        <Labelled label={props.label}>
            <Show
                when={props.value}
                fallback={
                    <PaperButton variant="outline" fullWidth busy={picking()} onClick={() => void pick()}>
                        <PaperIcon>image</PaperIcon>
                        {t("inspector.chooseImage")}
                    </PaperButton>
                }
            >
                <PaperFlex direction="row" align="center" gap="half">
                    <span
                        style={{
                            display: "grid",
                            "place-items": "center",
                            "flex-shrink": "0",
                            overflow: "hidden",
                            width: getVarCss("field-size-large"),
                            height: getVarCss("field-size-large"),
                            border: `${getVarCss("border-width")} solid ${getVarCss("border")}`,
                            "border-radius": getVarCss("border-radius-half"),
                            background: getVarCss("surface-element"),
                            color: getVarCss("text-subtle"),
                        }}
                    >
                        <Show when={url() && !broken()} fallback={<PaperIcon>{broken() ? "broken_image" : "image"}</PaperIcon>}>
                            <img
                                src={url()}
                                alt={props.label}
                                draggable={false}
                                onError={() => setBroken(true)}
                                style={{ width: "100%", height: "100%", "object-fit": "cover", display: "block" }}
                            />
                        </Show>
                    </span>
                    <PaperFlex direction="row" align="center" gap="onefourth" flex wrap minWidth={0}>
                        <PaperButton size="small" variant="outline" busy={picking()} onClick={() => void pick()}>
                            {t("inspector.replaceImage")}
                        </PaperButton>
                        <Show when={props.optional}>
                            <PaperButton size="small" variant="text" onClick={() => props.set("")}>
                                {t("inspector.removeImage")}
                            </PaperButton>
                        </Show>
                    </PaperFlex>
                </PaperFlex>
            </Show>
        </Labelled>
    );
}
