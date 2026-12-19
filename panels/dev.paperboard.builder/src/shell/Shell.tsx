// The frame around the editor of one site: the top bar over what edits it
// (the children), with the site's pages and what can be done to them given
// to everything inside (the top bar's menus, the library's Pages list),
// and the undo keys. While the site loads it says so, and why when it can't.
import { Match, onCleanup, Switch, type JSX } from "solid-js";
import { PaperError, PaperFlex, PaperLoader } from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import type { PlacedSite } from "../sites/state";
import { createPageActions, PageActionsContext } from "./pages";
import { createDeleteConfirm } from "./DeleteConfirm";
import { useUndoKeys } from "./keys";
import { createRenamePage } from "./PageDialogs";
import { TopBar } from "./TopBar";
import { setPreviewing } from "./view";
import { t } from "../lang";

export function Shell(props: {
    site: PlacedSite;
    /** there are several computers: the bar says which one the site is on */
    several: boolean;
    /** its computer is away: nothing in it can be done, the keys included */
    away: boolean;
    /** Renames the site; rejects with the service's refusal. */
    onRename: (name: string) => Promise<unknown>;
    /** Goes back to every site. */
    onHome: () => void;
    children: JSX.Element;
}) {
    const editor = useEditor();
    useUndoKeys(editor, () => props.away);
    // the next site opens to be edited, not previewed
    onCleanup(() => setPreviewing(false));
    const deleteConfirm = createDeleteConfirm({
        ask: (name) => t("pages.deleteAsk", { name }),
        hint: () => t("pages.deleteHint"),
        action: () => t("pages.delete"),
    });
    // the dialog renames through the actions, made just below with it
    const rename = createRenamePage((id, name) => actions.renameTo(id, name));
    const actions = createPageActions(editor, { rename: (page) => rename.open(page), confirm: deleteConfirm.confirm });

    return (
        <PageActionsContext.Provider value={actions}>
            <PaperFlex direction="column" fullWidth fullHeight minHeight={0}>
                <TopBar site={props.site} several={props.several} onRename={props.onRename} onHome={props.onHome} />
                <Switch>
                    <Match when={editor.site()}>{props.children}</Match>
                    <Match when={editor.loadError()}>
                        {(error) => (
                            <PaperFlex flex minHeight={0}>
                                <PaperError fill title={t("canvas.loadFailed")} error={error()} action={{ label: t("common.tryAgain"), onClick: () => editor.reload() }} />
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
