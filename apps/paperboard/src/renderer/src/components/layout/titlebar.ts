import { createSignal, onCleanup, onMount } from "solid-js";
import { isBrowserShell } from "../../lib/shell";
import { DEFAULT_LEFT_RESERVE, leftReserve, rightReserve, type OverlayLike } from "./titlebarInsets";

/** The room the window's own buttons take from the top's left and right, in px. */
export function createTitlebarInsets() {
    const [left, setLeft] = createSignal(DEFAULT_LEFT_RESERVE);
    const [right, setRight] = createSignal(0);
    onMount(() => {
        // Window Controls Overlay: exact caption-button geometry, so the
        // shell's controls sit beside minimize/maximize/close instead of under
        // them; macOS traffic lights push what is on the left right instead.
        const overlay = (navigator as Navigator & { windowControlsOverlay?: OverlayLike & EventTarget }).windowControlsOverlay;
        const update = () => {
            setRight(rightReserve(overlay, window.innerWidth, navigator.userAgent, isBrowserShell()));
            setLeft(leftReserve(overlay, navigator.userAgent, isBrowserShell()));
        };
        update();
        overlay?.addEventListener?.("geometrychange", update);
        onCleanup(() => overlay?.removeEventListener?.("geometrychange", update));
    });
    return { left, right };
}
