import { createEffect, createMemo, on, onCleanup } from "solid-js";

interface BackLayer {
    close: () => void;
    can: () => boolean;
    /** under every layer that isn't, whichever opened last: a page under the dialogs */
    under: boolean;
}

const layers: BackLayer[] = [];
const listeners = new Set<() => void>();
const changed = () => {
    for (const listener of listeners) listener();
};

const topLayer = () => layers.findLast((layer) => !layer.under && layer.can()) ?? layers.findLast((layer) => layer.under && layer.can());

/** whether Back would close something now */
export const canGoBack = (): boolean => topLayer() !== undefined;

/** what Back would close now, when it is over the pages (a dialog) */
export const backOverPages = (): (() => void) | undefined => {
    const top = topLayer();
    return top && !top.under ? top.close : undefined;
};

/** called when a layer opens or closes */
export const onBackLayers = (listener: () => void): void => void listeners.add(listener);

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
            changed();
            onCleanup(() => {
                window.removeEventListener("paperboard:back", back);
                layers.splice(layers.indexOf(layer), 1);
                changed();
            });
        }),
    );
}
