import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { groupHolds, pendingUpdates, type UpdateQueueState } from "../../../../shared/updateQueue";

/** how long the finished check (or cross) stays before the button goes */
export const FINISH_MS = 1800;

/** What the updates button shows of the queue. */
export function createUpdateBatch(state: Accessor<UpdateQueueState>) {
    const pending = createMemo(() => pendingUpdates(state()).length);
    const groups = createMemo(() => groupHolds(state().holds));
    // set while a batch runs and until its check has shown: the button is
    // never without a reason to stay in between
    const [lingers, setLingers] = createSignal(false);
    createEffect(on(pending, (now) => {
        if (now > 0) {
            setLingers(true);
            return;
        }
        if (!lingers()) return;
        const timer = setTimeout(() => setLingers(false), FINISH_MS);
        onCleanup(() => clearTimeout(timer));
    }));
    /** how the batch that just ended went, while that shows */
    const finished = (): "success" | "error" | null => {
        if (!lingers() || pending() > 0) return null;
        return state().items.some((item) => item.status === "failed") ? "error" : "success";
    };
    const visible = createMemo(() => pending() > 0 || lingers() || groups().length > 0);
    return { pending, groups, finished, visible };
}
