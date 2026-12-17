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
    { id: "own", name: "Own", icon: "computer", isThis: true, online: true },
    { id: "far", name: "Far", icon: "dns", isThis: false, online: true },
];
const waitFor = async (what: string, check: () => boolean) => {
    const until = Date.now() + 10_000;
    while (!check()) {
        if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
        // quiet: the poll interval of a deadline-bound wait for a condition
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
};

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
    // what the page's own daemon keeps of the other computers, in the panel's last-seen.json
    let lastSeen: unknown = null;
    let keptRead: () => unknown = () => lastSeen;
    let writes = 0;
    beforeEach(() => {
        lastSeen = null;
        keptRead = () => lastSeen;
        writes = 0;
    });
    const open = async (read: () => unknown) => {
        let computers = COMPUTERS;
        server.answer = (action, params, frame) => {
            if (action === "computers:list") return { computers };
            if (action === "blocks:call") return frame.tunnel ? Promise.resolve(read()).then((result) => ({ result })) : { result: { items: ["own"], done: false } };
            const config = params as { id?: string; path?: string; data?: unknown };
            if (action.startsWith("config:") && (config.id !== LISTS || config.path !== "last-seen.json")) throw new Error(`unexpected ${action}`);
            if (action === "config:get") return Promise.resolve(keptRead()).then((data) => ({ data }));
            if (action === "config:set") {
                writes++;
                lastSeen = config.data ?? null;
                return { success: true };
            }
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
        const seen = { items: ["last seen"], done: false };
        lastSeen = { far: seen, gone: seen };
        let answer!: (state: unknown) => void;
        const { all, far, set } = await open(() => new Promise((resolve) => (answer = resolve)));
        await waitFor("the list", () => far() !== undefined);
        // shown until it answers, and the one that's no longer paired isn't kept
        await waitFor("what was last seen", () => far()?.state !== undefined);
        expect(far()).toMatchObject({ state: { items: ["last seen"] }, stale: true });
        await waitFor("the one that left to be forgotten", () => JSON.stringify(lastSeen) === JSON.stringify({ far: seen }));
        await waitFor("the read", () => answer !== undefined);
        answer({ items: ["far"], done: false });
        await waitFor("its state", () => far()?.stale === false);
        // removed with a save still waiting, which must not bring it back
        set([COMPUTERS[0]!]);
        server.emit(PEERS_EVENT, {});
        await waitFor("it to leave", () => far() === undefined);
        all.dispose();
        await waitFor("nothing to be kept", () => lastSeen === null);
        expect(lastSeen).toBeNull();
    });

    test("what was last seen shows once it is read, under a computer that hasn't answered", async () => {
        let give!: (data: unknown) => void;
        keptRead = () => new Promise((resolve) => (give = resolve));
        const { all, far } = await open(() => new Promise(() => undefined));
        await waitFor("the list", () => far() !== undefined);
        expect(far()?.state).toBeUndefined();
        give({ far: { items: ["from before the restart"], done: false } });
        await waitFor("what was last seen", () => far()?.state !== undefined);
        expect(far()).toMatchObject({ status: "connecting", state: { items: ["from before the restart"] }, stale: true });
        all.dispose();
    });

    test("what changed just before the page closed is what the next page shows", async () => {
        const { all, far } = await open(() => ({ items: ["running"], done: false }));
        await waitFor("its state", () => far()?.status === "connected");
        await waitFor("it to be kept", () => lastSeen !== null);
        await getTransport("far").subscriptionsSettled();
        // removed: the save waits a moment, and a closed page runs no cleanup
        push({ items: [] });
        await waitFor("the push", () => far()?.state?.items.length === 0);
        globalThis.dispatchEvent(new Event("pagehide"));
        await waitFor("the change to be kept", () => JSON.stringify(lastSeen) === JSON.stringify({ far: { items: [], done: false } }));
        all.dispose();
    });

    test("what was kept is never written over when it couldn't be read", async () => {
        keptRead = () => Promise.reject(new Error("the disk is busy"));
        const { all, far } = await open(() => ({ items: ["running"], done: false }));
        await waitFor("its state", () => far()?.status === "connected");
        globalThis.dispatchEvent(new Event("pagehide"));
        all.dispose();
        // quiet: a save would have been sent by now
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(writes).toBe(0);
    });

    test("a computer going off, after it was first listed, is followed", async () => {
        const { all, set } = await open(() => ({ items: [], done: false }));
        const far = () => all.computers().find((c) => c.id === "far");
        expect(far()?.online).toBe(true);
        set(COMPUTERS.map((c) => (c.id === "far" ? { ...c, online: false } : c)));
        server.emit(PEERS_EVENT, {});
        await waitFor("far to be off", () => far()?.online === false);
        all.dispose();
    });

    test("what is kept fits in a config file: a list too big beside the others is left out", async () => {
        const two = [...COMPUTERS, { id: "near", name: "Near", icon: "dns", isThis: false, online: true }];
        const { all, set } = await open(() => ({ items: ["small"], done: false }));
        set(two);
        server.emit(PEERS_EVENT, {});
        await waitFor("both to be kept", () => JSON.stringify(lastSeen) === JSON.stringify({ far: { items: ["small"], done: false }, near: { items: ["small"], done: false } }));
        await getTransport("far").subscriptionsSettled();
        await getTransport("near").subscriptionsSettled();
        // both lists grow: one fits in a config file, the two don't, so the one listed first is kept
        const big = { items: ["x".repeat(500 * 1024)], done: false };
        push({ items: big.items });
        await waitFor("the push", () => all.computers().every((c) => c.isThis || c.state?.items[0] === big.items[0]));
        globalThis.dispatchEvent(new Event("pagehide"));
        await waitFor("only far to be kept", () => JSON.stringify(lastSeen) === JSON.stringify({ far: big }));
        all.dispose();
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
