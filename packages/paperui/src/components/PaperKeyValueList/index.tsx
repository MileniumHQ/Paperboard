import styles from "./index.module.css";
import { splitProps, type JSX, type ParentProps } from "solid-js";
import { cx } from "../../utils/cx";

export interface PaperKeyValueListProps extends JSX.HTMLAttributes<HTMLDListElement> {
    /**
     * auto (default): each name sits beside its value, and over it once the
     * list is narrower than 30rem. inline: always beside, for short values in
     * a narrow column (an issue's properties). stacked: always over.
     */
    layout?: "auto" | "inline" | "stacked";
}

/** Label/value rows: health, stats, and settings readouts. */
export function PaperKeyValueList(props: ParentProps<PaperKeyValueListProps>) {
    const [local, rest] = splitProps(props, ["layout", "class", "classList", "children"]);

    const className = () =>
        cx(
            styles.PaperKeyValueList,
            local.layout === "inline" ? styles.inline : "",
            local.layout === "stacked" ? styles.stacked : "",
            local.class,
        );

    return (
        <dl {...rest} class={className()} classList={local.classList}>
            {local.children}
        </dl>
    );
}

export interface PaperKeyValueProps extends JSX.HTMLAttributes<HTMLDivElement> {
    label: JSX.Element | string;
}

export function PaperKeyValue(props: ParentProps<PaperKeyValueProps>) {
    const [local, rest] = splitProps(props, [
        "label",
        "class",
        "classList",
        "children",
    ]);

    const className = () =>
        cx(styles.PaperKeyValue, local.class);

    return (
        <div {...rest} class={className()} classList={local.classList}>
            <dt class={styles.label}>{local.label}</dt>
            <dd class={styles.value}>{local.children}</dd>
        </div>
    );
}
