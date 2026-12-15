import styles from "./index.module.css";
import { children, splitProps, Show, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import type { PaperSymbol } from "../../symbols";
import { PaperText } from "../PaperText";
import { PaperProgress } from "../PaperProgress";
import { roleVars, isPaperRole } from "../../utils/colors";
import type { PaperRole } from "../../types";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";

export interface PaperStatTileMeter {
    value: number;
    max: number;
    /** defaults to the tile tone */
    variant?: PaperRole;
}

export interface PaperStatTileProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** a string is a PaperSymbol: an icon name, an emoji or a monogram */
    icon?: JSX.Element | PaperSymbol;
    label: JSX.Element | string;
    value: JSX.Element | string;
    /** tints the icon chip (health, food, danger) */
    tone?: PaperRole;
    /** optional meter under the value */
    meter?: PaperStatTileMeter;
    /** drops the outline, keeping the tile's size, for a tile that sits on its own surface */
    borderless?: boolean;
}

/**
 * A single metric readout: icon chip, value, label, optional meter. The
 * building block for player/plugin/world stat panels, so a panel never
 * hand-rolls a tile with its own CSS.
 */
export function PaperStatTile(props: PaperStatTileProps) {
    const [local, rest] = splitProps(props, [
        "icon",
        "label",
        "value",
        "tone",
        "meter",
        "borderless",
        "class",
        "classList",
        "style",
    ]);

    const icon = children(() => local.icon);

    const roleStyle = () =>
        isPaperRole(local.tone) ? roleVars(local.tone) : {};

    const className = () =>
        cx(styles.PaperStatTile, local.borderless && styles.borderless, local.class);

    const iconClass = () =>
        cx(styles.icon, isPaperRole(local.tone) ? styles.tone : "");

    return (
        <div
            {...rest}
            class={className()}
            classList={local.classList}
            style={mergeStyle(roleStyle(), local.style)}
        >
            <Show when={icon()}>
                <span class={iconClass()}>
                    {typeof icon() === "string" ? <PaperIcon zeroHeight symbol={icon() as string} /> : icon()}
                </span>
            </Show>
            <div class={styles.text}>
                <PaperText class={styles.value} size={5} weight={700}>
                    {local.value}
                </PaperText>
                <PaperText size={1} weight={500} color="text-subtle">
                    {local.label}
                </PaperText>
                <Show when={local.meter}>
                    <PaperProgress
                        class={styles.meter}
                        value={local.meter!.value}
                        max={local.meter!.max}
                        variant={local.meter!.variant ?? local.tone}
                    />
                </Show>
            </div>
        </div>
    );
}
