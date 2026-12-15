// The frame around the editor: the top bar, then the page tabs over what
// edits the open page (the children). With no pages yet, it says so and
// offers to make one instead.
import { Match, Switch, type JSX } from "solid-js";
import { PaperButton, PaperEmptyState, PaperError, PaperFlex, PaperIcon, PaperLoader } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { createPages } from "./pages";
import { createDeleteConfirm, createRenamePage } from "./PageDialogs";
import { PageTabs } from "./PageTabs";
import { TopBar } from "./TopBar";
import { t } from "../lang";

export function Shell(props: { children: JSX.Element }) {
    const editor = useEditor();
    const pages = createPages(editor);
    const rename = createRenamePage(pages.rename);
    const deleteConfirm = createDeleteConfirm();
    const pageOf = (id: string | undefined) => pages.pages()?.find((page) => page.id === id);

    // closing a tab deletes its page, so it is asked first
    const remove = async (id: string) => {
        const page = pageOf(id);
        if (!page || !(await deleteConfirm.confirm(page))) return false;
        return pages.remove(id);
    };

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0}>
            <Switch>
                <Match when={(pages.pages()?.length ?? 0) > 0}>
                    <TopBar title={pageOf(editor.page())?.name} />
                    <PageTabs
                        pages={pages.pages()!}
                        value={editor.page() ?? ""}
                        onChoose={(id) => editor.open(id)}
                        onNew={() => void pages.create()}
                        onRename={(id) => {
                            const page = pageOf(id);
                            if (page) rename.open(page);
                        }}
                        onDelete={remove}
                        onReorder={pages.reorder}
                    />
                    {props.children}
                </Match>
                <Match when={pages.pages()}>
                    <PaperFlex flex minHeight={0} align="center" justify="center" padding="double">
                        <PaperEmptyState icon="web" title={t("pages.none")} description={t("pages.noneHint")}>
                            <PaperButton variant="primary" onClick={() => void pages.create()}>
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
    );
}
