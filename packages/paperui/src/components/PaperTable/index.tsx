import styles from "./index.module.css";
import { splitProps, type ParentProps, type JSX } from "solid-js";
import { cx } from "../../utils/cx";

export interface PaperTableProps extends JSX.HTMLAttributes<HTMLTableElement> {
    /** No outer border and no background of its own: the table sits on what holds it, such as a card. Default false. */
    borderless?: boolean;
}

export function PaperTable(props: ParentProps<PaperTableProps>) {
    const [local, rest] = splitProps(props, ["class", "classList", "children", "borderless"]);

    return (
        <div class={cx(styles.PaperTableWrapper, local.borderless && styles.borderless)}>
            <table
                {...rest}
                class={cx(styles.PaperTable, local.class)}
                classList={local.classList}
            >
                {local.children}
            </table>
        </div>
    );
}
