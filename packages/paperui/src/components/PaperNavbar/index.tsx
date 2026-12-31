import { children, createEffect, createSignal, on, onCleanup, Show, type JSX } from "solid-js";
import { PaperButton } from "../PaperButton";
import { PaperIcon } from "../PaperIcon";
import { PAPER_PANEL_COMPACT_WIDTH } from "../../templates/PaperPanel";
import { createElementNarrow } from "../../utils/elementNarrow";
import { cx } from "../../utils/cx";
import { createNavigationBack } from "../../utils/navigationBack";
import { t } from "../../lang";
import styles from "./index.module.css";

export interface PaperNavbarProps {
    /** the site's logo and name, usually a link home */
    brand?: JSX.Element;
    /** where the site goes: links or text buttons, in a row; behind a menu button on a narrow bar */
    links?: JSX.Element;
    /** buttons at the bar's end (Sign in, a theme switch), shown at every width */
    actions?: JSX.Element;
    /** what the menu shows on a narrow bar, if not `links` stacked */
    menu?: JSX.Element;
    /** the bar's own width, in pixels, below which `links` go behind the menu button; default PAPER_PANEL_COMPACT_WIDTH */
    collapseBelow?: number;
    /** names the links for a screen reader, as a page's main navigation */
    label?: string;
    class?: string;
    style?: JSX.CSSProperties;
}

/**
 * A site's top bar: its brand, its links and its actions. On a narrow bar
 * the links go behind a menu button, and open below the bar; Escape, a
 * press outside, or following a link closes them again.
 */
export function PaperNavbar(props: PaperNavbarProps) {
    let ref: HTMLElement | undefined;
    const narrow = createElementNarrow(
        () => ref,
        () => true,
        props.collapseBelow ?? PAPER_PANEL_COMPACT_WIDTH,
    );
    const brand = children(() => props.brand);
    const links = children(() => props.links);
    const menu = children(() => props.menu);
    // a slot given nothing to draw (an empty list) is no slot
    const given = (slot: ReturnType<typeof links>) => (Array.isArray(slot) ? slot.length > 0 : !!slot);
    const shown = () => (given(menu()) ? menu() : links());
    const [open, setOpen] = createSignal(false);

    createEffect(on(narrow, (isNarrow) => !isNarrow && setOpen(false), { defer: true }));
    createNavigationBack(open, () => setOpen(false), { popup: true });
    createEffect(
        on(open, (isOpen) => {
            if (!isOpen) return;
            const onKeyDown = (event: KeyboardEvent) => {
                if (event.key !== "Escape" || event.defaultPrevented) return;
                // the Escape closed the menu: whatever is behind the bar (a dialog, a preview) stays
                event.preventDefault();
                setOpen(false);
            };
            const onPointerDown = (event: PointerEvent) => {
                if (!ref?.contains(event.target as Node)) setOpen(false);
            };
            document.addEventListener("keydown", onKeyDown);
            document.addEventListener("pointerdown", onPointerDown);
            onCleanup(() => {
                document.removeEventListener("keydown", onKeyDown);
                document.removeEventListener("pointerdown", onPointerDown);
            });
        }),
    );

    return (
        <header ref={ref} class={cx(styles.navbar, narrow() ? styles.narrow : "", props.class)} style={props.style}>
            <div class={styles.bar}>
                <Show when={given(brand())}>
                    <div class={styles.brand}>{brand()}</div>
                </Show>
                <Show when={!narrow() && given(links())}>
                    <nav class={styles.links} aria-label={props.label}>
                        {links()}
                    </nav>
                </Show>
                <div class={styles.actions}>
                    {props.actions}
                    <Show when={narrow() && given(shown())}>
                        <PaperButton
                            icon
                            variant="text"
                            aria-label={open() ? t("navbar.close") : t("navbar.open")}
                            aria-expanded={open()}
                            onClick={() => setOpen(!open())}
                        >
                            <PaperIcon>{open() ? "close" : "menu"}</PaperIcon>
                        </PaperButton>
                    </Show>
                </div>
            </div>
            <Show when={narrow() && open()}>
                <nav
                    class={styles.menu}
                    aria-label={props.label}
                    onClick={(event) => (event.target as Element).closest("a") && setOpen(false)}
                >
                    {shown()}
                </nav>
            </Show>
        </header>
    );
}
