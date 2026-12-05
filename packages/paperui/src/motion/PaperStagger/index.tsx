import { children, createRenderEffect, splitProps, type JSX, type ValidComponent } from "solid-js";
import { Dynamic, isServer } from "solid-js/web";
import { cx } from "../../utils/cx";
import { mergeStyle } from "../../utils/style";
import styles from "./index.module.css";

// the longest wave, in steps: a long list is spread over it instead of held back for its whole length
const SPAN = 24;

export interface PaperStaggerProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** the element or component around the children, such as PaperMediaCardGroup; default a div. It must pass on class and style. */
    as?: ValidComponent;
    /** how each child arrives: "rise" (default) comes up from below, "pop" grows, "fade" only fades */
    motion?: "rise" | "pop" | "fade";
    /** between one child and the next, in ms; default 40, shorter past 25 children */
    step?: number;
    /** before the first child, in ms; default 0 */
    delay?: number;
}

/**
 * Lets its children in one after another. Past 25 children the steps shrink, so the
 * last arrives as soon as the 25th would. A box around them, laid out by its
 * own class or style; the children keep theirs. Plays when it first shows,
 * and again each time it comes back from display: none.
 */
export function PaperStagger(props: PaperStaggerProps) {
    const [local, rest] = splitProps(props, ["as", "motion", "step", "delay", "class", "children", "style"]);
    const items = children(() => local.children);
    // a prerendered page has no elements to number
    if (!isServer) createRenderEffect(() => {
        const els = items.toArray().filter((item): item is HTMLElement => item instanceof HTMLElement);
        const scale = Math.min(1, SPAN / Math.max(1, els.length - 1));
        els.forEach((el, index) => {
            el.style.setProperty("--paper-stagger-index", String(index * scale));
        });
    });
    return (
        <Dynamic
            component={local.as ?? "div"}
            {...rest}
            class={cx(styles.PaperStagger, styles[local.motion ?? "rise"], local.class)}
            style={mergeStyle(
                {
                    "--paper-stagger-step": `${local.step ?? 40}ms`,
                    "--paper-stagger-delay": `${local.delay ?? 0}ms`,
                },
                local.style,
            )}
        >
            {items()}
        </Dynamic>
    );
}
