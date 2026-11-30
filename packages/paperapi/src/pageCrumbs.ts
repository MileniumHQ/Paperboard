import { currentFrameSession, type FrameSession } from "./frameSession";

// Where the person is in a panel (PaperUI's createPlace) is named in the
// shell's bar, after the panel's name: PaperUI reports the places on window
// (its PAGE_CRUMBS_EVENT), and this forwards them under this document's
// generation. A shell that draws them says so when it challenges the document
// (`pageBars`); the panel's pages then draw no bar of their own. The shell's
// Back reaches the innermost place as "paperboard:back", and its breadcrumbs
// reach PaperUI as GO_TO_PLACE_EVENT.

/** PaperUI's PAGE_CRUMBS_EVENT */
export const PAGE_CRUMBS_EVENT = "paperui:page-crumbs";
/** PaperUI's HOST_BARS_ATTRIBUTE */
const HOST_BARS_ATTRIBUTE = "data-paper-host-bars";
/** PaperUI's GO_TO_PLACE_EVENT */
const GO_TO_PLACE_EVENT = "paperui:go-to-place";
/** the message a panel frame sends its shell */
export const PAGE_CRUMBS_MESSAGE = "paperboard:page-crumbs";
/** the message a shell sends a panel frame to leave its innermost place */
export const PAGE_BACK_MESSAGE = "paperboard:page-back";
/** the message a shell sends a panel frame to go back to a place, by its index; -1 is the panel itself */
export const GO_TO_PLACE_MESSAGE = "paperboard:go-to-place";
// TODO(remove after v0.6): an app from before every layout drew the bars turns them on and off with its layout
const PAGE_BARS_MESSAGE = "paperboard:page-bars";

/** folders count too, so there can be many */
const CRUMBS_MAX = 64;
const CRUMB_CHARS_MAX = 80;

export interface PageCrumbsMessage {
    type: typeof PAGE_CRUMBS_MESSAGE;
    generation: string;
    places: PagePlace[];
    /** Back closes something in the panel: a place, or a dialog over them */
    back: boolean;
    // TODO(remove after v0.6): an app from before places reads these, and goes back from each
    titles: string[];
}

export interface PagePlace {
    title: string;
    /** Back leaves it */
    back: boolean;
}

/** what a panel said of where the person is in it */
export interface PanelPlaces {
    /** outermost first */
    places: PagePlace[];
    /** Back closes something in the panel */
    back: boolean;
    /** it can go back to a place; a panel built before places only goes back by one */
    reachable: boolean;
}

export function panelPlaces(data: Record<string, unknown>): PanelPlaces | null {
    const places = pagePlaces(data);
    // TODO(remove after v0.6): a panel built before places says neither
    const reachable = Array.isArray(data.places);
    return places && { places, reachable, back: reachable ? data.back === true : places.length > 0 };
}

/** the places in a message, outermost first; null when it has none that can be read */
function pagePlaces(data: Record<string, unknown>): PagePlace[] | null {
    // TODO(remove after v0.6): a panel built before places sends titles alone
    const list = Array.isArray(data.places) ? data.places : Array.isArray(data.titles) ? data.titles.map((title) => ({ title, back: true })) : null;
    if (!list) return null;
    return list
        .filter((place) => typeof place?.title === "string" && place.title.trim() !== "")
        .slice(0, CRUMBS_MAX)
        .map((place) => ({ title: place.title.trim().slice(0, CRUMB_CHARS_MAX), back: place.back === true }));
}

/** the message for reported crumbs, or null when this frame doesn't forward them */
export function pageCrumbsMessage(detail: unknown, session: FrameSession | null): PageCrumbsMessage | null {
    if (!session || session.widget || !detail || typeof detail !== "object") return null;
    const places = pagePlaces(detail as Record<string, unknown>);
    if (!places) return null;
    return { type: PAGE_CRUMBS_MESSAGE, generation: session.generation, places, back: (detail as { back?: unknown }).back === true, titles: places.filter((place) => place.back).map((place) => place.title) };
}

if (typeof window !== "undefined" && window.parent !== window) {
    // pages open before the shell's challenge are named once it arrives
    let latest: unknown = { places: [], back: false };
    const forward = () => {
        const message = pageCrumbsMessage(latest, currentFrameSession());
        if (message) window.parent.postMessage(message, "*");
    };
    const onCrumbs = (event: Event) => {
        latest = (event as CustomEvent).detail;
        forward();
    };
    const hostBars = (on: boolean) => {
        if (on) document.documentElement.setAttribute(HOST_BARS_ATTRIBUTE, "");
        else document.documentElement.removeAttribute(HOST_BARS_ATTRIBUTE);
    };
    const receive = (event: MessageEvent) => {
        if (event.source !== window.parent || typeof event.data?.type !== "string") return;
        if (event.data.type === "paperboard:initialize" && typeof event.data.generation === "string" && event.data.widget === undefined) {
            hostBars(event.data.pageBars === true);
            // the session is set by the same message; name the pages once it is
            queueMicrotask(forward);
        } else if (event.data.type === PAGE_BARS_MESSAGE && event.data.generation === currentFrameSession()?.generation) {
            hostBars(event.data.pageBars === true);
        } else if (event.data.type === PAGE_BACK_MESSAGE && event.data.generation === currentFrameSession()?.generation) {
            window.dispatchEvent(new Event("paperboard:back", { cancelable: true }));
        } else if (event.data.type === GO_TO_PLACE_MESSAGE && event.data.generation === currentFrameSession()?.generation && Number.isInteger(event.data.index)) {
            window.dispatchEvent(new CustomEvent(GO_TO_PLACE_EVENT, { detail: { index: event.data.index } }));
        }
    };
    window.addEventListener(PAGE_CRUMBS_EVENT, onCrumbs);
    window.addEventListener("message", receive);
    window.addEventListener(
        "pagehide",
        () => {
            window.removeEventListener(PAGE_CRUMBS_EVENT, onCrumbs);
            window.removeEventListener("message", receive);
        },
        { once: true },
    );
}
