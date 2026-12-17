import styles from "./index.module.css";
import { splitProps, Show, children, type ParentProps, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import type { PaperSymbol } from "../../symbols";
import { roleVars, isPaperRole } from "../../utils/colors";
import type { PaperBadgeVariant } from "../../types";
import { cx } from "../../utils/cx";

export interface PaperBadgeProps extends JSX.HTMLAttributes<HTMLSpanElement> {
    variant?: PaperBadgeVariant;
    /** a string is a PaperSymbol: an icon name, an emoji or a monogram */
    icon?: JSX.Element | PaperSymbol;
}

export function PaperBadge(props: ParentProps<PaperBadgeProps>) {
    const [local, rest] = splitProps(props, ["variant", "icon", "class", "classList", "children"]);

    const icon = children(() => local.icon);

    const variantClass = () =>
        isPaperRole(local.variant)
            ? styles.variantRole
            : styles.variantMonochrome;

    const roleStyle = () =>
        isPaperRole(local.variant) ? roleVars(local.variant) : {};

    return (
        <span
            {...rest}
            class={cx(styles.PaperBadge, variantClass(), local.class)}
            classList={local.classList}
            style={roleStyle()}
        >
            <Show when={icon()}>
                {typeof icon() === "string" ? <PaperIcon zeroHeight symbol={icon() as string} /> : icon()}
            </Show>
            {local.children}
        </span>
    );
}
