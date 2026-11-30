import { Show, splitProps, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { cx } from "../../utils/cx";
import { mergeStyle } from "../../utils/style";
import styles from "./index.module.css";

export interface PaperLayeredIconProps extends JSX.HTMLAttributes<HTMLSpanElement> {
    /** a layered icon picture (a panel's icon): its front tile is cut from its back tile, so the two can move apart */
    src?: string;
    /** any CSS length; default seven gaps (84px) */
    size?: string;
    /** without `src`: outlines the front tile in dots, for an empty place to fill */
    dotted?: boolean;
    /** without `src`: a Material icon name, drawn on the front tile */
    children?: JSX.Element;
}

/**
 * An icon in Paperboard's stacked style, at app-icon size. Inside a button or
 * link it moves as PaperEffect does: the front tile lifts off the back one on
 * hover, and presses down onto it.
 */
export function PaperLayeredIcon(props: PaperLayeredIconProps) {
    const [local, rest] = splitProps(props, ["src", "size", "dotted", "children", "class", "style"]);
    return (
        <span
            aria-hidden="true"
            data-paper-layered-icon=""
            {...rest}
            class={cx(styles.PaperLayeredIcon, local.dotted ? styles.dotted : "", local.class)}
            style={mergeStyle(local.size ? { "--paper-layered-icon-size": local.size } : {}, local.style)}
        >
            <Show
                when={local.src}
                fallback={
                    <>
                        <span class={cx(styles.back, styles.backTile)} />
                        <span class={cx(styles.front, styles.frontTile)}>
                            <Show when={local.dotted}>
                                <svg class={styles.dots} viewBox="0 0 800 800">
                                    <rect x="18" y="18" width="764" height="764" rx="132" />
                                </svg>
                            </Show>
                            <PaperIcon>{local.children}</PaperIcon>
                        </span>
                    </>
                }
            >
                {(src) => (
                    <>
                        {/* the back tile shows only its rim in the picture; the
                            second, nudged copy carries the rim on inward, under
                            the front tile, for when that lifts */}
                        <span class={styles.back}>
                            <img src={src()} alt="" draggable={false} />
                            <img class={styles.rim} src={src()} alt="" draggable={false} />
                        </span>
                        <span class={styles.front}>
                            <img src={src()} alt="" draggable={false} />
                        </span>
                    </>
                )}
            </Show>
        </span>
    );
}
