import { createRenderEffect, type ParentProps } from "solid-js";
import { Portal } from "solid-js/web";
import { usePaper } from "../PaperProvider";
import { PaperPanelNavContext } from "../../contexts/panel";

/**
 * A Portal that keeps its provider's theme and tokens. What it mounts lives at the end
 * of <body>, outside the provider's root, so without this a menu or dialog
 * under a dark provider would take the document's theme instead. Outside a
 * provider it is a plain Portal. A list in it is a dialog's or a menu's,
 * never the panel's navigation.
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
            <PaperPanelNavContext.Provider value={false}>{props.children}</PaperPanelNavContext.Provider>
        </Portal>
    );
}
