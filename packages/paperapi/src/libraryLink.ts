import { currentFrameSession } from "./frameSession";
import { isPanelId } from "./panelIdentity";

// A panel sends the person to another panel's page in the Panel Library: a
// link to paperboard://library/<panel id>, or openLibrary(id). The link never
// leaves the frame; the shell opens its Panel Library on that panel's page.

/** the message a panel frame sends its shell */
export const OPEN_LIBRARY_MESSAGE = "paperboard:open-library";
/** where a link opens a panel's page in the Panel Library */
export const LIBRARY_LINK_PREFIX = "paperboard://library/";

export interface OpenLibraryMessage {
    type: typeof OPEN_LIBRARY_MESSAGE;
    generation: string;
    panelId: string;
}

/** the panel a Panel Library link names, or null when `href` isn't one */
export function libraryLinkPanel(href: string): string | null {
    if (!href.startsWith(LIBRARY_LINK_PREFIX)) return null;
    const panelId = href.slice(LIBRARY_LINK_PREFIX.length).replace(/\/$/, "");
    return isPanelId(panelId) ? panelId : null;
}

/** Opens the shell's Panel Library on a panel's page. Only a panel's page has a shell to ask. */
export function openLibrary(panelId: string): void {
    if (!isPanelId(panelId)) throw new Error(`${panelId} isn't a panel id`);
    const session = currentFrameSession();
    if (!session || session.widget || window.parent === window) {
        throw new Error("Only a panel's page can open the Panel Library");
    }
    const message: OpenLibraryMessage = { type: OPEN_LIBRARY_MESSAGE, generation: session.generation, panelId };
    window.parent.postMessage(message, "*");
}

if (typeof window !== "undefined" && typeof document !== "undefined" && window.parent !== window) {
    // a click on a Panel Library link asks the shell, before the frame would try to go there
    const follow = (event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0) return;
        const link = (event.target as Element | null)?.closest?.("a[href]");
        const panelId = link ? libraryLinkPanel(link.getAttribute("href") ?? "") : null;
        if (!panelId) return;
        event.preventDefault();
        openLibrary(panelId);
    };
    document.addEventListener("click", follow);
    window.addEventListener("pagehide", () => document.removeEventListener("click", follow), { once: true });
}
