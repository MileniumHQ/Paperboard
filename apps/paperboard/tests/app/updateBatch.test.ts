import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import type { UpdateHold, UpdateItem, UpdateQueueState } from "../../src/shared/updateQueue";
import { initialUpdateQueueState } from "../../src/shared/updateQueue";

// Bun resolves solid-js to its server build, where nothing is reactive.
const solid: typeof import("solid-js") = await import(Bun.resolveSync("solid-js/dist/solid.js", import.meta.dir));
mock.module("solid-js", () => solid);
const { createUpdateBatch, FINISH_MS } = await import("../../src/renderer/src/components/layout/updateBatch");
const { createRenderEffect, createRoot, createSignal } = solid;

const item = (status: UpdateItem["status"], key = "a"): UpdateItem => ({
    key, kind: "panel", computerId: "local", computerName: null, panelId: key, name: key, version: "1.0.0",
    status, stage: null, percent: null, bytesLoaded: null, bytesTotal: null, error: null,
});
const held: UpdateHold = {
    key: "h", kind: "panel", computerId: "local", computerName: null, id: "h", name: "h", version: "1.0.0", sha256: null, users: ["h"],
};
const queue = (items: UpdateItem[], holds: UpdateHold[] = []): UpdateQueueState => ({ ...initialUpdateQueueState, items, holds });

let dispose: (() => void) | undefined;
function follow() {
    return createRoot((d) => {
        dispose = d;
        const [state, setState] = createSignal(queue([]));
        const batch = createUpdateBatch(state);
        const shown: boolean[] = [];
        createRenderEffect(() => shown.push(batch.visible()));
        return { batch, setState, shown };
    });
}
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
    dispose?.();
    jest.useRealTimers();
});

test("the button stays from a batch's start through its check, then goes", () => {
    const { batch, setState, shown } = follow();
    setState(queue([item("running")]));
    setState(queue([item("done")]));
    expect(batch.finished()).toBe("success");
    expect(shown).toEqual([false, true]);
    jest.advanceTimersByTime(FINISH_MS);
    expect(shown).toEqual([false, true, false]);
    expect(batch.finished()).toBeNull();
});

test("a batch that starts while the last one's check shows keeps the button and drops the check", () => {
    const { batch, setState, shown } = follow();
    setState(queue([item("running")]));
    setState(queue([item("failed")]));
    expect(batch.finished()).toBe("error");
    jest.advanceTimersByTime(FINISH_MS - 1);
    setState(queue([item("queued", "b")]));
    expect(batch.finished()).toBeNull();
    jest.advanceTimersByTime(FINISH_MS);
    expect(shown).toEqual([false, true]);
});

test("a batch that leaves an update for a restart ends as that, not as a success, and a failure says first", () => {
    const { batch, setState } = follow();
    setState(queue([item("running", "server")]));
    setState(queue([item("done"), item("awaiting-restart", "server")]));
    expect(batch.finished()).toBe("awaiting-restart");
    setState(queue([item("failed"), item("awaiting-restart", "server")]));
    expect(batch.finished()).toBe("error");
});

test("updates that only wait keep the button, with no check", () => {
    const { batch, setState, shown } = follow();
    setState(queue([], [held]));
    expect(batch.finished()).toBeNull();
    jest.advanceTimersByTime(FINISH_MS);
    expect(shown).toEqual([false, true]);
    setState(queue([]));
    expect(shown).toEqual([false, true, false]);
});
