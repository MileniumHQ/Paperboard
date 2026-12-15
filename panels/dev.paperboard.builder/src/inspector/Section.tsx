import { Show, type JSX } from "solid-js";
import { PaperFlex, PaperText } from "@mileniumhq/paperui";

/** A group of settings: space sets it apart, and a quiet name, when it has one, says what it is for. */
export function Section(props: { title?: string; /** beside the name, such as an add button */ action?: JSX.Element; children?: JSX.Element }) {
    return (
        <PaperFlex direction="column" gap="full" paddingX="full">
            <Show when={props.title}>
                <PaperFlex direction="row" align="center" justify="space-between" gap="half">
                    <PaperText preset="heading">{props.title}</PaperText>
                    {props.action}
                </PaperFlex>
            </Show>
            {props.children}
        </PaperFlex>
    );
}
