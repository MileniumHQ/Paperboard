// A color setting: its color and hex on a button that opens a picker. Used
// by Styling's page colors and by a component's own background.
import { createSignal, Show } from "solid-js";
import { PaperButton, PaperColorPicker, PaperFlex, PaperIcon, PaperPopover, PaperSwatch } from "@mileniumhq/paperui";
import type { HexColor } from "../lib/contract";

export function ColorField(props: {
    label: string;
    value: HexColor | undefined;
    /** what it says with no color of its own */
    empty?: string;
    /** the color the picker starts from with none of its own */
    start: () => string;
    swatches: readonly string[];
    /** a color being dragged */
    onInput: (color: HexColor) => void;
    /** a color let go of */
    onChange: (color: HexColor) => void;
    /** the picker closed: what `onInput` showed and `onChange` didn't keep is dropped */
    onClose?: () => void;
    /** a way back to none, shown while there is a color */
    clear?: { label: string; onClear: () => void };
}) {
    const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
    const [open, setOpen] = createSignal(false);
    const shown = () => props.value ?? props.start();
    return (
        <PaperFlex direction="row" gap="onefourth" align="center">
            <PaperButton ref={setAnchor} size="small" variant="outline" fullWidth aria-expanded={open()} onClick={() => setOpen(!open())}>
                <PaperSwatch size="large" color={shown()} />
                {props.value ?? props.empty}
            </PaperButton>
            <Show when={props.value && props.clear}>
                {(clear) => (
                    <PaperButton size="small" variant="text" icon title={clear().label} aria-label={clear().label} onClick={() => clear().onClear()}>
                        <PaperIcon>format_color_reset</PaperIcon>
                    </PaperButton>
                )}
            </Show>
            <ColorPopover
                open={open()}
                anchor={anchor()}
                title={props.label}
                value={shown()}
                swatches={props.swatches}
                onInput={props.onInput}
                onChange={props.onChange}
                onClose={() => {
                    props.onClose?.();
                    setOpen(false);
                }}
            />
        </PaperFlex>
    );
}

/** The picker on its own, for a button of the caller's that opens it. */
export function ColorPopover(props: {
    open: boolean;
    anchor: HTMLElement | undefined;
    title: string;
    value: string;
    swatches: readonly string[];
    onInput: (color: HexColor) => void;
    onChange: (color: HexColor) => void;
    onClose: () => void;
}) {
    return (
        <PaperPopover open={props.open} anchor={props.anchor} placement="below" title={props.title} onClose={props.onClose}>
            <PaperColorPicker
                value={props.value}
                swatches={props.swatches}
                onInput={(color) => props.onInput(color as HexColor)}
                onChange={(color) => props.onChange(color as HexColor)}
            />
        </PaperPopover>
    );
}
