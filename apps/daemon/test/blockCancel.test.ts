// A block call its caller cancels: the daemon refuses it to the caller at
// once, and the block's own signal aborts in its panel's service, so work that
// takes a while can stop. A caller that goes away cancels it the same way.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { killWorkloads, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { installPanelFiles, PAPERAPI, serviceCall, serviceSource } from "testkit/panels";
import type { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS * 2);

const PANEL = "test.cancelled";

// a block that waits until its signal aborts, and values that say how many ran and why each stopped
const service = serviceSource({
    calls: "{ ping: async () => 'pong' }",
    extra: `import { blocksApi } from ${JSON.stringify(PAPERAPI)};
const stopped: string[] = [];
let started = 0;`,
    options: `onInit: () => blocksApi.panel(${JSON.stringify(PANEL)}).register({
        commands: [{ id: "long", name: "Long", run: (_inputs, ctx) => new Promise((_, reject) => (started++, ctx.signal.addEventListener("abort", () => {
            stopped.push(String(ctx.signal.reason?.message ?? ctx.signal.reason));
            reject(ctx.signal.reason);
        }))) }],
        values: [
            { id: "stopped", name: "Stopped", type: "list<text>", read: () => [...stopped] },
            { id: "started", name: "Started", type: "number", read: () => started },
        ],
    }),`,
});

describe("a cancelled block call", () => {
    let crane: CraneProcess | null = null;
    const sockets: Rpc[] = [];
    afterEach(async () => {
        for (const socket of sockets.splice(0)) await socket.close();
        if (crane) {
            await crane.stop();
            await killWorkloads(crane.dataDir);
            crane = null;
        }
    });

    test("is refused to its caller, and the block's signal aborts; a caller that goes away cancels it too", async () => {
        const dir = dataDir();
        await installPanelFiles(dir, { id: PANEL, service });
        crane = await startCrane({ dataDir: dir });
        const caller = await crane.rpc();
        sockets.push(caller);
        await waitFor("the service", async () => !(await caller.call("blocks:call", serviceCall(PANEL, "ping"))).error);
        const stopped = async () => (await caller.ok("blocks:call", { panelId: PANEL, entry: "value.stopped", request: { inputs: {} } })).result as string[];

        const call = caller.call("blocks:call", { panelId: PANEL, entry: "command.long", request: { inputs: {} }, callId: "c-1" }, TEST_TIMEOUT_MS);
        // the same callId can't wait twice on one connection
        await waitFor("the call to be cancellable", async () => (await caller.call("blocks:call", { panelId: PANEL, entry: "command.long", request: { inputs: {} }, callId: "c-1" })).error?.includes("still waiting") === true);
        expect(await caller.ok("blocks:cancel", { callId: "c-1" })).toEqual({ cancelled: true });
        expect((await call).error).toContain("The caller stopped waiting for it");
        await waitFor("the block to hear it", async () => (await stopped()).length === 1);
        expect(await stopped()).toEqual(["The caller stopped waiting for it"]);
        // a call that is over can't be cancelled
        expect(await caller.ok("blocks:cancel", { callId: "c-1" })).toEqual({ cancelled: false });

        const leaving = await crane.rpc();
        void leaving.call("blocks:call", { panelId: PANEL, entry: "command.long", request: { inputs: {} } }, TEST_TIMEOUT_MS).catch(() => undefined); // quiet: its socket closes under it
        await waitFor("the second call to reach the block", async () => (await caller.ok("blocks:call", { panelId: PANEL, entry: "value.started", request: { inputs: {} } })).result === 2);
        await leaving.close();
        await waitFor("the block to hear its caller went", async () => (await stopped()).length === 2);
        expect((await stopped())[1]).toContain("aborted: caller socket closed");
    });
});
