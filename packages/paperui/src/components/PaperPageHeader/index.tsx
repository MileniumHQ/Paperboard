import styles from "./index.module.css";
import {
    children,
    createEffect,
    createSignal,
    on,
    onCleanup,
    splitProps,
    Show,
    type JSX,
    type ParentProps,
} from "solid-js";
import { PaperIcon } from "../PaperIcon";
import type { PaperSymbol } from "../../symbols";
import { PaperText } from "../PaperText";
import { useSlidePageTitle } from "../../contexts/slidePage";
import { cx } from "../../utils/cx";

export interface PaperPageHeaderProps
    extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "title"> {
    /** shown before the title: a string is a PaperSymbol (an icon name, an emoji or a monogram) */
    icon?: JSX.Element | PaperSymbol;
    title: JSX.Element | string;
    subtitle?: JSX.Element | string;
    /** When the actions wrap under the title, center both rows. */
    centerWhenStacked?: boolean;
    /**
     * No card behind it: no surface, border or padding, so the title lines
     * up with the page's own content, like a heading. Default false.
     */
    flat?: boolean;
}

// One header for a page/tab body: a leading icon, title, subtitle, and
// trailing actions. A border and surface, no shadow, so it sits at the same
// depth as the content it introduces; flat drops the card altogether.
//
// In a phone layout's page whose bar already names it (PaperPanel's page,
// a PaperSlidePage) the header doesn't say the same title twice: it keeps
// only its subtitle and actions, and draws nothing when it has neither.
export function PaperPageHeader(props: ParentProps<PaperPageHeaderProps>) {
    const [local, rest] = splitProps(props, [
        "icon",
        "title",
        "subtitle",
        "centerWhenStacked",
        "flat",
        "class",
        "classList",
        "children",
    ]);

    const icon = children(() => local.icon);
    const subtitle = children(() => local.subtitle);
    const actions = children(() => local.children);

    // the bar above already shows this title: the header leaves it, and the
    // icon that goes with it, to the bar
    const barTitle = useSlidePageTitle();
    const titleShown = () => {
        const bar = barTitle();
        return !(bar !== undefined && typeof local.title === "string" && sameTitle(bar, local.title));
    };
    const headingShown = () => titleShown() || Boolean(subtitle());

    let rootRef: HTMLDivElement | undefined;
    let headingRef: HTMLDivElement | undefined;
    let actionsRef: HTMLDivElement | undefined;
    // the actions have their own row under the heading (or there is no heading)
    const [stacked, setStacked] = createSignal(false);

    // flex-wrap leaves no trace CSS can select, so the row is measured:
    // actions that start below the heading have wrapped under it. Stacked
    // actions only grow to fill their row, which never changes where the row
    // wraps, so the measurement can't flip back and forth.
    createEffect(on([headingShown, actions], ([heading, shownActions]) => {
        if (!shownActions || !rootRef || typeof ResizeObserver === "undefined") {
            setStacked(!heading);
            return;
        }
        const measure = () =>
            setStacked(
                !heading ||
                    Boolean(
                        headingRef &&
                            actionsRef &&
                            actionsRef.offsetTop >= headingRef.offsetTop + headingRef.offsetHeight,
                    ),
            );
        const observer = new ResizeObserver(measure);
        observer.observe(rootRef);
        measure();
        onCleanup(() => observer.disconnect());
    }));

    return (
        <Show when={headingShown() || actions()}>
            <div
                {...rest}
                ref={(el) => {
                    rootRef = el;
                    if (typeof rest.ref === "function") rest.ref(el);
                }}
                class={cx(
                    styles.PaperPageHeader,
                    local.flat ? styles.flat : "",
                    stacked() ? styles.stacked : "",
                    stacked() && local.centerWhenStacked ? styles.centered : "",
                    local.class,
                )}
                classList={local.classList}
            >
                <Show when={headingShown()}>
                    <div class={styles.heading} ref={headingRef}>
                        <Show when={titleShown() && icon()}>
                            <span class={styles.icon}>
                                {typeof icon() === "string" ? <PaperIcon symbol={icon() as string} /> : icon()}
                            </span>
                        </Show>
                        <div class={styles.text}>
                            <Show when={titleShown()}>
                                <PaperText preset="title" class={styles.title}>
                                    {local.title}
                                </PaperText>
                            </Show>
                            <Show when={subtitle()}>
                                <PaperText size={3} color="text-subtle">
                                    {subtitle()}
                                </PaperText>
                            </Show>
                        </div>
                    </div>
                </Show>

                <Show when={actions()}>
                    <div class={styles.actions} ref={actionsRef}>
                        {actions()}
                    </div>
                </Show>
            </div>
        </Show>
    );
}

/** the same title, as a person reads it: case and surrounding space aside */
function sameTitle(a: string, b: string): boolean {
    return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}
