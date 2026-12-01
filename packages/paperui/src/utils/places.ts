import { createEffect, createMemo, createSignal, on, onCleanup, useContext, type Accessor } from "solid-js";
import { PlacePagesContext, PlaceScopeContext } from "../contexts/place";
import { backOverPages, canGoBack, createNavigationBack, onBackLayers } from "./navigationBack";

// Where the person is: every place open in the document that isn't a dialog
// (a server, its tab, a file), outermost first. The places are the
// breadcrumbs: in a framed document (a panel) they are reported on window
// (PAGE_CRUMBS_EVENT) so the shell holding the frame names them in its bar,
// "Game Server › My Server › Overview". A shell that does marks the document
// [data-paper-host-bars], and the frame's pages draw no bar of their own. The
// shell's Back leaves the innermost place that can be left ("paperboard:back",
// see navigationBack), and its breadcrumbs go back to one (GO_TO_PLACE_EVENT).

/** dispatched on window in a framed document when its open places change */
export const PAGE_CRUMBS_EVENT = "paperui:page-crumbs";

/** dispatched on window to go back to one of the reported places; -1 is the document itself */
export const GO_TO_PLACE_EVENT = "paperui:go-to-place";

/** set on the root by a host that draws the frame's page bars itself */
export const HOST_BARS_ATTRIBUTE = "data-paper-host-bars";

/** Whether the app draws the bar over this panel, with its places and Back: a way back of the panel's own is then one too many. */
export function createHostBars(): Accessor<boolean> {
    // prerendered (no document), nothing holds the page
    if (typeof document === "undefined") return () => false;
    const root = document.documentElement;
    const [bars, setBars] = createSignal(root.hasAttribute(HOST_BARS_ATTRIBUTE));
    const observer = new MutationObserver(() => setBars(root.hasAttribute(HOST_BARS_ATTRIBUTE)));
    observer.observe(root, { attributes: true, attributeFilter: [HOST_BARS_ATTRIBUTE] });
    onCleanup(() => observer.disconnect());
    return bars;
}

export interface PageCrumbsDetail {
    /** the open places, outermost first */
    places: { title: string; /** it can be left */ back: boolean }[];
    /** Back would close something: a place, or a dialog over them */
    back: boolean;
}

export interface PlaceOptions {
    /** whether the person is there */
    open: () => boolean;
    title: () => string;
    /** leaves it for the place before; without it, it can't be left (a tab among tabs) */
    onBack?: () => void;
    /** whether it can be left now; default true with an onBack */
    canBack?: () => boolean;
    /** asked before a place it is inside is left from the breadcrumbs: false stays (unsaved edits) */
    onBeforeLeave?: () => boolean | Promise<boolean>;
}

interface Place {
    /** places are made outermost first, whatever order they open in */
    made: number;
    /** the slide pages it is inside */
    pages: readonly symbol[];
    title: () => string;
    canBack: () => boolean;
    back: () => void;
    beforeLeave?: () => boolean | Promise<boolean>;
}

let made = 0;
const open: Place[] = [];

const named = () => open.filter((place) => place.title().trim() !== "");

/** leaves the innermost place inside a slide page that can be left, if one is open */
export const backInside = (page: symbol): (() => void) | undefined => open.findLast((place) => place.pages.includes(page) && place.canBack())?.back;

let reporting = false;
function report() {
    if (reporting || typeof window === "undefined" || window.parent === window) return;
    reporting = true;
    // once the changes made together have all settled
    queueMicrotask(() => {
        reporting = false;
        const places = named().map((place) => ({ title: place.title(), back: place.canBack() }));
        window.dispatchEvent(new CustomEvent<PageCrumbsDetail>(PAGE_CRUMBS_EVENT, { detail: { places, back: canGoBack() } }));
    });
}

let going = 0;
async function goTo(index: number) {
    const mine = ++going;
    // a dialog over the places goes first, as with Back
    const dialog = backOverPages();
    if (dialog) return dialog();
    const after = named().slice(index + 1);
    const left = after.find((place) => place.canBack());
    if (!left) return;
    // the innermost first; leaving the one that is left asks for itself
    for (const place of after.filter((other) => other !== left).reverse()) {
        if (!place.beforeLeave) continue;
        if (!(await place.beforeLeave()) || mine !== going) return;
    }
    if (open.includes(left)) left.back();
}

let listening = false;
function listen() {
    if (listening || typeof window === "undefined") return;
    listening = true;
    onBackLayers(report);
    window.addEventListener(GO_TO_PLACE_EVENT, (event) => {
        void goTo((event as CustomEvent<{ index: number }>).detail.index);
    });
}

/**
 * Adds a place to the trail while it is open, and lets Back leave it. Call it
 * in a component, outside the places inside it. PaperSlidePage, PaperPanel's
 * tabs, PaperSplit and named wizard steps add their own; a panel adds what it
 * opens itself. Inside a dialog it is only for Back.
 */
export function createPlace(options: PlaceOptions): void {
    listen();
    const scope = useContext(PlaceScopeContext);
    const isOpen = createMemo(() => scope() === "trail" && options.open());
    const canBack = createMemo(() => options.onBack !== undefined && (options.canBack?.() ?? true));
    const place: Place = { made: made++, pages: useContext(PlacePagesContext), title: () => options.title(), canBack, back: () => options.onBack?.(), beforeLeave: options.onBeforeLeave };
    createEffect(
        on(isOpen, (now) => {
            if (!now) return;
            const at = open.findIndex((other) => other.made > place.made);
            open.splice(at === -1 ? open.length : at, 0, place);
            report();
            onCleanup(() => {
                open.splice(open.indexOf(place), 1);
                report();
            });
        }),
    );
    createEffect(on([() => options.title(), canBack], () => isOpen() && report(), { defer: true }));
    // whichever opened last, Back leaves the innermost
    const back = () => open.findLast((other) => other.canBack())?.back();
    createNavigationBack(isOpen, back, { can: canBack, under: true });
    createNavigationBack(() => scope() === "dialog" && options.open(), place.back, { can: canBack });
}
