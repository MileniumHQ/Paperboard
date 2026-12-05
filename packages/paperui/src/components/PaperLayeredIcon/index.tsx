import { createSignal, Show, splitProps, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { cx } from "../../utils/cx";
import { mergeStyle } from "../../utils/style";
import motion from "../../motion/layers.module.css";
import styles from "./index.module.css";

export interface PaperLayeredIconProps extends JSX.HTMLAttributes<HTMLSpanElement> {
    /** a layered icon picture (a panel's icon): its front tile is cut from its back tile, so the two can move apart */
    src?: string;
    /** any CSS length; default seven gaps (84px) */
    size?: string;
    /** without `src`: an outline in place of the front tile, for an empty place to fill */
    dotted?: boolean;
    /** a Material icon name, drawn on the front tile without `src`, or when its picture can't be loaded */
    children?: JSX.Element;
}

/**
 * An icon in Paperboard's stacked style, at app-icon size. Inside a button or
 * link it moves as PaperEffect does: the front tile lifts off the back one on
 * hover, and presses down onto it.
 */
export function PaperLayeredIcon(props: PaperLayeredIconProps) {
    const [local, rest] = splitProps(props, ["src", "size", "dotted", "children", "class", "style"]);
    // the picture that couldn't be loaded: its computer is off
    const [missing, setMissing] = createSignal<string>();
    return (
        <span
            aria-hidden="true"
            data-paper-layered-icon=""
            {...rest}
            class={cx(styles.PaperLayeredIcon, local.dotted ? styles.dotted : "", local.class)}
            style={mergeStyle(local.size ? { "--paper-layered-icon-size": local.size } : {}, local.style)}
        >
            <Show
                when={local.src !== missing() && local.src}
                fallback={
                    <>
                        <Show when={local.dotted} fallback={<span class={cx(styles.back, styles.backTile)} />}>
                            {/* the back tile, less what the front one covers at rest */}
                            <svg class={styles.outline} viewBox="0 0 875 875">
                                <path class={styles.rimFill} fill-rule="evenodd" d="M75 786V725C75 807.843 142.157 875 225 875H650C774.264 875 875 774.264 875 650V225C875 162 838 112 789 89Q800 118 800 150V650C800 732.843 732.843 800 650 800H150Q111 800 75 786Z" />
                            </svg>
                        </Show>
                        <span class={cx(styles.front, motion.front, styles.frontTile)}>
                            <Show when={local.dotted}>
                                <svg class={styles.outline} viewBox="0 0 875 875">
                                    <rect class={styles.dots} x="18" y="18" width="764" height="764" rx="132" />
                                </svg>
                            </Show>
                            <PaperIcon>{local.children}</PaperIcon>
                        </span>
                    </>
                }
            >
                {(src) => (
                    <>
                        {/* a thousand icons in a list: each waits until it nears the view, and decodes off the main thread */}
                        {/* the back tile shows only its rim in the picture; the
                            second, nudged copy carries the rim on inward, under
                            the front tile, for when that lifts */}
                        <span class={styles.back}>
                            <img src={src()} alt="" loading="lazy" decoding="async" draggable={false} />
                            <img class={styles.rim} src={src()} alt="" loading="lazy" decoding="async" draggable={false} />
                        </span>
                        <span class={cx(styles.front, motion.front)}>
                            <img src={src()} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setMissing(src())} />
                        </span>
                    </>
                )}
            </Show>
        </span>
    );
}
