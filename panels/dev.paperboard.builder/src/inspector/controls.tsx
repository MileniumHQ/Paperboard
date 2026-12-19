// One setting of a node, drawn by its control kind (lib/components.ts). A
// change goes to `set`, which applies it to the page at once; a color being
// dragged goes to `show`, which shows it without saving until it's let go.
import { createEffect, createSignal, For, Index, Match, on, onCleanup, Show, Switch, type JSX } from "solid-js";
import {
    cx,
    PaperButton,
    PaperDropZone,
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
import { GRADIENT_DIRECTIONS, isFill, isNavLinks, isRichText, isValueRef, type HexColor, type NavLink, type PropValue, type ValueDefinition } from "../lib/contract";
import { isPicture, keepImage, pickImage, useImageUrl } from "../editor/images";
import { RichTextField } from "../fields/RichTextField";
import { ColorField } from "../fields/ColorField";
import { accentHex, backgroundSwatches, isDark as isDarkColor, lighten } from "../canvas/look";
import { useEditor, useSite } from "../editor";
import { Segmented } from "./Segmented";
import { t } from "../lang";
import styles from "./Inspector.module.css";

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


/** A setting's name over its control, for the controls with no label of their own. */
function Labelled(props: { label: string; children: JSX.Element }) {
    return (
        <PaperFlex direction="column" gap="onefourth" minWidth={0}>
            <PaperText preset="caption">{props.label}</PaperText>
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
    /**
     * Saves a value. Changes in a row undo as one, unless `field` says
     * otherwise: a part of the setting typed in on its own (one link's
     * address), or null for a change that is a step by itself (a link added).
     */
    set: (value: PropValue, field?: string | null) => void;
    /** shows a value without saving it (a color being dragged), until `set` or `drop` */
    show: (value: PropValue) => void;
    /** drops what `show` shows */
    drop: () => void;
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
                <RichTextField label={label()} value={isRichText(props.value) ? props.value : []} values={props.values} onChange={props.set} />
            </Match>
            <Match when={props.spec.control === "text"}>
                <PaperInput fullWidth label={label()} value={text()} onInput={(e) => props.set(e.currentTarget.value)} />
            </Match>
            <Match when={props.spec.control === "icon"}>
                <IconControl label={label()} value={text()} optional={props.initial === ""} set={props.set} />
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
                <Labelled label={label()}>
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
                <BackgroundControl label={label()} value={props.value} set={props.set} show={props.show} drop={props.drop} />
            </Match>
            <Match when={props.spec.control === "links"}>
                <LinksControl label={label()} value={isNavLinks(props.value) ? props.value : []} set={props.set} />
            </Match>
            <Match when={props.spec.control === "toggle"}>
                <PaperCheckbox label={label()} checked={(props.value ?? props.initial) === true} onChange={(checked) => props.set(checked)} />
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
                        value={isValueRef(props.value) ? props.value.value : undefined}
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

/** A navbar's links: each its words and its address, in order; one more added at the end. */
function LinksControl(props: { label: string; value: NavLink[]; set: (value: PropValue, field?: string | null) => void }) {
    // typing in one link's words or address undoes as one; adding or removing a link is a step of its own
    const change = (at: number, key: keyof NavLink, text: string) => props.set(props.value.map((each, index) => (index === at ? { ...each, [key]: text } : each)), `${at}:${key}`);
    return (
        <Labelled label={props.label}>
            <PaperFlex direction="column" gap="half">
                <Index each={props.value}>
                    {(link, at) => (
                        <PaperFlex direction="row" gap="onefourth" align="center">
                            <PaperFlex direction="column" gap="onefourth" flex={1} minWidth={0}>
                                <PaperInput fullWidth aria-label={t("inspector.links.label")} placeholder={t("inspector.links.label")} value={link().label} onInput={(e) => change(at, "label", e.currentTarget.value)} />
                                <PaperInput fullWidth aria-label={t("inspector.links.url")} placeholder={t("inspector.links.url")} value={link().url} onInput={(e) => change(at, "url", e.currentTarget.value)} />
                            </PaperFlex>
                            <PaperButton
                                size="small"
                                variant="text"
                                icon
                                title={t("inspector.links.remove")}
                                aria-label={t("inspector.links.remove")}
                                onClick={() => props.set(props.value.filter((_, index) => index !== at), null)}
                            >
                                <PaperIcon>delete</PaperIcon>
                            </PaperButton>
                        </PaperFlex>
                    )}
                </Index>
                <PaperButton size="small" variant="outline" onClick={() => props.set([...props.value, { label: t("defaults.link"), url: "" }], null)}>
                    <PaperIcon>add</PaperIcon>
                    {t("inspector.links.add")}
                </PaperButton>
            </PaperFlex>
        </Labelled>
    );
}

/** The Background setting's choice that is none of the surfaces: a fill of the owner's own. */
const CUSTOM = "custom";
type FillKind = "color" | "gradient" | "image";
const FILL_KINDS: readonly { value: FillKind; label: () => string; icon: string }[] = [
    { value: "color", label: () => t("inspector.fill.color"), icon: "format_color_fill" },
    { value: "gradient", label: () => t("inspector.fill.gradient"), icon: "gradient" },
    { value: "image", label: () => t("inspector.fill.image"), icon: "image" },
];
const DIRECTIONS: Record<(typeof GRADIENT_DIRECTIONS)[number], { label: () => string; icon: string }> = {
    down: { label: () => t("inspector.fill.directions.down"), icon: "south" },
    across: { label: () => t("inspector.fill.directions.across"), icon: "east" },
    diagonal: { label: () => t("inspector.fill.directions.diagonal"), icon: "south_east" },
};
/** How far apart a new gradient's two colors start, in OKLCH lightness. */
const GRADIENT_STEP = 0.14;

/**
 * A surface of the page's, or a fill of the owner's own: one color, a
 * gradient, or a picture. A picture is saved once one is chosen; until then
 * the setting keeps what it had.
 */
function BackgroundControl(props: { label: string; value: PropValue | undefined; set: (value: PropValue) => void; show: (value: PropValue) => void; drop: () => void }) {
    const editor = useEditor();
    const fill = () => (isFill(props.value) ? props.value : undefined);
    // Image picked while the fill is still a color or gradient: shown, saved with its picture
    const [picked, setPicked] = createSignal<FillKind>();
    createEffect(on(() => props.value, () => setPicked(undefined), { defer: true }));
    const kind = (): FillKind | undefined => {
        const on = fill();
        if (!on) return undefined;
        return picked() ?? ("color" in on ? "color" : "from" in on ? "gradient" : "image");
    };
    const accent = () => editor.style()?.accent ?? "blue";
    const swatches = () => [accentHex(accent()), ...backgroundSwatches(accent())];
    /** the fill's own color, for another kind to start from */
    const base = (): HexColor => {
        const on = fill();
        if (on && "color" in on) return on.color;
        if (on && "from" in on) return on.from;
        return accentHex(accent()) as HexColor;
    };
    const choose = (value: string) => {
        if (value !== CUSTOM) return props.set(value);
        if (!fill()) props.set({ color: base() });
    };
    const switchTo = (next: FillKind) => {
        if (next === kind()) return;
        if (next === "image") return setPicked("image");
        if (next === "color") return props.set({ color: base() });
        const from = base();
        const to = lighten(from, isDarkColor(from) ? GRADIENT_STEP : -GRADIENT_STEP) as HexColor;
        props.set({ from, to, direction: "diagonal" });
    };
    const color = () => {
        const on = fill();
        return on && "color" in on ? on : undefined;
    };
    const gradient = () => {
        const on = fill();
        return on && "from" in on ? on : undefined;
    };
    const image = () => {
        const on = fill();
        return on && "image" in on ? on.image : "";
    };
    return (
        <PaperFlex direction="column" gap="half" minWidth={0}>
            <Labelled label={props.label}>
                <Segmented
                    label={props.label}
                    iconOnly
                    segments={[
                        ...BACKGROUNDS.map((choice) => {
                            const color = BACKGROUND_COLORS[choice.value];
                            // no surface has nothing to draw, so it shows the "no fill" sign
                            return color ? { value: choice.value, label: choice.label(), picture: <PaperSwatch size="large" color={color} /> } : { value: choice.value, label: choice.label(), icon: "format_color_reset" };
                        }),
                        { value: CUSTOM, label: t("inspector.fill.custom"), icon: "palette" },
                    ]}
                    value={fill() ? CUSTOM : typeof props.value === "string" ? props.value : undefined}
                    onChange={choose}
                />
            </Labelled>
            <Show when={kind()}>
                {(current) => (
                    <>
                        <Segmented
                            label={t("inspector.fill.kind")}
                            segments={FILL_KINDS.map((each) => ({ value: each.value, label: each.label(), icon: each.icon }))}
                            value={current()}
                            onChange={(next) => switchTo(next as FillKind)}
                        />
                        <Switch>
                            <Match when={current() === "color" && color()}>
                                {(on) => (
                                    <ColorField
                                        label={t("inspector.fill.color")}
                                        value={on().color}
                                        start={() => on().color}
                                        swatches={swatches()}
                                        onInput={(color) => props.show({ color })}
                                        onChange={(color) => props.set({ color })}
                                        onClose={props.drop}
                                    />
                                )}
                            </Match>
                            <Match when={current() === "gradient" && gradient()}>
                                {(on) => (
                                    <>
                                        <Labelled label={t("inspector.fill.from")}>
                                            <ColorField
                                                label={t("inspector.fill.from")}
                                                value={on().from}
                                                start={() => on().from}
                                                swatches={swatches()}
                                                onInput={(from) => props.show({ ...on(), from })}
                                                onChange={(from) => props.set({ ...on(), from })}
                                                onClose={props.drop}
                                            />
                                        </Labelled>
                                        <Labelled label={t("inspector.fill.to")}>
                                            <ColorField
                                                label={t("inspector.fill.to")}
                                                value={on().to}
                                                start={() => on().to}
                                                swatches={swatches()}
                                                onInput={(to) => props.show({ ...on(), to })}
                                                onChange={(to) => props.set({ ...on(), to })}
                                                onClose={props.drop}
                                            />
                                        </Labelled>
                                        <Labelled label={t("inspector.fill.direction")}>
                                            <Segmented
                                                label={t("inspector.fill.direction")}
                                                iconOnly
                                                segments={GRADIENT_DIRECTIONS.map((direction) => ({ value: direction, label: DIRECTIONS[direction].label(), icon: DIRECTIONS[direction].icon }))}
                                                value={on().direction}
                                                onChange={(direction) => props.set({ ...on(), direction: direction as (typeof GRADIENT_DIRECTIONS)[number] })}
                                            />
                                        </Labelled>
                                    </>
                                )}
                            </Match>
                            <Match when={current() === "image"}>
                                <ImageControl
                                    label={t("inspector.fill.image")}
                                    value={image()}
                                    optional={false}
                                    set={(image) => props.set({ image })}
                                />
                            </Match>
                        </Switch>
                    </>
                )}
            </Show>
        </PaperFlex>
    );
}

const FIXED = "";

/** A fixed number, or one of the page's number values. */
function NumberControl(props: { name: string; label: string; value: PropValue | undefined; set: (value: PropValue) => void; values: readonly ValueDefinition[] }) {
    const numbers = () => props.values.filter((value) => value.type === "number");
    const source = () => (isValueRef(props.value) ? props.value.value : FIXED);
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

/** An icon, an emoji or a monogram, picked in PaperUI's symbol picker. One that starts empty can go back to none. */
function IconControl(props: { label: string; value: string; optional: boolean; set: (value: string) => void }) {
    return (
        <PaperInput
            type="symbol"
            fullWidth
            label={props.label}
            placeholder={t("inspector.noIcon")}
            value={props.value}
            onChange={(e) => props.set(e.currentTarget.value)}
            action={
                <Show when={props.optional && props.value}>
                    <PaperButton variant="text" icon title={t("inspector.removeIcon")} aria-label={t("inspector.removeIcon")} onClick={() => props.set("")}>
                        <PaperIcon>delete</PaperIcon>
                    </PaperButton>
                </Show>
            }
        />
    );
}

/**
 * A picture chosen from the owner's computer: the picture itself, in its own
 * shape, to press or drop another on, with a quiet Remove over it when the
 * setting can be empty; a dashed place to press or drop one while there is none.
 */
function ImageControl(props: { label: string; value: string; optional: boolean; set: (value: string) => void }) {
    const site = useSite();
    const url = useImageUrl(() => props.value || undefined);
    const [busy, setBusy] = createSignal(false);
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

    /** keeps a picture the way `get` brings it, and shows it */
    const take = async (get: () => Promise<string | undefined>, failed: string) => {
        if (busy()) return;
        setBusy(true);
        try {
            const name = await get();
            if (alive && name !== undefined) props.set(name);
        } catch (err: unknown) {
            if (alive) showError(failed, err);
        } finally {
            if (alive) setBusy(false);
        }
    };
    const drop = (dropped: File[]) => {
        const file = dropped.find(isPicture);
        if (!file) {
            showError(t("images.dropFailed"), new Error(t("images.notPicture")));
            return;
        }
        void take(() => keepImage(site, file), t("images.dropFailed"));
    };
    const pick = () => void take(() => pickImage(site), t("images.pickFailed"));

    return (
        <Labelled label={props.label}>
            <Show
                when={props.value}
                fallback={
                    <PaperDropZone label={t("inspector.chooseImage")} busy={busy()} onPick={pick} onDrop={drop}>
                        <PaperIcon class={styles.dropIcon}>add_photo_alternate</PaperIcon>
                        <PaperText preset="label" color="text-subtle">
                            {t("inspector.chooseImage")}
                        </PaperText>
                        <PaperText preset="hint">{t("inspector.dropImage")}</PaperText>
                    </PaperDropZone>
                }
            >
                <PaperDropZone
                    label={t("inspector.replaceImage")}
                    filled
                    busy={busy()}
                    onPick={pick}
                    onDrop={drop}
                    actions={
                        <Show when={props.optional}>
                            <PaperButton size="small" variant="text" icon title={t("inspector.removeImage")} aria-label={t("inspector.removeImage")} onClick={() => props.set("")}>
                                <PaperIcon>delete</PaperIcon>
                            </PaperButton>
                        </Show>
                    }
                >
                    <Show
                        when={url() && !broken()}
                        fallback={<PaperIcon class={cx(styles.dropIcon, styles.imageWaiting)}>{broken() ? "broken_image" : "image"}</PaperIcon>}
                    >
                        <img class={styles.image} src={url()} alt={props.label} draggable={false} onError={() => setBroken(true)} />
                    </Show>
                </PaperDropZone>
            </Show>
        </Labelled>
    );
}
