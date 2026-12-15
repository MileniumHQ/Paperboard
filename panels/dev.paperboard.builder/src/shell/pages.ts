// The pages, as the library's Pages list shows them, and what can be done to
// them: make, rename, delete and reorder, each through the service. The open
// page is the editor's; when it goes (deleted here or in another window), the
// one beside it opens.
import { createContext, createEffect, on, untrack, useContext } from "solid-js";
import { createRead, showError } from "@mileniumhq/paperui";
import { builder, type Editor } from "../editor";
import type { PageSummary } from "../lib/contract";
import { t } from "../lang";

export type Pages = ReturnType<typeof createPages>;

/** The pages and what the top bar and the Pages list do to them; the shell gives it. */
export interface PageActions {
    /** every page in order; undefined until the first answer */
    pages: () => readonly PageSummary[] | undefined;
    /** Makes a page at the end and opens it. */
    create: () => void;
    /** Asks for a new name. */
    rename: (id: string) => void;
    /** Renames at once; rejects with the service's refusal. */
    renameTo: (id: string, name: string) => Promise<unknown>;
    /** Asks, then deletes; resolves whether it was deleted. */
    remove: (id: string) => Promise<boolean>;
    reorder: (ids: string[]) => void;
}

export const PageActionsContext = createContext<PageActions>();

/** The shell's page actions; only inside the shell. */
export function usePageActions(): PageActions {
    const actions = useContext(PageActionsContext);
    if (!actions) throw new Error("The page actions are used outside the shell");
    return actions;
}

/** Call it in a component, which owns it. */
export function createPages(editor: Editor) {
    const read = createRead(() => builder.state.refresh(), {
        follow: (land) => builder.state.subscribe((state) => land(state)),
    });
    /** every page in order; undefined until the first answer */
    const pages = () => read.value()?.pages;

    // where the open page was, so the one that takes its place when it goes is its neighbor
    let openAt = 0;
    createEffect(
        // the ids, not the list: answers reconcile into the same array, so the list itself never changes
        on([() => pages()?.map((page) => page.id), editor.page], ([ids, open]) => {
            if (!ids) return;
            const at = open === undefined ? -1 : ids.indexOf(open);
            if (at >= 0) {
                openAt = at;
                return;
            }
            editor.open(ids[Math.min(openAt, ids.length - 1)]);
        }),
    );

    /** a name no page has yet: Page 1, Page 2, … */
    const freshName = () => {
        const taken = new Set((pages() ?? []).map((page) => page.name));
        let number = (pages()?.length ?? 0) + 1;
        while (taken.has(t("pages.numbered", { number }))) number++;
        return t("pages.numbered", { number });
    };

    return {
        pages,
        /** why the pages couldn't be read, until they are */
        error: read.error,
        reload: read.reload,
        /** Makes a page at the end and opens it. */
        create: async () => {
            try {
                const id = await builder.calls.createPage({ name: freshName() });
                // it may not have arrived yet: the pages read again first, so it doesn't count as gone
                await read.reload();
                editor.open(id);
            } catch (err) {
                showError(t("pages.createFailed"), err);
            }
        },
        /** Renames a page; rejects with the service's refusal, for the rename dialog to show. */
        rename: (id: string, name: string) => builder.calls.renamePage({ id, name }),
        /** Deletes a page, its document and its values. Resolves whether it went. */
        remove: async (id: string) => {
            try {
                await builder.calls.closePage({ id });
                return true;
            } catch (err) {
                showError(t("pages.deleteFailed"), err);
                return false;
            }
        },
        /** Puts the pages in this order: at once, and back if the service refuses. */
        reorder: (ids: string[]) => {
            const before = untrack(pages);
            if (!before) return;
            const byId = new Map(before.map((page) => [page.id, page]));
            read.set((state) => state && { ...state, pages: ids.map((id) => byId.get(id)).filter((page): page is PageSummary => page !== undefined) });
            builder.calls.reorderPages({ ids }).catch((err: unknown) => {
                showError(t("pages.reorderFailed"), err);
                void read.reload();
            });
        },
    };
}
