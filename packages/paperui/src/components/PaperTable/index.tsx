import styles from "./index.module.css";
import { splitProps, type ParentProps, type JSX } from "solid-js";
import { cx } from "../../utils/cx";

export interface PaperTableProps extends JSX.HTMLAttributes<HTMLTableElement> {
    /** No outer border and no background of its own: the table sits on what holds it, such as a card. Default false. */
    borderless?: boolean;
    /**
     * compact (default): small text in tight rows, for readouts inside a
     * card. comfortable: body-size text in taller rows, for a page that is
     * mostly the table (payments, files).
     */
    density?: "compact" | "comfortable";
}

export function PaperTable(props: ParentProps<PaperTableProps>) {
    const [local, rest] = splitProps(props, ["class", "classList", "children", "borderless", "density"]);

    return (
        <div class={cx(styles.PaperTableWrapper, local.borderless && styles.borderless)}>
            <table
                {...rest}
                class={cx(styles.PaperTable, local.density === "comfortable" && styles.comfortable, local.class)}
                classList={local.classList}
            >
                {local.children}
            </table>
        </div>
    );
}
