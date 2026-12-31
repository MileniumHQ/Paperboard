import { children, createComputed, createSignal, For, Index, on, onMount, Show, type JSX } from "solid-js";
import { PaperContextMenu, PaperContextMenuItem, useContextMenuState } from "../PaperContextMenu";
import { PaperIcon } from "../PaperIcon";
import { PaperText } from "../PaperText";
import { cx } from "../../utils/cx";
import styles from "./index.module.css";
import { t } from "../../lang";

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
 * and the ones before it shorten; on a phone, those between it and the
 * title are behind one "…" when there are several. A place that's gone into
 * comes out of the one before it, and fades back there once it's left.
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
    const several = () => (props.crumbs?.length ?? 0) > 2;
    const menu = useContextMenuState();
    // what the trail starts with is there at once
    let started = false;
    onMount(() => (started = true));
    const [left, setLeft] = createSignal<readonly string[]>([]);
    createComputed(
        on(
            () => [...(props.crumbs ?? [])],
            (now, before = []) => {
                if (now.length !== before.length) setLeft(before.slice(now.length));
                return now;
            },
        ),
    );
    return (
        <span class={cx(styles.trail, several() ? styles.several : "", props.class)}>
            {place(
                () => -1,
                () => <span id={props.titleId} class={styles.titleBox}>
                    <PaperText class={styles.title} aria-current={current(-1)} size={props.size === "large" ? 3 : 2} weight={600}>
                        {title()}
                    </PaperText>
                </span>,
            )}
            <Show when={several()}>
                <span class={styles.more}>
                    <PaperIcon class={styles.separator} aria-hidden="true">chevron_right</PaperIcon>
                    <button type="button" class={styles.link} aria-label={t("breadcrumbs.between")} aria-haspopup="menu" aria-expanded={menu.isOpen()} onClick={(e) => menu.openBelow(e.currentTarget)}>
                        <PaperText class={styles.crumb} size={2} weight={600} color="text-subtle">…</PaperText>
                    </button>
                    <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                        <For each={props.crumbs!.slice(0, -1)}>
                            {(crumb, index) => (
                                <PaperContextMenuItem
                                    disabled={!props.onSelect || !(props.canSelect?.(index()) ?? true)}
                                    onClick={() => {
                                        menu.close();
                                        props.onSelect?.(index());
                                    }}
                                >
                                    {crumb}
                                </PaperContextMenuItem>
                            )}
                        </For>
                    </PaperContextMenu>
                </span>
            </Show>
            {/* by where each is: another one in the same place takes over, and only those at the end come and go */}
            <Index each={props.crumbs}>
                {(crumb, index) => (
                    <span class={cx(styles.place, last(index) ? styles.lastPlace : "", started ? styles.arrives : "")}>
                        <PaperIcon class={styles.separator} aria-hidden="true">chevron_right</PaperIcon>
                        {place(
                            () => index,
                            () => <PaperText
                                class={styles.crumb}
                                aria-current={current(index)}
                                classList={{ [styles.current]: last(index) }}
                                size={2}
                                weight={last(index) ? 700 : 600}
                                color={last(index) ? undefined : "text-subtle"}
                            >
                                {crumb()}
                            </PaperText>,
                        )}
                    </span>
                )}
            </Index>
            <For each={left()}>
                {(crumb, index) => (
                    <span class={cx(styles.place, styles.leaves)} aria-hidden="true" onAnimationEnd={() => setLeft([])}>
                        <PaperIcon class={styles.separator}>chevron_right</PaperIcon>
                        <PaperText class={styles.crumb} size={2} weight={index() === left().length - 1 ? 700 : 600} color={index() === left().length - 1 ? undefined : "text-subtle"}>
                            {crumb}
                        </PaperText>
                    </span>
                )}
            </For>
        </span>
    );
}
