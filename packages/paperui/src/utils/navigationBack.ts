import { createEffect, createMemo, on, onCleanup } from "solid-js";

interface BackLayer {
    close: () => void;
    can: () => boolean;
    /** under every layer that isn't, whichever opened last: a page under the dialogs */
    under: boolean;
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

/** whether Back would close something now */
export const canGoBack = (): boolean => topLayer() !== undefined;

/** what Back would close now, when it is over the pages (a dialog) */
export const backOverPages = (): (() => void) | undefined => {
    const top = topLayer();
    return top && !top.under ? top.close : undefined;
};

/** Hosts dispatch this cancelable event when their system Back action fires.
 * The most recently opened page or modal gets the first opportunity to close.
 * While `can` is false it is passed over, keeping its place among the rest. */
export function createNavigationBack(active: () => boolean, close: () => void, options: { can?: () => boolean; under?: boolean } = {}): void {
    // a layer takes its place when it opens; what `active` reads changing
    // without closing it (a panel's width) must not move it above a later one
    const open = createMemo(active);
    createEffect(
        on(open, (isOpen) => {
            if (!isOpen) return;
            const layer: BackLayer = { close, can: options.can ?? (() => true), under: options.under ?? false };
            layers.push(layer);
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
                reportBack();
            });
        }),
    );
}
