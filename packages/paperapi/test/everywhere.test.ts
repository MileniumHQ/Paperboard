// What the page holds of other computers when answers come late, seen on the
// wire: the real daemons' part is apps/paperboard/tests/withDaemon/everywhere.test.ts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { defineContract } from "../src/contract";
import { onComputer } from "../src/computers";
import { everywhere } from "../src/everywhere";
import { configureHostConnection, getTransport } from "../src/ipc";
import { PANELS_EVENT, PEERS_EVENT, SHARED_EVENT } from "../src/channels";
import { STATE_EVENT } from "../src/serviceCalls";
import { shape } from "../src/shape";
import { sharedBy } from "../src/shared";
import { startWireServer, type WireServer } from "./helpers/wire";

setDefaultTimeout(30_000);

const LISTS = "test.lists";
const lists = defineContract(LISTS, {
    calls: {},
    events: { finished: shape.object({ item: shape.text() }) },
    state: { shape: shape.object({ items: shape.list(shape.text()), done: shape.boolean() }), initial: { items: [] as string[], done: false } },
    shared: { notes: shape.text() },
});
const push = (state: Record<string, unknown>) => server.emit(`blocks:${LISTS}:event.${STATE_EVENT}`, { state });

let server: WireServer;
let restore: () => void;
beforeEach(async () => {
    server = await startWireServer();
    restore = configureHostConnection(async () => ({ port: server.port, token: server.token }));
});
afterEach(async () => {
    restore();
    await server.close();
});

const COMPUTERS = [
    { id: "own", name: "Own", icon: "computer", isThis: true },
    { id: "far", name: "Far", icon: "dns", isThis: false },
];
const waitFor = async (what: string, check: () => boolean) => {
    const until = Date.now() + 10_000;
    while (!check()) {
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
        // quiet: the poll interval of a deadline-bound wait for a condition
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
};

// a browser's storage: its keys are its own properties
class MemoryStorage {
    [key: string]: unknown;
    getItem(key: string) { return Object.hasOwn(this, key) ? (this[key] as string) : null; }
    setItem(key: string, value: string) { this[key] = value; }
    removeItem(key: string) { delete this[key]; }
}

test("a shared read a change overtook is ready only with the newer one's values", async () => {
    const reads: ((values: unknown) => void)[] = [];
    server.answer = (action) => (action === "shared:list" ? new Promise((resolve) => reads.push(resolve)) : {});
    const shared = sharedBy(lists);
    const ready = shared.ready();
    await waitFor("the first read", () => reads.length === 1);
    server.emit(SHARED_EVENT, { panelId: LISTS });
    await waitFor("the second read", () => reads.length === 2);
    reads[0]!({ values: { notes: { one: "older" } } });
    let settled = false;
    void ready.then(() => (settled = true));
    await getTransport("local").call("computers:list", {});
    expect(settled).toBe(false);
    reads[1]!({ values: { notes: { one: "newer" } } });
    await ready;
    expect(shared.fields.notes.get("one")).toBe("newer");
    shared.dispose();
});

describe("another computer's mirror", () => {
    const open = async (read: () => unknown) => {
        let computers = COMPUTERS;
        server.answer = (action, _params, frame) => {
            if (action === "computers:list") return { computers };
            if (action === "blocks:call") return frame.tunnel ? Promise.resolve(read()).then((result) => ({ result })) : { result: { items: ["own"], done: false } };
            return {};
        };
        const all = everywhere(lists);
        await all.ready();
        return { all, far: () => all.computers().find(({ id }) => id === "far"), set: (next: typeof COMPUTERS) => (computers = next) };
    };

    test("a push that lands before the state was read is no state by itself", async () => {
        let answer!: (state: unknown) => void;
        const { all, far } = await open(() => new Promise((resolve) => (answer = resolve)));
        const seen: unknown[] = [];
        all.subscribe(() => seen.push(far()?.state));
        await waitFor("the read", () => answer !== undefined);
        await getTransport("far").subscriptionsSettled();
        push({ done: true });
        // answered in order: the push was heard
        await getTransport("far").call("computers:list", {});
        expect(seen.filter(Boolean)).toEqual([]);
        answer({ items: ["far"], done: false });
        await waitFor("its state", () => far()?.status === "connected");
        expect(far()?.state).toEqual({ items: ["far"], done: true });
        all.dispose();
    });

    test("a read that answers after a newer one was refused doesn't say it can be asked", async () => {
        const reads: ((answer: unknown) => void)[] = [];
        const { all, far } = await open(() => new Promise((resolve) => reads.push(resolve)));
        await waitFor("the first reads", () => reads.length > 0);
        await getTransport("far").subscriptionsSettled();
        for (const answer of reads.splice(0)) answer({ items: ["far"], done: false });
        await waitFor("its state", () => far()?.status === "connected");
        server.emit(PANELS_EVENT, {});
        await waitFor("the slow read", () => reads.length === 1);
        server.emit(PANELS_EVENT, {});
        await waitFor("the newer read", () => reads.length === 2);
        reads[1]!(Promise.reject(Object.assign(new Error("It's disabled"), { code: "DISABLED" })));
        await waitFor("the refusal", () => far()?.status !== "connected");
        const refused = far()?.status;
        reads[0]!({ items: ["older"], done: false });
        await getTransport("far").call("computers:list", {});
        expect(far()?.status).toBe(refused!);
        expect(far()?.state).toEqual({ items: ["far"], done: false });
        all.dispose();
    });

    test("one that left and came back is followed again, though a client of it was kept", async () => {
        const { all, far, set } = await open(() => ({ items: ["far"], done: false }));
        const kept = onComputer("far").service(lists);
        await kept.state.refresh();
        await waitFor("its state", () => far()?.status === "connected");
        set([COMPUTERS[0]!]);
        server.emit(PEERS_EVENT, {});
        await waitFor("it to leave", () => far() === undefined);
        set(COMPUTERS);
        server.emit(PEERS_EVENT, {});
        await waitFor("it to be back", () => far()?.status === "connected");
        await getTransport("far").subscriptionsSettled();
        push({ items: ["pushed"] });
        await waitFor("its push", () => far()?.state?.items[0] === "pushed");
        kept.state.dispose();
        all.dispose();
    });

    test("a client of one that was unpaired and paired again hears its changes and events again", async () => {
        const { all, far, set } = await open(() => ({ items: ["far"], done: false }));
        const client = onComputer("far").service(lists);
        let changed = 0;
        const finished: string[] = [];
        const offChanged = client.onChanged(() => changed++);
        const offFinished = client.events.finished(({ item }) => finished.push(item));
        await waitFor("its state", () => far()?.status === "connected");
        await getTransport("far").subscriptionsSettled();
        const connections = server.connections();

        set([COMPUTERS[0]!]);
        server.emit(PEERS_EVENT, {});
        await waitFor("it to leave", () => far() === undefined);
        await waitFor("its connection to close", () => server.connections() === connections - 1);
        // past the first reconnect delays, nothing dials it while it is gone
        await new Promise((resolve) => setTimeout(resolve, 1_500)); // quiet: waits out the reconnect backoff to see nothing happen
        expect(server.connections()).toBe(connections - 1);

        set(COMPUTERS);
        server.emit(PEERS_EVENT, {});
        await waitFor("it to be back", () => far()?.status === "connected");
        await getTransport("far").subscriptionsSettled();
        // what changed while it was gone was pushed to nobody
        await waitFor("it to be said changed once back", () => changed > 0);
        const before = changed;
        server.emit(`blocks:${LISTS}:event.${STATE_EVENT}`, { state: { done: true }, changed: [null] });
        server.emit(`blocks:${LISTS}:event.emit-finished`, { payload: { item: "milk" } });
        await waitFor("its change", () => changed === before + 1);
        await waitFor("its event", () => finished.length === 1);
        expect(finished).toEqual(["milk"]);
        offChanged();
        offFinished();
        all.dispose();
    });

    test("a computer that is removed takes what was last seen of it along, one removed while no page was open too", async () => {
        const kept = new MemoryStorage();
        const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
        Object.defineProperty(globalThis, "localStorage", { value: kept, configurable: true, writable: true });
        try {
            const key = (id: string, panelId = LISTS) => `paperboard:last-seen:${panelId}:${id}`;
            const seen = JSON.stringify({ items: ["last seen"], done: false });
            for (const at of [key("far"), key("gone"), key("gone", "test.other")]) kept.setItem(at, seen);
            let answer!: (state: unknown) => void;
            const { all, far, set } = await open(() => new Promise((resolve) => (answer = resolve)));
            await waitFor("the list", () => far() !== undefined);
            // shown until it answers, and the one that's no longer paired isn't kept
            expect(far()).toMatchObject({ state: { items: ["last seen"] }, stale: true });
            expect(Object.keys(kept).sort()).toEqual([key("far"), key("gone", "test.other")]);
            await waitFor("the read", () => answer !== undefined);
            answer({ items: ["far"], done: false });
            await waitFor("its state", () => far()?.stale === false);
            // removed with a save still waiting, which must not bring it back
            set([COMPUTERS[0]!]);
            server.emit(PEERS_EVENT, {});
            await waitFor("it to leave", () => far() === undefined);
            expect(Object.keys(kept)).toEqual([key("gone", "test.other")]);
            all.dispose();
            expect(Object.keys(kept)).toEqual([key("gone", "test.other")]);
        } finally {
            if (before) Object.defineProperty(globalThis, "localStorage", before);
            else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    test("what changed just before the page closed is what the next page shows", async () => {
        const kept = new MemoryStorage();
        const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
        Object.defineProperty(globalThis, "localStorage", { value: kept, configurable: true, writable: true });
        try {
            const key = `paperboard:last-seen:${LISTS}:far`;
            const { all, far } = await open(() => ({ items: ["running"], done: false }));
            await waitFor("its state", () => far()?.status === "connected");
            await waitFor("it to be kept", () => kept.getItem(key) !== null);
            await getTransport("far").subscriptionsSettled();
            // removed: the save waits a moment, and a closed page runs no cleanup
            push({ items: [] });
            await waitFor("the push", () => far()?.state?.items.length === 0);
            globalThis.dispatchEvent(new Event("pagehide"));
            expect(JSON.parse(kept.getItem(key)!)).toEqual({ items: [], done: false });
            all.dispose();
        } finally {
            if (before) Object.defineProperty(globalThis, "localStorage", before);
            else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    test("a list that couldn't be read while connected is read again", async () => {
        let refuse = true;
        server.answer = (action) => {
            if (action === "blocks:call") return { result: { items: [], done: false } };
            if (action !== "computers:list") return {};
            if (refuse) throw new Error("not now");
            return { computers: COMPUTERS };
        };
        const all = everywhere(lists);
        await all.ready();
        expect(all.computers()).toHaveLength(1);
        refuse = false;
        await waitFor("the list", () => all.computers().length === 2);
        all.dispose();
    });

    test("a disposed one says so when it is waited for", async () => {
        const { all } = await open(() => ({ items: [], done: false }));
        all.dispose();
        await expect(all.ready()).rejects.toThrow("no longer followed");
    });
});
