// The library's Pages: the site's pages in order, one row each. Pick one to
// open it, drag to reorder, close with its button (asked first: closing
// deletes the page; a site keeps its last one), and a right-click or long
// press for Rename and Delete. The keyboard has F2 to rename, Delete to
// delete, and Alt with an arrow to move the open page along.
import { createSignal, For } from "solid-js";
import { PaperButton, PaperContextMenu, PaperContextMenuItem, PaperIcon, PaperList, PaperListItem, useContextMenuState } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { usePageActions } from "../shell/pages";
import { t } from "../lang";

export function PagesList() {
    const editor = useEditor();
    const actions = usePageActions();

    const move = (id: string, step: -1 | 1) => {
        const ids = (actions.pages() ?? []).map((page) => page.id);
        const from = ids.indexOf(id);
        const to = from + step;
        if (from < 0 || to < 0 || to >= ids.length) return;
        ids.splice(from, 1);
        ids.splice(to, 0, id);
        actions.reorder(ids);
    };
    // the keys act on the open page, which is the focused row (picking moves both together)
    const onKeyDown = (e: KeyboardEvent) => {
        const id = editor.page();
        if (!id || e.ctrlKey || e.metaKey) return;
        if (e.key === "F2") actions.rename(id);
        else if (e.key === "Delete") {
            if (actions.canRemove()) void actions.remove(id);
        }
        else if (e.altKey && e.key === "ArrowUp") move(id, -1);
        else if (e.altKey && e.key === "ArrowDown") move(id, 1);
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
    // each item acts on the row the menu was opened on
    const fromMenu = (act: (id: string) => unknown) => () => {
        const id = menuPage();
        closeMenu();
        if (id) act(id);
    };

    return (
        <>
            <PaperList
                reorderable
                fullWidth
                borderless
                background="transparent"
                compact
                name="builder-pages"
                aria-label={t("regions.pages")}
                value={editor.page() ?? ""}
                onValueChange={(id) => editor.open(String(id))}
                onReorder={(ids) => actions.reorder(ids.map(String))}
                onKeyDown={onKeyDown}
            >
                <For each={actions.pages()}>
                    {(page) => (
                        <PaperListItem
                            icon="web"
                            value={page.id}
                            title={page.name}
                            onBeforeClose={
                                actions.canRemove()
                                    ? (e) => {
                                          // the row leaves when the site's pages do, once it is asked
                                          e.preventDefault();
                                          void actions.remove(page.id);
                                      }
                                    : undefined
                            }
                            onContextMenu={(e: MouseEvent) => openMenu(e, page.id)}
                        >
                            {page.name}
                        </PaperListItem>
                    )}
                </For>
            </PaperList>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={closeMenu}>
                <PaperContextMenuItem icon="edit" onClick={fromMenu(actions.rename)}>
                    {t("pages.rename")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="delete" danger disabled={!actions.canRemove()} onClick={fromMenu(actions.remove)}>
                    {t("pages.delete")}
                </PaperContextMenuItem>
            </PaperContextMenu>
        </>
    );
}

/** The flyout header's "New page" button. */
export function NewPageButton() {
    const actions = usePageActions();
    return (
        <PaperButton size="tiny" icon title={t("pages.new")} aria-label={t("pages.new")} onClick={actions.create}>
            <PaperIcon>add</PaperIcon>
        </PaperButton>
    );
}
