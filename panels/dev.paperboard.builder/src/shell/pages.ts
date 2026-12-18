// The open site's pages, as the library's Pages list and the top bar show
// them, and what can be done to them: make, rename, delete and reorder. Each
// is a change of the site, saved as any other; the editor opens the page
// beside one that goes.
import { createContext, useContext } from "solid-js";
import { showError } from "@mileniumhq/paperui";
import type { Editor } from "../editor";
import type { SitePage } from "../lib/contract";
import { addPage, createPage, freshPageName, removePage, renamePage, reorderPages } from "../lib/document";
import { t } from "../lang";

/** The pages and what the top bar and the Pages list do to them; the shell gives it. */
export interface PageActions {
    /** every page in order; undefined until the site has loaded */
    pages: () => readonly SitePage[] | undefined;
    /** Makes a page at the end and opens it. */
    create: () => void;
    /** Asks for a new name. */
    rename: (id: string) => void;
    /** Renames at once. */
    renameTo: (id: string, name: string) => void;
    /** Asks, then deletes. The site's last page can't be deleted. */
    remove: (id: string) => Promise<void>;
    /** whether a page can be deleted: a site keeps at least one */
    canRemove: () => boolean;
    reorder: (ids: string[]) => void;
}

export const PageActionsContext = createContext<PageActions>();

/** The shell's page actions; only inside the shell. */
export function usePageActions(): PageActions {
    const actions = useContext(PageActionsContext);
    if (!actions) throw new Error("The page actions are used outside the shell");
    return actions;
}

/** Changes the site, and shows why it can't be changed so. */
function change(editor: Editor, failed: string, apply: Parameters<Editor["applySite"]>[0]) {
    try {
        editor.applySite(apply);
    } catch (err) {
        showError(failed, err);
    }
}

/** The page actions on `editor`'s site; `ask` opens the Rename dialog, `confirm` asks before a delete. */
export function createPageActions(editor: Editor, ask: { rename: (page: SitePage) => void; confirm: (name: string) => Promise<boolean> }): PageActions {
    const pages = () => editor.site()?.pages;
    const pageOf = (id: string) => pages()?.find((page) => page.id === id);
    return {
        pages,
        create: () => {
            const site = editor.site();
            if (!site) return;
            const page = createPage(freshPageName(site));
            change(editor, t("pages.createFailed"), (now) => addPage(now, page));
            editor.open(page.id);
        },
        rename: (id) => {
            const page = pageOf(id);
            if (page) ask.rename(page);
        },
        renameTo: (id, name) => change(editor, t("pages.renameFailed"), (site) => renamePage(site, id, name)),
        // a page deleted is gone with everything on it, so it is asked first
        remove: async (id) => {
            const page = pageOf(id);
            if (!page || !(await ask.confirm(page.name))) return;
            change(editor, t("pages.deleteFailed"), (site) => removePage(site, id));
        },
        canRemove: () => (pages()?.length ?? 0) > 1,
        reorder: (ids) => change(editor, t("pages.reorderFailed"), (site) => reorderPages(site, ids)),
    };
}
