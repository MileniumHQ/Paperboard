import { children, createRenderEffect, splitProps, type JSX } from "solid-js";
import { cx } from "../../utils/cx";
import styles from "./index.module.css";

export interface PaperStaggerProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** how each child arrives: "rise" (default) springs up from below, "pop" springs up in size, "fade" only fades */
    motion?: "rise" | "pop" | "fade";
    /** between one child and the next, in ms; default 40 */
    step?: number;
    /** before the first child, in ms; default 0 */
    delay?: number;
}

/**
 * Lets its children in one after another. A div around them, laid out by its
 * own class or style; the children keep theirs. Plays when it first shows,
 * and again each time it comes back from display: none.
 */
export function PaperStagger(props: PaperStaggerProps) {
    const [local, rest] = splitProps(props, ["motion", "step", "delay", "class", "children", "style"]);
    const items = children(() => local.children);
    createRenderEffect(() => {
        items.toArray().filter((item): item is HTMLElement => item instanceof HTMLElement).forEach((el, index) => {
            el.style.setProperty("--paper-stagger-index", String(index));
        });
    });
    return (
        <div
            {...rest}
            class={cx(styles.PaperStagger, styles[local.motion ?? "rise"], local.class)}
            style={{
                ...(typeof local.style === "object" ? local.style : {}),
                "--paper-stagger-step": `${local.step ?? 40}ms`,
                "--paper-stagger-delay": `${local.delay ?? 0}ms`,
            }}
        >
            {items()}
        </div>
    );
}
