import styles from "./index.module.css";
import { splitProps, type JSX } from "solid-js";
import { cx } from "../../utils/cx";

export interface PaperSeparatorProps extends JSX.HTMLAttributes<HTMLSpanElement> {
    direction?: "horizontal" | "vertical";
    orientation?: "horizontal" | "vertical";
    vertical?: boolean;
    /**
     * Spans the whole side of what holds it, with no space around it: a
     * line between a page's columns or bands. Otherwise a vertical one is
     * an icon tall, for a toolbar. Default false.
     */
    flush?: boolean;
}

export function PaperSeparator(props: PaperSeparatorProps) {
    const [local, rest] = splitProps(props, [
        "direction",
        "orientation",
        "vertical",
        "flush",
        "class",
        "classList",
    ]);

    const isVertical = () =>
        Boolean(local.vertical) ||
        local.direction === "vertical" ||
        local.orientation === "vertical";

    const className = () =>
        cx(
            styles.PaperSeparator,
            isVertical() ? styles.vertical : styles.horizontal,
            local.flush ? styles.flush : "",
            local.class,
        );

    return <span {...rest} class={className()} classList={local.classList} />;
}
