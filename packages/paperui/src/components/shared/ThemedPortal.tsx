import { createRenderEffect, type ParentProps } from "solid-js";
import { Portal } from "solid-js/web";
import { usePaper } from "../PaperProvider";

/**
 * A Portal that keeps its provider's theme and tokens. What it mounts lives at the end
 * of <body>, outside the provider's root, so without this a menu or dialog
 * under a dark provider would take the document's theme instead. Outside a
 * provider it is a plain Portal.
 */
export function ThemedPortal(props: ParentProps) {
    const paper = usePaper();
    return (
        <Portal
            ref={(wrapper: HTMLDivElement) => {
                if (!paper) return;
                createRenderEffect(() => wrapper.setAttribute("data-paperui-theme", paper.resolvedTheme()));
                let set: string[] = [];
                createRenderEffect(() => {
                    const tokens = paper.tokenStyle();
                    for (const name of set) if (!(name in tokens)) wrapper.style.removeProperty(name);
                    for (const [name, value] of Object.entries(tokens)) wrapper.style.setProperty(name, value);
                    set = Object.keys(tokens);
                });
            }}
        >
            {props.children}
        </Portal>
    );
}
