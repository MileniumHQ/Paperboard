import { createEffect, createSignal, Index, on, Show, type Component } from "solid-js";
import { PaperBadge, PaperButton, PaperFlex, PaperPopover, PaperText } from "@mileniumhq/paperui";
import type { PanelProblem } from "@mileniumhq/paperapi";
import { systemErrorWords } from "../../lib/systemErrorWords";
import styles from "./PanelProblems.module.css";
import { t } from "../../../../shared/lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const time = (at: number) => new Date(at).toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" });

/** One of a panel's problems, and the computer it has it on. */
export interface PlacedProblem extends PanelProblem {
    computerId: string;
    computerName: string;
}

/**
 * A panel's problems, on its tile: what failed with no button waiting to say
 * it. The badge counts them, whichever computers they are on, and opens the
 * list, where each one is read whole and can be dismissed; the panel clears
 * one itself once it is fixed.
 */
const PanelProblems: Component<{
    panelName: string;
    problems: PlacedProblem[];
    /** whether to say which computer each is on */
    several: boolean;
    onDismiss: (problem: PlacedProblem) => void;
}> = (props) => {
    let button: HTMLButtonElement | undefined;
    const [open, setOpen] = createSignal(false);
    const count = () => props.problems.length;
    const label = () => t("launcher.problems", { name: props.panelName, count: count() });
    // the last one dismissed (or cleared) leaves nothing to show
    createEffect(on(count, (n) => {
        if (n === 0) setOpen(false);
    }));
    return (
        <Show when={count() > 0}>
            <PaperButton
                ref={button}
                size="tiny"
                variant="text"
                class={styles.problems}
                title={label()}
                aria-label={label()}
                aria-expanded={open()}
                onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                onClick={(e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(!open());
                }}
            >
                <PaperBadge variant="danger">{count()}</PaperBadge>
            </PaperButton>
            <PaperPopover open={open()} anchor={button} onClose={() => setOpen(false)} title={props.panelName}>
                <Index each={props.problems}>
                    {(problem) => (
                        <PaperFlex direction="row" gap="half" align="flex-start" data-problem={problem().key}>
                            <PaperFlex direction="column" flex={1} minWidth={0}>
                                <PaperText preset="label" breakWord>{problem().title}</PaperText>
                                <PaperText preset="hint" breakWord>{[props.several ? problem().computerName : null, time(problem().at), systemErrorWords(problem().message)].filter(Boolean).join(" · ")}</PaperText>
                            </PaperFlex>
                            <PaperButton size="tiny" icon aria-label={t("launcher.dismissProblem", { title: problem().title })} onClick={() => props.onDismiss(problem())}>
                                close
                            </PaperButton>
                        </PaperFlex>
                    )}
                </Index>
            </PaperPopover>
        </Show>
    );
};

export default PanelProblems;
