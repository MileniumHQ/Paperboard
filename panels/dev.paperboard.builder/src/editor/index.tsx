// The editor the whole panel shares: made once by EditorProvider, read
// anywhere below it with useEditor().
import { createContext, createEffect, on, onCleanup, useContext, type JSX } from "solid-js";
import { setUnsavedChanges } from "@mileniumhq/paperapi";
import { builder } from "./client";
import { createEditor, type Editor } from "./store";

export type { Drag, Editor } from "./store";
export { createPreview } from "./store";
export { builder } from "./client";

const EditorContext = createContext<Editor>();

/** Makes the editor for everything inside it, on Builder's service. */
export function EditorProvider(props: { children: JSX.Element }): JSX.Element {
    const editor = createEditor({
        loadPage: builder.calls.loadPage,
        savePage: builder.calls.savePage,
        onChanged: builder.onChanged,
        values: builder.keyed.values,
    });
    // a save still waiting keeps Paperboard from closing the page under it: it is let go once the saves land
    const confirmLeave = async () => {
        await editor.settled();
        return true;
    };
    createEffect(on(editor.unsaved, (unsaved) => setUnsavedChanges(unsaved ? confirmLeave : null)));
    onCleanup(() => setUnsavedChanges(null));
    return <EditorContext.Provider value={editor}>{props.children}</EditorContext.Provider>;
}

/** The open page's editing state (see Editor); only inside EditorProvider. */
export function useEditor(): Editor {
    const editor = useContext(EditorContext);
    if (!editor) throw new Error("The editor is used outside EditorProvider");
    return editor;
}
