import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { t } from "../../lang";
import { paperRoles } from "../../types";
import { getVarHex } from "../../utils/hex";
import { getVarCss } from "../../utils/theme";
import { PaperColorChip } from "../PaperColorChip";
import { PaperPopover } from "../PaperPopover";
import { usePaper } from "../PaperProvider";
import { PaperInput } from "./index";
import { parseHex, toHex, type Color } from "./color";
import styles from "./color.module.css";

const roles = paperRoles.filter((role) => role !== "brand"); // alias of primary
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const percent = (value: number) => Math.round(value * 100);
const spectrumColor = (hue: number, saturation = 1, brightness = 1) => toHex({ hue, saturation, brightness, opacity: 1 }, false);
const rainbow = `linear-gradient(to right, ${[0, 60, 120, 180, 240, 300, 360].map((hue) => spectrumColor(hue)).join(", ")})`;
const checks = `repeating-conic-gradient(${getVarCss("border-strong")} 0 25%, ${getVarCss("surface-raised")} 0 50%) 0 0 / ${getVarCss("uigap")} ${getVarCss("uigap")}`;

interface TrackProps {
    label: string;
    background: string;
    fill: string;
    x: number;
    y?: number;
    max: number;
    text?: string;
    move: (x: number, y: number) => void;
    commit: () => void;
    cancel: () => void;
}

function Track(props: TrackProps) {
    let pointer: number | undefined;
    const move: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
        if (event.pointerId !== pointer) return;
        const rect = event.currentTarget.getBoundingClientRect();
        props.move(clamp((event.clientX - rect.left) / rect.width), clamp((rect.bottom - event.clientY) / rect.height));
    };
    const keyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
        let x = props.x, y = props.y ?? 0;
        const step = (event.shiftKey ? 10 : 1) / props.max;
        switch (event.key) {
            case "ArrowLeft": x -= step; break;
            case "ArrowRight": x += step; break;
            case "ArrowUp": if (props.y === undefined) x += step; else y += step; break;
            case "ArrowDown": if (props.y === undefined) x -= step; else y -= step; break;
            case "Home": x = 0; break;
            case "End": x = 1; break;
            default: return;
        }
        event.preventDefault();
        props.move(clamp(x), clamp(y));
        props.commit();
    };
    return (
        <div
            class={styles.track}
            classList={{ [styles.spectrum]: props.y !== undefined }}
            style={{ background: props.background }}
            role="slider"
            tabindex={0}
            aria-label={props.label}
            aria-valuemin={0}
            aria-valuemax={props.max}
            aria-valuenow={Math.round(props.x * props.max)}
            aria-valuetext={props.text}
            onKeyDown={keyDown}
            onPointerDown={(event) => {
                if (event.button !== 0 || !event.isPrimary) return;
                event.currentTarget.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
                pointer = event.pointerId;
                move(event);
            }}
            onPointerMove={move}
            onPointerUp={(event) => {
                if (event.pointerId !== pointer) return;
                move(event);
                pointer = undefined;
                props.commit();
            }}
            onLostPointerCapture={(event) => {
                if (pointer !== event.pointerId) return;
                pointer = undefined;
                props.cancel();
            }}
        >
            <span class={styles.handle} style={{
                left: `${props.x * 100}%`,
                bottom: `${(props.y ?? 0.5) * 100}%`,
                background: props.fill,
            }} />
        </div>
    );
}

interface PickerProps {
    anchor: HTMLInputElement;
    value: string;
    displayed: string;
    alpha: boolean;
    presets?: readonly string[];
    preview: (hex?: string) => void;
    close: () => void;
}

export function ColorPicker(props: PickerProps) {
    const paper = usePaper();
    const token = (name: string) => getVarHex(name, undefined, props.anchor);
    const presets = createMemo(() => {
        paper?.resolvedTheme();
        paper?.tokenStyle();
        // each role, then its deep shade under it
        return props.presets ?? [...roles.map(token), ...roles.map((role) => token(`${role}-deep`))];
    });
    const initial = () => parseHex(props.value, props.alpha) ?? parseHex(token("primary"), false)!;
    const [color, setColor] = createSignal(initial());
    const hex = () => toHex(color(), props.alpha);
    const opaque = () => toHex(color(), false);
    const [draft, setDraft] = createSignal(hex());
    let panel!: HTMLDivElement;
    onMount(() => {
        // The popover stays hidden until its first placement frame.
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => panel.querySelector<HTMLElement>('[role="slider"]')?.focus({ preventScroll: true }));
        });
        onCleanup(() => cancelAnimationFrame(frame));
    });
    const reset = () => {
        setColor(initial());
        setDraft(hex());
        props.preview();
    };
    createEffect(on([() => props.displayed, () => props.alpha], () => {
        // A parent echo must retain exact slider coordinates, even on gray.
        if (props.displayed.toLowerCase() !== hex()) reset();
    }, { defer: true }));
    const move = (patch: Partial<Color>) => {
        setColor((current) => ({ ...current, ...patch }));
        setDraft(hex());
        props.preview(hex());
    };
    const commit = () => {
        const field = props.anchor;
        const value = hex();
        if (value === props.value.toLowerCase()) {
            props.preview();
            return;
        }
        field.value = value;
        field.dispatchEvent(new InputEvent("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const choose = (value: string) => {
        const next = parseHex(value, props.alpha);
        if (!next) return;
        move(next);
        commit();
    };
    const track = { commit, cancel: reset };
    return (
        <PaperPopover open anchor={props.anchor} onClose={props.close} aria-label={t("colorInput.label")}
            style={{ "max-width": getVarCss("size-split-side") }}>
            <div ref={panel} class={styles.panel} style={{
                "--gap": getVarCss("uigap"),
                "--ring": getVarCss("thick-border-width"),
                "--edge": getVarCss("border-strong"),
                "--radius": getVarCss("control-radius"),
                "--focus": getVarCss("focus-ring"),
                "--handle": getVarCss("swatch-size-large"),
                "--shadow": getVarCss("heavy-element-shadow"),
                "--outline": getVarCss("on-color"),
            }}>
                <Track {...track} label={t("colorInput.spectrum")} max={100}
                    x={color().saturation} y={color().brightness} fill={opaque()}
                    text={t("colorInput.levels", { s: percent(color().saturation), b: percent(color().brightness) })}
                    background={`linear-gradient(transparent, ${spectrumColor(0, 0, 0)}), linear-gradient(to right, ${spectrumColor(0, 0)}, ${spectrumColor(color().hue)})`}
                    move={(saturation, brightness) => move({ saturation, brightness })} />
                <Track {...track} label={t("colorInput.hue")} max={360}
                    background={rainbow} x={color().hue / 360} fill={spectrumColor(color().hue)}
                    move={(x) => move({ hue: x * 360 })} />
                <Show when={props.alpha}>
                    <Track {...track} label={t("colorInput.opacity")} max={100}
                        background={`linear-gradient(to right, transparent, ${opaque()}), ${checks}`}
                        x={color().opacity} fill={hex()} text={`${percent(color().opacity)}%`}
                        move={(opacity) => move({ opacity })} />
                </Show>
                <PaperInput fullWidth size="small" label={t("colorInput.hex")} value={draft()}
                    autocomplete="off" spellcheck={false}
                    invalid={!parseHex(draft(), props.alpha)}
                    onInput={(event) => {
                        event.stopPropagation();
                        setDraft(event.currentTarget.value);
                    }}
                    onChange={(event) => {
                        event.stopPropagation();
                        if (draft() !== hex()) choose(draft());
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            event.stopPropagation();
                            // Returning focus blurs this field and can fire change.
                            setDraft(hex());
                            props.close();
                        } else if (event.key === "Enter") {
                            event.preventDefault();
                            choose(draft());
                        }
                    }} />
                <Show when={presets().length}>
                    <div class={styles.presets}>
                        <For each={presets()}>{(preset) => {
                            const value = () => {
                                const parsed = parseHex(preset, props.alpha);
                                if (!parsed) throw new TypeError(`PaperInput: invalid color preset "${preset}"`);
                                return toHex(parsed, props.alpha);
                            };
                            return <PaperColorChip color={value()} aria-label={value()} selected={value() === hex()}
                                onClick={() => choose(value())} />;
                        }}</For>
                    </div>
                </Show>
            </div>
        </PaperPopover>
    );
}
