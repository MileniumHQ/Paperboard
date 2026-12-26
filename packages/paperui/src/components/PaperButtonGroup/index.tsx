import styles from "./index.module.css";
import { createEffect, createSignal, on, onCleanup, onMount, Show, splitProps, type JSX, type ParentProps } from "solid-js";
import type { PaperButtonSize } from "../PaperButton";
import { PaperButtonGroupContext } from "./context";
import { cx } from "../../utils/cx";

export interface PaperButtonGroupProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** every button's size in the group; medium by default */
    size?: PaperButtonSize;
    /** stretches across its container, the buttons sharing its width */
    fullWidth?: boolean;
}

/** how long the knob takes to slide, as PaperToggle's does */
const KNOB_TRAVEL_MS = 380;

/**
 * A few PaperButtons joined on one track, a toggle with more than two
 * places: the views of one thing, the widths a page is shown at, an
 * alignment. The buttons take the group's size and look, and a knob slides
 * to the one with aria-pressed="true".
 */
export function PaperButtonGroup(props: ParentProps<PaperButtonGroupProps>) {
    const [local, rest] = splitProps(props, ["size", "fullWidth", "class", "classList", "children"]);
    const size = () => local.size ?? "medium";

    const [held, setHeld] = createSignal<HTMLElement>();
    const hold = (button: HTMLElement, pressed: boolean) => {
        setHeld((now) => (pressed ? button : now === button ? undefined : now));
    };

    const [place, setPlace] = createSignal<{ left: number; width: number }>();
    const [sliding, setSliding] = createSignal(false);
    let track!: HTMLDivElement;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
        const button = held();
        setPlace(button && { left: button.offsetLeft, width: button.offsetWidth });
    };
    // it only slides from one button to another: a track that grows takes the knob along
    createEffect(
        on(held, (button, before) => {
            if (button && before) {
                setSliding(true);
                clearTimeout(settleTimer);
                settleTimer = setTimeout(() => setSliding(false), KNOB_TRAVEL_MS);
            }
            measure();
        }),
    );
    onMount(() => {
        const observer = new ResizeObserver(measure);
        observer.observe(track);
        createEffect(
            on(held, (button) => {
                if (!button) return;
                observer.observe(button);
                onCleanup(() => observer.unobserve(button));
            }),
        );
        onCleanup(() => observer.disconnect());
    });
    onCleanup(() => clearTimeout(settleTimer));

    return (
        <PaperButtonGroupContext.Provider value={{ size, hold }}>
            <div
                role="group"
                {...rest}
                ref={track}
                class={cx(styles.PaperButtonGroup, styles[`size-${size()}`], local.fullWidth ? styles.fullWidth : "", local.class)}
                classList={local.classList}
            >
                <Show when={place()}>
                    {(own) => (
                        <span
                            aria-hidden="true"
                            class={styles.knob}
                            classList={{ [styles.sliding]: sliding() }}
                            style={{ left: `${own().left}px`, width: `${own().width}px` }}
                        />
                    )}
                </Show>
                {local.children}
            </div>
        </PaperButtonGroupContext.Provider>
    );
}
