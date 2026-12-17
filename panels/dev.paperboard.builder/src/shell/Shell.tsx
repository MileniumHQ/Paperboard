// The frame around the editor: the top bar over what edits the open page
// (the children), with the pages and what can be done to them given to
// everything inside (the top bar's menus, the library's Pages list). With no
// pages yet, it says so and offers to make one instead.
import { Match, Switch, type JSX } from "solid-js";
import { PaperButton, PaperEmptyState, PaperError, PaperFlex, PaperIcon, PaperLoader } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { createPages, PageActionsContext, type PageActions } from "./pages";
import { createDeleteConfirm } from "./DeleteConfirm";
import { createRenamePage } from "./PageDialogs";
import { TopBar } from "./TopBar";
import { t } from "../lang";

export function Shell(props: { children: JSX.Element }) {
    const editor = useEditor();
    const pages = createPages(editor);
    const rename = createRenamePage(pages.rename);
    const deleteConfirm = createDeleteConfirm({
        ask: (name) => t("pages.deleteAsk", { name }),
        hint: () => t("pages.deleteHint"),
        action: () => t("pages.delete"),
    });
    const pageOf = (id: string | undefined) => pages.pages()?.find((page) => page.id === id);

    const actions: PageActions = {
        pages: pages.pages,
        create: () => void pages.create(),
        rename: (id) => {
            const page = pageOf(id);
            if (page) rename.open(page);
        },
        renameTo: pages.rename,
        // a page deleted is gone with everything on it, so it is asked first
        remove: async (id) => {
            const page = pageOf(id);
            if (!page || !(await deleteConfirm.confirm(page.name))) return false;
            return pages.remove(id);
        },
        reorder: pages.reorder,
    };

    return (
        <PageActionsContext.Provider value={actions}>
            <PaperFlex direction="column" fullWidth fullHeight minHeight={0}>
                <Switch>
                    <Match when={(pages.pages()?.length ?? 0) > 0}>
                        <TopBar page={pageOf(editor.page())} />
                        {props.children}
                    </Match>
                    <Match when={pages.pages()}>
                        <PaperFlex flex minHeight={0} align="center" justify="center" padding="double">
                            <PaperEmptyState icon="web" title={t("pages.none")} description={t("pages.noneHint")}>
                                <PaperButton variant="primary" onClick={actions.create}>
                                    <PaperIcon>add</PaperIcon>
                                    {t("pages.new")}
                                </PaperButton>
                            </PaperEmptyState>
                        </PaperFlex>
                    </Match>
                    <Match when={pages.error()}>
                        {(error) => (
                            <PaperFlex flex minHeight={0}>
                                <PaperError fill title={t("pages.loadFailed")} error={error()} action={{ label: t("common.tryAgain"), onClick: () => void pages.reload() }} />
                            </PaperFlex>
                        )}
                    </Match>
                    <Match when={true}>
                        <PaperFlex flex minHeight={0}>
                            <PaperLoader loaderStatus="loading" centered delay={300} />
                        </PaperFlex>
                    </Match>
                </Switch>
                {rename.modal}
                {deleteConfirm.modal}
            </PaperFlex>
        </PageActionsContext.Provider>
    );
}
