// The page tabs under the top bar, made like Terminal's: pick one, drag to
// reorder, close with its button (asked first: closing deletes the page),
// and a right-click or long press for Rename and Delete. The keyboard has
// the arrows between tabs, F2 to rename, Delete to delete, and Alt with an
// arrow to move the open page along.
import { createEffect, createSignal, For, on, onCleanup, onMount } from "solid-js";
import { PaperButton, PaperContextMenu, PaperContextMenuItem, PaperFlex, PaperIcon, PaperList, PaperListItem, useContextMenuState } from "@mileniumhq/paperui";
import type { PageSummary } from "../lib/contract";
import { t } from "../lang";
import styles from "./PageTabs.module.css";

export function PageTabs(props: {
    pages: readonly PageSummary[];
    /** the open page's id */
    value: string;
    onChoose: (id: string) => void;
    onNew: () => void;
    onRename: (id: string) => void;
    /** asks, then deletes; resolves whether it was deleted */
    onDelete: (id: string) => Promise<boolean>;
    onReorder: (ids: string[]) => void;
}) {
    let list: HTMLElement | undefined;
    const [fadeLeft, setFadeLeft] = createSignal(false);
    const [fadeRight, setFadeRight] = createSignal(false);
    const syncFade = () => {
        if (!list) return;
        setFadeLeft(list.scrollLeft > 1);
        setFadeRight(list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
    };
    const revealOpen = () => {
        if (props.value) list?.querySelector(`[data-value="${CSS.escape(props.value)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
        syncFade();
    };
    // a tab opened without a click (a new page, another window's) may be past the edge
    createEffect(on([() => props.value, () => props.pages.length], () => queueMicrotask(revealOpen)));
    onMount(() => {
        const el = list!;
        // a mouse wheel scrolls the strip sideways
        const onWheel = (e: WheelEvent) => {
            if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            e.preventDefault();
            el.scrollLeft += e.deltaY;
            syncFade();
        };
        const observer = new ResizeObserver(revealOpen);
        observer.observe(el);
        el.addEventListener("scroll", syncFade, { passive: true });
        el.addEventListener("wheel", onWheel, { passive: false });
        onCleanup(() => {
            observer.disconnect();
            el.removeEventListener("scroll", syncFade);
            el.removeEventListener("wheel", onWheel);
        });
    });

    const move = (id: string, step: -1 | 1) => {
        const ids = props.pages.map((page) => page.id);
        const from = ids.indexOf(id);
        const to = from + step;
        if (from < 0 || to < 0 || to >= ids.length) return;
        ids.splice(from, 1);
        ids.splice(to, 0, id);
        props.onReorder(ids);
    };
    // the keys act on the focused tab, which is the open one (a radio group moves both together)
    const onKeyDown = (e: KeyboardEvent) => {
        const id = props.value;
        if (!id || e.ctrlKey || e.metaKey) return;
        if (e.key === "F2") props.onRename(id);
        else if (e.key === "Delete") void props.onDelete(id);
        else if (e.altKey && e.key === "ArrowLeft") move(id, -1);
        else if (e.altKey && e.key === "ArrowRight") move(id, 1);
        else return;
        e.preventDefault();
    };

    const menu = useContextMenuState();
    const [menuPage, setMenuPage] = createSignal<string | null>(null);
    const openMenu = (e: MouseEvent, id: string) => {
        e.preventDefault();
        e.stopPropagation();
        setMenuPage(id);
        menu.openAtMouse(e);
    };
    const closeMenu = () => {
        menu.close();
        setMenuPage(null);
    };
    // each item acts on the tab the menu was opened on
    const fromMenu = (act: (id: string) => unknown) => () => {
        const id = menuPage();
        closeMenu();
        if (id) act(id);
    };

    return (
        // the add button stays put while the tabs scroll, on the strip's surface so the bar reads as one
        <PaperFlex role="toolbar" aria-label={t("regions.pages")} direction="row" align="center" minWidth={0} background="surface-inset">
            <PaperFlex flex minWidth={0}>
                <PaperList
                    ref={(el: HTMLElement) => (list = el)}
                    reorderable
                    class={styles.tabs}
                    classList={{
                        [styles.fadeLeft]: fadeLeft() && !fadeRight(),
                        [styles.fadeRight]: fadeRight() && !fadeLeft(),
                        [styles.fadeBoth]: fadeLeft() && fadeRight(),
                    }}
                    direction="horizontal"
                    compact
                    name="builder-pages"
                    aria-label={t("regions.pages")}
                    value={props.value}
                    onValueChange={(id) => props.onChoose(String(id))}
                    onReorder={(ids) => props.onReorder(ids.map(String))}
                    onKeyDown={onKeyDown}
                >
                    <For each={props.pages}>
                        {(page) => (
                            <PaperListItem
                                icon="web"
                                value={page.id}
                                title={page.name}
                                onBeforeClose={(e) => {
                                    // the tab leaves when the service's pages do, not when its button is pressed
                                    e.preventDefault();
                                    void props.onDelete(page.id);
                                }}
                                onContextMenu={(e: MouseEvent) => openMenu(e, page.id)}
                            >
                                {page.name}
                            </PaperListItem>
                        )}
                    </For>
                </PaperList>
            </PaperFlex>
            <PaperFlex direction="row" align="center" paddingX="half">
                <PaperButton size="tiny" icon onClick={() => props.onNew()} title={t("pages.new")}>
                    <PaperIcon>add</PaperIcon>
                </PaperButton>
            </PaperFlex>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={closeMenu}>
                <PaperContextMenuItem icon="edit" onClick={fromMenu(props.onRename)}>
                    {t("pages.rename")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="delete" danger onClick={fromMenu(props.onDelete)}>
                    {t("pages.delete")}
                </PaperContextMenuItem>
            </PaperContextMenu>
        </PaperFlex>
    );
}
