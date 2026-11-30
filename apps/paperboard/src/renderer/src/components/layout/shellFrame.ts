import { createSignal, onCleanup, onMount } from "solid-js";
import { isBrowserShell } from "../../lib/shell";
import { DEFAULT_LEFT_RESERVE, leftReserve, rightReserve, type OverlayLike } from "./titlebarInsets";

/** What the window's top edge holds, in px: the room its own buttons take from the left and right, and the shell's controls beside them. */
export function createShellFrame() {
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
    const [controlsWidth, setControlsWidth] = createSignal(0);
    /** measures the shell's controls: they come and go with updates */
    const followControls = (el: HTMLElement) => {
        const size = new ResizeObserver(() => setControlsWidth(el.offsetWidth));
        onMount(() => size.observe(el));
        onCleanup(() => size.disconnect());
    };
    return { left, right, controlsWidth, followControls };
}

export type ShellFrame = ReturnType<typeof createShellFrame>;
