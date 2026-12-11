import { children, createRenderEffect, splitProps, type ComponentProps, type JSX, type ValidComponent } from "solid-js";
import { Dynamic, isServer } from "solid-js/web";
import { cx } from "../../utils/cx";
import { mergeStyle } from "../../utils/style";
import styles from "./index.module.css";

// the first children, the ones on screen, each take a full step
const FULL = 25;
// the rest share this many steps after them, so a long list is never held back for its whole length
const TAIL = 6;

export type PaperStaggerProps<T extends ValidComponent = "div"> = Omit<ComponentProps<T>, "as" | "motion" | "step" | "delay" | "class" | "style" | "children"> & {
    /** the element or component around the children, such as PaperMediaCardGroup, whose props it takes too; default a div. It must pass on class and style. */
    as?: T;
    /** how each child arrives: "rise" (default) comes up from below, "pop" grows, "fade" only fades */
    motion?: "rise" | "pop" | "fade";
    /** between one child and the next, in ms; default 40, shorter past the 25th child */
    step?: number;
    /** before the first child, in ms; default 0 */
    delay?: number;
    class?: string;
    style?: JSX.CSSProperties | string;
    children?: JSX.Element;
};

/**
 * Lets its children in one after another. Those past the 25th share six steps
 * more, so the last arrives soon after. A box around them, laid out by its
 * own class or style; the children keep theirs. Plays when it first shows,
 * and again each time it comes back from display: none.
 */
export function PaperStagger<T extends ValidComponent = "div">(props: PaperStaggerProps<T>) {
    const [local, rest] = splitProps(props, ["as", "motion", "step", "delay", "class", "children", "style"]);
    const items = children(() => local.children);
    // a prerendered page has no elements to number
    if (!isServer) createRenderEffect(() => {
        const els = items.toArray().filter((item): item is HTMLElement => item instanceof HTMLElement);
        const last = FULL - 1;
        const tail = Math.min(1, TAIL / Math.max(1, els.length - 1 - last));
        els.forEach((el, index) => {
            el.style.setProperty("--paper-stagger-index", String(index <= last ? index : last + (index - last) * tail));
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
