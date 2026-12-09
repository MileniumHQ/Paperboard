// Calls the daemon makes into this transport's handlers (an `action_call`
// frame), how far one has come, for a caller that asked, and its cancel
// once nobody waits for it (an `action_cancel` frame).
import { debugErr } from "../debug";
import { errorMessage } from "../errors";
import type { ActionCall, TransportRegistry } from "./registry";

export interface ActionCallFrame {
    callId: string;
    panelId?: string;
    action: string;
    args?: unknown;
    /** the caller hears how far the call has come */
    progress?: boolean;
}

/** The fewest milliseconds between two progress frames of one call: a loop that reports each step sends ten a second. */
export const PROGRESS_EVERY_MS = 100;

/** A progress as a block gives it: a number from 0 to 1, or refused where it's given. */
export function checkedProgress(done: unknown): number {
    if (typeof done !== "number" || !(done >= 0 && done <= 1)) throw new RangeError(`Progress is a number from 0 to 1, got ${String(done)}`);
    return done;
}

/**
 * A call's progress, sent with `send`: at most one frame each PROGRESS_EVERY_MS,
 * the newest one last, and never the same value twice. Nothing is sent
 * once `end` is called: the reply says the rest.
 */
export function progressSender(send: (done: number) => void): Pick<ActionCall, "progress"> & { end(): void } {
    let sent: number | null = null;
    let waiting: number | null = null;
    let lastAt = -Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const flush = () => {
        timer = undefined;
        if (ended || waiting === null || waiting === sent) return;
        sent = waiting;
        waiting = null;
        lastAt = Date.now();
        send(sent);
    };
    return {
        progress: (done) => {
            // a thousandth is finer than any block is drawn
            const rounded = Math.round(checkedProgress(done) * 1000) / 1000;
            if (ended) return;
            waiting = rounded;
            if (timer) return;
            const wait = lastAt + PROGRESS_EVERY_MS - Date.now();
            if (wait <= 0) flush();
            else timer = setTimeout(flush, wait);
        },
        end: () => {
            ended = true;
            clearTimeout(timer);
        },
    };
}

/**
 * Runs the handler an action_call names and sends its reply with `send`.
 * Dispatch is namespaced: only the unique `panelId:action` owner answers, and
 * a bare or unknown name is refused rather than resolved last-writer-wins.
 */
export function answerActionCall(
    registry: TransportRegistry,
    call: ActionCallFrame,
    send: (reply: Record<string, unknown>) => void,
    running: Map<string, AbortController>,
): void {
    const { callId, panelId, action, args } = call;
    const handler = registry.getHandler(`${panelId}:${action}`);
    if (!handler) {
        send({ type: "action_reply", callId, error: `Handler for action '${action}' not found` });
        return;
    }
    const progress = progressSender((done) => {
        if (!call.progress) return;
        try {
            send({ type: "action_progress", callId, progress: done });
        } catch (err) {
            // quiet: progress is only a hint; a connection that can't carry it fails the reply, which is reported below
            debugErr(`progress of ${panelId}:${action} (call ${callId}) was not delivered`, err);
        }
    });
    // aborted by the daemon's action_cancel, or when this connection closes
    const cancel = new AbortController();
    running.set(callId, cancel);
    // the reply is sent once the handler settles, which can be after
    // the connection closed (a daemon restart mid-call): an undeliverable
    // reply is reported here, never thrown out of the handler's chain
    const reply = (outcome: { result: unknown } | { error: string }) => {
        progress.end();
        running.delete(callId);
        try {
            send({ type: "action_reply", callId, ...outcome });
            return;
        } catch (err) {
            if ("error" in outcome) {
                debugErr(`reply to ${panelId}:${action} (call ${callId}) was not delivered`, err);
                return;
            }
            // a result that cannot be sent (unserializable, or the
            // connection is gone) is answered as the call's error
            reply({ error: `The action's result could not be sent: ${(err as Error)?.message || String(err)}` });
        }
    };
    Promise.resolve()
        .then(() => handler(Array.isArray(args) ? args[0] : undefined, { progress: progress.progress, signal: cancel.signal }))
        .then(
            (result) => reply({ result: result === undefined ? null : result }),
            (err) => reply({ error: errorMessage(err) }),
        );
}
