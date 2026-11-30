import { children, For, Show, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { PaperText } from "../PaperText";
import { cx } from "../../utils/cx";
import styles from "./index.module.css";

export interface PaperBreadcrumbsProps {
    /** where the trail starts: the page or dialog */
    title: JSX.Element;
    /** the places after it, outermost first; the last is where the person is */
    crumbs?: readonly string[];
    /** makes every place but the last a button back to it: -1 is the title, then the crumbs' own indexes */
    onSelect?: (index: number) => void;
    /** which of them; default every one but the last */
    canSelect?: (index: number) => boolean;
    /** "large" for a page's own bar; default "medium" */
    size?: "medium" | "large";
    /** for aria-labelledby: the id of the title's element */
    titleId?: string;
    class?: string;
}

/**
 * "Title › Crumb › Crumb" on one line. The last place keeps its whole name
 * and the ones before it shorten.
 */
export function PaperBreadcrumbs(props: PaperBreadcrumbsProps) {
    const last = (index: number) => index === (props.crumbs?.length ?? 0) - 1;
    const current = (index: number) => (props.onSelect && last(index) ? "page" : undefined);
    const title = children(() => props.title);
    // drawn anew for each form: one element can't be in both
    const place = (index: () => number, content: () => JSX.Element) => (
        <Show when={props.onSelect && !last(index()) && (props.canSelect?.(index()) ?? true)} fallback={content()}>
            <button type="button" class={styles.link} onClick={() => props.onSelect?.(index())}>
                {content()}
            </button>
        </Show>
    );
    return (
        <span class={cx(styles.trail, props.class)}>
            {place(
                () => -1,
                () => <span id={props.titleId} class={styles.titleBox}>
                    <PaperText class={styles.title} aria-current={current(-1)} size={props.size === "large" ? 3 : 2} weight={700}>
                        {title()}
                    </PaperText>
                </span>,
            )}
            <For each={props.crumbs}>
                {(crumb, index) => (
                    <>
                        <PaperIcon class={styles.separator} aria-hidden="true">chevron_right</PaperIcon>
                        {place(
                            index,
                            () => <PaperText
                                class={styles.crumb}
                                aria-current={current(index())}
                                classList={{ [styles.current]: last(index()) }}
                                size={2}
                                weight={last(index()) ? 700 : 600}
                                color={last(index()) ? undefined : "text-subtle"}
                            >
                                {crumb}
                            </PaperText>,
                        )}
                    </>
                )}
            </For>
        </span>
    );
}
