import { createEffect, createMemo, on, onCleanup } from "solid-js";

interface BackLayer {
    close: () => void;
    can: () => boolean;
    /** under every layer that isn't, whichever opened last: a page under the dialogs */
    under: boolean;
    /** how many of the browser's history entries it holds: none when it isn't a popup */
    steps: () => number;
}

/** dispatched on window in a framed document when its open places, or what Back would close, change */
export const PAGE_CRUMBS_EVENT = "paperui:page-crumbs";

export interface PageCrumbsDetail {
    /** the open places, outermost first */
    places: { title: string; /** it can be left */ back: boolean }[];
    /** Back would close something: a place, or a dialog over them */
    back: boolean;
}

const layers: BackLayer[] = [];

// the places open now (places.ts, once a place is made); none before
let placesNow: () => PageCrumbsDetail["places"] = () => [];
let reporting = false;
/**
 * Tells the shell holding the frame where the person is and whether its Back
 * closes something here: a dialog opened before any place did too, or Back
 * would go past it.
 */
export function reportBack(): void {
    if (reporting || typeof window === "undefined" || window.parent === window) return;
    reporting = true;
    // once the changes made together have all settled
    queueMicrotask(() => {
        reporting = false;
        window.dispatchEvent(new CustomEvent<PageCrumbsDetail>(PAGE_CRUMBS_EVENT, { detail: { places: placesNow(), back: canGoBack() } }));
    });
}

/** Where the places come from for the report. */
export function reportPlacesFrom(places: () => PageCrumbsDetail["places"]): void {
    placesNow = places;
    reportBack();
}

const topLayer = () => layers.findLast((layer) => !layer.under && layer.can()) ?? layers.findLast((layer) => layer.under && layer.can());

// A browser's Back, which on a phone is the system's, closes popups: each has a
// history entry of its own over the page, and one more while it shows an inner
// page. They're added as it opens, while the press that opened it still counts:
// Chrome passes over entries that a page adds without one, so they can't wait.
/** in an entry's state: how many popup steps it is over the page */
const STEP = "paperuiPopup";
/** marks the entry under the steps, to tell Back from other ways of getting an entry without one */
const UNDER_STEP = "paperuiUnderPopup";
/** how long a closed popup's step stays, for one that opens in its place to take */
const LINGER = 300;
/** how long after a Back an owner has to close what was asked to, such as by asking its panel */
const ANSWER = 1000;

type State = Record<string, unknown>;
const state = (): State => (window.history.state ?? {}) as State;
const depth = (): number => Number(state()[STEP] ?? 0);
const wanted = (): number => layers.reduce((sum, layer) => sum + layer.steps(), 0);

let settling = false;
/** going back over steps, its popstate not yet heard */
let leaving = false;
/** a Back was heard, and what it asked for may not have happened yet */
let answering: number | undefined;
let lingering: number | undefined;

/** Has history follow what's open. */
function settle(): void {
    if (settling) return;
    settling = true;
    // after all that one press does: what it closes, what it opens and where it goes
    setTimeout(() => {
        settling = false;
        // the document can be gone by now, as a test's is
        if (leaving || typeof window === "undefined") return;
        const [have, want] = [depth(), wanted()];
        if (want > have && answering === undefined) add(have, want);
        else if (want < have) {
            window.clearTimeout(lingering);
            lingering = window.setTimeout(remove, LINGER);
        }
    });
}

function add(have: number, want: number): void {
    // a router keeps its own things in there, which every entry is to have. Not the marks of before
    const { [STEP]: _step, [UNDER_STEP]: _under, ...own } = state();
    if (have === 0) window.history.replaceState({ ...own, [UNDER_STEP]: true }, "");
    for (let step = have + 1; step <= want; step++) window.history.pushState({ ...own, [STEP]: step }, "");
}

/** Takes back the steps that nothing holds. After going elsewhere they aren't on top, and are passed over later. */
function remove(): void {
    const over = depth() - wanted();
    if (leaving || over <= 0) return;
    leaving = true;
    window.history.go(-over);
}

function onHistory(): void {
    if (leaving) {
        leaving = false;
        settle();
        return;
    }
    // an entry that isn't ours, as a link to an anchor makes
    if (!(STEP in state()) && !(UNDER_STEP in state())) return;
    const [at, want] = [depth(), wanted()];
    if (at < want) {
        window.clearTimeout(answering);
        answering = window.setTimeout(() => {
            answering = undefined;
            settle();
        }, ANSWER);
        topLayer()?.close();
    } else if (at > want) {
        // steps left behind by going elsewhere from a popup
        remove();
    }
    settle();
}

let following = false;
/** A framed document leaves history to the page that holds it, which sends it "paperboard:back". */
function follow(): void {
    if (following || window.parent !== window) return;
    following = true;
    window.addEventListener("popstate", onHistory);
}

/** whether Back would close something now */
export const canGoBack = (): boolean => topLayer() !== undefined;

/** what Back would close now, when it is over the pages (a dialog) */
export const backOverPages = (): (() => void) | undefined => {
    const top = topLayer();
    return top && !top.under ? top.close : undefined;
};

/** Hosts dispatch this cancelable event when their system Back action fires.
 * The most recently opened page or modal gets the first opportunity to close.
 * While `can` is false it is passed over, keeping its place among the rest.
 * The browser's Back closes a `popup` as well. While it has an `inner` page,
 * `close` leaves that one first, and Back is to be asked once more. */
export function createNavigationBack(active: () => boolean, close: () => void, options: { can?: () => boolean; under?: boolean; popup?: boolean; inner?: () => boolean } = {}): void {
    // a layer takes its place when it opens; what `active` reads changing
    // without closing it (a panel's width) must not move it above a later one
    const open = createMemo(active);
    createEffect(
        on(open, (isOpen) => {
            if (!isOpen) return;
            const can = options.can ?? (() => true);
            const steps = () => (!options.popup || !can() ? 0 : options.inner?.() ? 2 : 1);
            const layer: BackLayer = { close, can, under: options.under ?? false, steps };
            layers.push(layer);
            follow();
            // again when it gets an inner page or leaves it
            if (following && options.popup) createEffect(on(steps, () => settle()));
            const back = (event: Event) => {
                if (event.defaultPrevented || topLayer() !== layer) return;
                event.preventDefault();
                close();
            };
            window.addEventListener("paperboard:back", back);
            reportBack();
            onCleanup(() => {
                window.removeEventListener("paperboard:back", back);
                layers.splice(layers.indexOf(layer), 1);
                if (following && options.popup) settle();
                reportBack();
            });
        }),
    );
}
