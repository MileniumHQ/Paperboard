import styles from "./index.module.css";
import { splitProps, type JSX, type ParentProps } from "solid-js";
import type { PaperButtonSize } from "../PaperButton";
import { PaperButtonGroupContext } from "./context";
import { cx } from "../../utils/cx";

export interface PaperButtonGroupProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** every button's size in the group; medium by default */
    size?: PaperButtonSize;
    /** stretches across its container, the buttons sharing its width */
    fullWidth?: boolean;
}

/**
 * A few PaperButtons joined on one track, like a segmented control: the
 * views of one thing, the widths a page is shown at, an alignment. The
 * buttons take the group's size and look; one with aria-pressed="true" is
 * lifted off the track as the one that holds.
 */
export function PaperButtonGroup(props: ParentProps<PaperButtonGroupProps>) {
    const [local, rest] = splitProps(props, ["size", "fullWidth", "class", "classList", "children"]);
    const size = () => local.size ?? "medium";
    return (
        <PaperButtonGroupContext.Provider value={{ size }}>
            <div
                role="group"
                {...rest}
                class={cx(styles.PaperButtonGroup, styles[`size-${size()}`], local.fullWidth ? styles.fullWidth : "", local.class)}
                classList={local.classList}
            >
                {local.children}
            </div>
        </PaperButtonGroupContext.Provider>
    );
}
