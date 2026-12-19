// The editor of the open site: made once per site by EditorProvider, read
// anywhere below it with useEditor().
import { createContext, createEffect, on, onCleanup, useContext, type JSX } from "solid-js";
import { KeyedQueue, setUnsavedChanges } from "@mileniumhq/paperapi";
import { SiteContext, type OpenSite } from "./client";
import { createEditor, type Editor } from "./store";

export type { Drag, Editor, PageChange, SiteChange } from "./store";
export { createPreview } from "./store";
export { builderEverywhere, builderOn, useSite, type OpenSite } from "./client";

const EditorContext = createContext<Editor>();

/**
 * Each site's line of loads and saves, by computer and id: an editor of a
 * site opened again reads it after the saves of the one just closed.
 */
const lines = new KeyedQueue();
const lineOf = (site: OpenSite) => <T,>(task: () => Promise<T>) => lines.run(`${site.computer}/${site.id}`, task);

/**
 * Makes the editor of `site` for everything inside it, on its computer's
 * service; `edited` is the save the sites list says it is at, and `away`
 * says its computer can't be reached.
 */
export function EditorProvider(props: { site: OpenSite; edited: number; away: boolean; children: JSX.Element }): JSX.Element {
    // the app keys this provider on the site: it is never handed another
    const editor = createEditor({
        loadSite: () => props.site.service.calls.loadSite({ site: props.site.id }),
        saveSite: (input) => props.site.service.calls.saveSite({ site: props.site.id, ...input }),
        edited: () => props.edited,
        away: () => props.away,
        queue: lineOf(props.site),
        get values() {
            return props.site.service.keyed.values;
        },
    });
    // a save still waiting keeps Paperboard from closing the page under it: it is let go once the saves land
    const confirmLeave = async () => {
        await editor.settled();
        return true;
    };
    createEffect(on(editor.unsaved, (unsaved) => setUnsavedChanges(unsaved ? confirmLeave : null)));
    onCleanup(() => setUnsavedChanges(null));
    return (
        <SiteContext.Provider value={props.site}>
            <EditorContext.Provider value={editor}>{props.children}</EditorContext.Provider>
        </SiteContext.Provider>
    );
}

/** The open site's editing state (see Editor); only inside EditorProvider. */
export function useEditor(): Editor {
    const editor = useContext(EditorContext);
    if (!editor) throw new Error("The editor is used outside EditorProvider");
    return editor;
}
