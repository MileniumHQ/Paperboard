import styles from "./index.module.css";
import { createEffect, createSignal, For, on, Show, splitProps, type JSX } from "solid-js";
import { PaperColorChip } from "../PaperColorChip";
import { PaperInput } from "../PaperInput";
import { hexToHsv, hsvToHex, isHexColor, type Hsv } from "../../utils/colorMath";
import { cx } from "../../utils/cx";
import { t } from "../../lang";

export interface PaperColorPickerProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "onInput" | "onChange"> {
    /** the color, as #rrggbb */
    value: string;
    /** every step while a thumb is dragged, as #rrggbb: show it, don't save it */
    onInput?: (value: string) => void;
    /** a color settled on: a drag let go, a key, a swatch or a typed hex, as #rrggbb */
    onChange?: (value: string) => void;
    /** quick picks under the picker, as #rrggbb */
    swatches?: readonly string[];
}

const percent = (n: number) => Math.round(n * 100);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Three or six hex digits, with or without the "#", as #rrggbb; anything else undefined. */
function readHex(text: string): string | undefined {
    const bare = text.trim().replace(/^#/, "").toLowerCase();
    const full = bare.length === 3 ? [...bare].map((c) => c + c).join("") : bare;
    const hex = `#${full}`;
    return isHexColor(hex) ? hex : undefined;
}

/**
 * Any color: a saturation and brightness square, a hue bar, the color as hex
 * to read or type, and quick picks. A drag reports each step through
 * `onInput` and the color it ends on through `onChange`, so a caller can show
 * a drag as it goes and save once. A drag the browser calls off (pointercancel)
 * goes back to where it began through `onInput`, and never reaches `onChange`.
 */
export function PaperColorPicker(props: PaperColorPickerProps) {
    const [local, rest] = splitProps(props, ["value", "onInput", "onChange", "swatches", "class"]);

    // hue and saturation are kept here, so a grey or black doesn't lose the hue it was picked in
    const [hsv, setHsv] = createSignal<Hsv>(hexToHsv(local.value));
    const hex = () => hsvToHex(hsv());
    createEffect(
        on(
            () => local.value,
            (value) => {
                if (value.toLowerCase() !== hex()) setHsv(hexToHsv(value));
            },
            { defer: true },
        ),
    );

    const [typed, setTyped] = createSignal<string | null>(null);
    const typedInvalid = () => {
        const text = typed();
        return text !== null && readHex(text) === undefined;
    };

    const move = (next: Hsv, settled: boolean) => {
        setHsv(next);
        const value = hsvToHex(next);
        local.onInput?.(value);
        if (settled) local.onChange?.(value);
    };

    /** a thumb dragged inside `el`: each step from where the pointer is, as fractions of its box */
    const drag = (at: (x: number, y: number) => Hsv) => (e: PointerEvent & { currentTarget: HTMLDivElement }) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.focus({ preventScroll: true });
        el.setPointerCapture?.(e.pointerId);
        const step = (event: PointerEvent, settled: boolean) => {
            const box = el.getBoundingClientRect();
            const x = box.width > 0 ? clamp01((event.clientX - box.left) / box.width) : 0;
            const y = box.height > 0 ? clamp01((event.clientY - box.top) / box.height) : 0;
            move(at(x, y), settled);
        };
        const start = hsv();
        step(e, false);
        const onMove = (event: PointerEvent) => step(event, false);
        const end = (event: PointerEvent) => {
            el.removeEventListener("pointermove", onMove);
            el.removeEventListener("pointerup", onUp);
            el.removeEventListener("pointercancel", onCancel);
            if (el.hasPointerCapture?.(event.pointerId)) el.releasePointerCapture(event.pointerId);
        };
        const onUp = (event: PointerEvent) => {
            end(event);
            step(event, true);
        };
        // the browser took the pointer away (a scroll, a lost touch): the drag is called off, back where it began
        const onCancel = (event: PointerEvent) => {
            end(event);
            move(start, false);
        };
        el.addEventListener("pointermove", onMove);
        el.addEventListener("pointerup", onUp);
        el.addEventListener("pointercancel", onCancel);
    };

    const areaKey = (e: KeyboardEvent) => {
        const by = e.shiftKey ? 0.1 : 0.01;
        const { h, s, v } = hsv();
        const next: Record<string, Hsv> = {
            ArrowLeft: { h, s: clamp01(s - by), v },
            ArrowRight: { h, s: clamp01(s + by), v },
            ArrowDown: { h, s, v: clamp01(v - by) },
            ArrowUp: { h, s, v: clamp01(v + by) },
        };
        const to = next[e.key];
        if (!to) return;
        e.preventDefault();
        move(to, true);
    };

    const hueKey = (e: KeyboardEvent) => {
        const by = e.shiftKey ? 15 : 1;
        const { h, s, v } = hsv();
        const next: Record<string, number> = {
            ArrowLeft: h - by,
            ArrowDown: h - by,
            ArrowRight: h + by,
            ArrowUp: h + by,
            Home: 0,
            End: 359,
        };
        const to = next[e.key];
        if (to === undefined) return;
        e.preventDefault();
        move({ h: Math.min(359, Math.max(0, to)), s, v }, true);
    };

    const commitTyped = () => {
        const text = typed();
        if (text === null) return;
        const value = readHex(text);
        if (value === undefined) return;
        setTyped(null);
        if (value !== hex()) move(hexToHsv(value), true);
    };

    const pick = (value: string) => {
        if (value.toLowerCase() !== hex()) move(hexToHsv(value), true);
    };

    return (
        <div {...rest} class={cx(styles.PaperColorPicker, local.class)}>
            <div
                class={styles.area}
                // the hue at full strength, under the white-to-clear and clear-to-black of the stylesheet
                style={{ "--color-picker-hue": `hsl(${hsv().h} 100% 50%)` }}
                role="slider"
                tabIndex={0}
                aria-label={t("colorPicker.area")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent(hsv().s)}
                aria-valuetext={t("colorPicker.areaValue", { saturation: percent(hsv().s), brightness: percent(hsv().v) })}
                onPointerDown={drag((x, y) => ({ h: hsv().h, s: x, v: 1 - y }))}
                onKeyDown={areaKey}
            >
                <span class={styles.thumb} style={{ left: `${hsv().s * 100}%`, top: `${(1 - hsv().v) * 100}%`, background: hex() }} />
            </div>
            <div
                class={styles.hue}
                role="slider"
                tabIndex={0}
                aria-label={t("colorPicker.hue")}
                aria-valuemin={0}
                aria-valuemax={359}
                aria-valuenow={Math.round(hsv().h)}
                onPointerDown={drag((x) => ({ h: Math.min(359, x * 360), s: hsv().s, v: hsv().v }))}
                onKeyDown={hueKey}
            >
                <span class={styles.thumb} style={{ left: `${(hsv().h / 360) * 100}%`, background: `hsl(${hsv().h} 100% 50%)` }} />
            </div>
            <div class={styles.row}>
                <span class={styles.preview} style={{ background: hex() }} aria-hidden="true" />
                <PaperInput
                    size="small"
                    fullWidth
                    label={t("colorPicker.hex")}
                    spellcheck={false}
                    autocomplete="off"
                    value={typed() ?? hex()}
                    error={typedInvalid() ? t("colorPicker.invalid") : undefined}
                    onInput={(e) => setTyped(e.currentTarget.value)}
                    onChange={commitTyped}
                    onBlur={() => {
                        // a color that can't be read stays as typed, said wrong, until it's fixed
                        if (!typedInvalid()) setTyped(null);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") commitTyped();
                    }}
                />
            </div>
            <Show when={local.swatches?.length}>
                <div class={styles.swatches}>
                    <For each={local.swatches}>
                        {(swatch) => <PaperColorChip color={swatch} selected={swatch.toLowerCase() === hex()} aria-label={swatch} onClick={() => pick(swatch)} />}
                    </For>
                </div>
            </Show>
        </div>
    );
}
