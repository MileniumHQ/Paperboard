import { children, For, Show, type JSX } from "solid-js";
import { PaperButton } from "../PaperButton";
import { PaperIcon } from "../PaperIcon";
import { PaperText } from "../PaperText";
import { cx } from "../../utils/cx";
import styles from "./index.module.css";

export interface PaperPageBarProps {
    title: string;
    /** where the person is inside the page, after its title, outermost first; the last one is kept whole */
    crumbs?: string[];
    /** a Material icon name, or an element (an app's own icon) */
    icon?: JSX.Element;
    onBack: () => void;
    /** smaller text and buttons, for a window's title bar */
    dense?: boolean;
    /** smaller title at the bar's own height, as an app's top-level page has */
    slim?: boolean;
    /** controls at the bar's end */
    children?: JSX.Element;
    class?: string;
    style?: JSX.CSSProperties;
    onPointerDown?: (e: PointerEvent) => void;
    /** true: a swipe that starts on the bar is not the page's own swipe back */
    noSwipeBack?: boolean;
}

/** The bar over an opened page: Back, the page's icon, and "Title › Crumb › Crumb". */
export function PaperPageBar(props: PaperPageBarProps) {
    const icon = children(() => props.icon);
    const last = (index: number) => index === (props.crumbs?.length ?? 0) - 1;
    return (
        <header
            class={cx(styles.bar, props.dense ? styles.dense : "", props.class)}
            style={props.style}
            onPointerDown={(e) => props.onPointerDown?.(e)}
            data-paper-no-swipe-back={props.noSwipeBack ? "" : undefined}
        >
            <PaperButton icon variant="text" size={props.dense ? "tiny" : undefined} aria-label="Back" onClick={() => props.onBack()}>
                <PaperIcon>arrow_back</PaperIcon>
            </PaperButton>
            <Show when={icon()}>
                <span class={styles.icon} aria-hidden="true">
                    {typeof icon() === "string" ? <PaperIcon>{icon()}</PaperIcon> : icon()}
                </span>
            </Show>
            <span class={styles.trail}>
                <PaperText class={styles.title} size={props.dense || props.slim ? 2 : 3} weight={700}>
                    {props.title}
                </PaperText>
                <For each={props.crumbs}>
                    {(crumb, index) => (
                        <>
                            <PaperIcon class={styles.separator} aria-hidden="true">chevron_right</PaperIcon>
                            <PaperText
                                class={styles.crumb}
                                classList={{ [styles.current]: last(index()) }}
                                size={2}
                                weight={last(index()) ? 700 : 600}
                                color={last(index()) ? undefined : "text-subtle"}
                            >
                                {crumb}
                            </PaperText>
                        </>
                    )}
                </For>
            </span>
            {props.children}
        </header>
    );
}
