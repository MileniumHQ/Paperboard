// A press on a library card: moved past a few pixels it is a drag (the
// canvas carries it, shows where it lands and drops it); let go without moving, it is a
// click. Pointer events, so a finger drags as a mouse does; a card lets a
// finger scroll the list up and down (touch-action), so a drag starts by
// moving across.
import type { Drag, Editor } from "../editor";

/** How far a press moves before it is a drag, in CSS pixels: the same as PaperList's reorder. */
const DRAG_AFTER = 6;

/**
 * Follows a press that started with `down` on `from`, the card's picture. Returns whether it became a
 * drag, read once it ends, so the click that follows can be ignored.
 */
export function followPress(down: PointerEvent, type: string, from: Element, editor: Editor): () => boolean {
    let dragging: Drag | undefined;
    const move = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId || dragging) return;
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_AFTER) return;
        dragging = { kind: "new", type, from, at: { x: down.clientX, y: down.clientY }, pointer: down.pointerId };
        editor.startDrag(dragging);
    };
    const end = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId) return;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        // the canvas drops it on the same release first; let go anywhere else, the drag ends here
        const started = dragging;
        if (started) setTimeout(() => editor.drag() === started && editor.endDrag());
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => dragging !== undefined;
}
