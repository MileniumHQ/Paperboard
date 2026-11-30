import { createEffect, createMemo, on, onCleanup } from "solid-js";

interface BackLayer {
    close: () => void;
    can: () => boolean;
}

const layers: BackLayer[] = [];

/** what Back would close now */
export const topBack = (): (() => void) | undefined => layers.findLast((layer) => layer.can())?.close;

/** Hosts dispatch this cancelable event when their system Back action fires.
 * The most recently opened page or modal gets the first opportunity to close.
 * While `can` is false it is passed over, keeping its place among the rest. */
export function createNavigationBack(active: () => boolean, close: () => void, can: () => boolean = () => true): void {
    // a layer takes its place when it opens; what `active` reads changing
    // without closing it (a panel's width) must not move it above a later one
    const open = createMemo(active);
    createEffect(
        on(open, (isOpen) => {
            if (!isOpen) return;
            const layer = { close, can };
            layers.push(layer);
            const back = (event: Event) => {
                if (event.defaultPrevented || topBack() !== close) return;
                event.preventDefault();
                close();
            };
            window.addEventListener("paperboard:back", back);
            onCleanup(() => {
                window.removeEventListener("paperboard:back", back);
                layers.splice(layers.indexOf(layer), 1);
            });
        }),
    );
}
