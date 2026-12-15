// The editor the whole panel shares: made once by EditorProvider, read
// anywhere below it with useEditor().
import { createContext, useContext, type JSX } from "solid-js";
import { builder } from "./client";
import { createEditor, type Editor } from "./store";

export type { Drag, Editor } from "./store";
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
    return <EditorContext.Provider value={editor}>{props.children}</EditorContext.Provider>;
}

/** The open page's editing state (see Editor); only inside EditorProvider. */
export function useEditor(): Editor {
    const editor = useContext(EditorContext);
    if (!editor) throw new Error("The editor is used outside EditorProvider");
    return editor;
}
