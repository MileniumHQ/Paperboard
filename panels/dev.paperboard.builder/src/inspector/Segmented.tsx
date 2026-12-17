// A few choices side by side, one picked: a PaperButtonGroup across the
// inspector, pressed on the one that holds.
import { For, Show, type JSX } from "solid-js";
import { PaperButton, PaperButtonGroup, PaperIcon } from "@mileniumhq/paperui";

export interface Segment {
    value: string;
    label: string;
    /** an icon name; with `iconOnly` the label is its tooltip */
    icon?: string;
    /** drawn before the label, or instead of it with `iconOnly` (a swatch) */
    picture?: JSX.Element;
}

export function Segmented(props: {
    label: string;
    segments: readonly Segment[];
    value: string | undefined;
    onChange: (value: string) => void;
    iconOnly?: boolean;
}) {
    return (
        <PaperButtonGroup size="small" fullWidth aria-label={props.label}>
            <For each={props.segments}>
                {(segment) => (
                    <PaperButton
                        icon={props.iconOnly}
                        title={props.iconOnly ? segment.label : undefined}
                        aria-label={props.iconOnly ? segment.label : undefined}
                        aria-pressed={props.value === segment.value}
                        onClick={() => props.onChange(segment.value)}
                    >
                        <Show when={segment.icon}>{(icon) => <PaperIcon>{icon()}</PaperIcon>}</Show>
                        {segment.picture}
                        <Show when={!props.iconOnly}>{segment.label}</Show>
                    </PaperButton>
                )}
            </For>
        </PaperButtonGroup>
    );
}
