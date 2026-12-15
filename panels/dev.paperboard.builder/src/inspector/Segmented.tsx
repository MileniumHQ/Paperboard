// A few choices side by side, one picked: tiny toggle buttons, pressed for
// the one that holds. PaperUI has no segmented control yet; the inspector's
// short choices and the top bar's device picker share this one.
import { For, Show, type JSX } from "solid-js";
import { PaperButton, PaperFlex, PaperIcon } from "@mileniumhq/paperui";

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
    disabled?: boolean;
}) {
    return (
        <PaperFlex role="group" aria-label={props.label} direction="row" align="center" gap="onefourth" wrap>
            <For each={props.segments}>
                {(segment) => (
                    <PaperButton
                        size="tiny"
                        icon={props.iconOnly}
                        title={props.iconOnly ? segment.label : undefined}
                        aria-label={props.iconOnly ? segment.label : undefined}
                        aria-pressed={props.value === segment.value}
                        disabled={props.disabled}
                        onClick={() => props.onChange(segment.value)}
                    >
                        <Show when={segment.icon}>{(icon) => <PaperIcon>{icon()}</PaperIcon>}</Show>
                        {segment.picture}
                        <Show when={!props.iconOnly}>{segment.label}</Show>
                    </PaperButton>
                )}
            </For>
        </PaperFlex>
    );
}
