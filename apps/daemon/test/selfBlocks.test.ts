// Paperboard's own blocks (dev.paperboard.self): the daemon lists and answers
// them itself, no socket may register under their panel, and its panel
// blocks act on the panels as the shell does.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { CORE_BLOCKS_PANEL } from "@mileniumhq/paperapi/blocksSchema";
import { killWorkloads, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { installPanelFiles } from "testkit/panels";
import type { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS * 2);

const PANEL = "test.selfblocks";

describe("Paperboard's own blocks", () => {
    const cranes: CraneProcess[] = [];
    const sockets: Rpc[] = [];
    afterEach(async () => {
        for (const socket of sockets.splice(0)) await socket.close();
        for (const crane of cranes.splice(0)) {
            await crane.stop();
            await killWorkloads(crane.dataDir);
        }
    });

    async function crane() {
        const dir = dataDir();
        await installPanelFiles(dir, { id: PANEL, version: "1.2.0", manifest: { name: "Self Test" } });
        const started = await startCrane({ dataDir: dir });
        cranes.push(started);
        const rpc = await started.rpc();
        sockets.push(rpc);
        const call = async (entry: string, request: Record<string, unknown> = { inputs: {} }) =>
            (await rpc.ok("blocks:call", { panelId: CORE_BLOCKS_PANEL, entry, request })).result;
        return { rpc, call };
    }

    test("are listed with their categories and the dangerous commands marked", async () => {
        const { rpc } = await crane();
        const { entries } = await rpc.ok("blocks:list", { panelId: CORE_BLOCKS_PANEL });
        const byEntry = new Map(entries.map((e: { entry: string; schema: Record<string, unknown> }) => [e.entry, e.schema]));
        for (const entry of ["type.computer", "type.panel", "value.this-computer", "value.installed-panels", "command.add-panel", "event.panel-removed"]) {
            expect(byEntry.has(entry)).toBe(true);
        }
        expect(byEntry.get("command.remove-panel")).toMatchObject({ dangerous: true, category: "Panels", categoryIcon: "widgets" });
        expect(byEntry.get("command.disable-panel")).not.toHaveProperty("dangerous");
        expect(byEntry.get("command.add-panel")).not.toHaveProperty("dangerous");
        expect(byEntry.get("value.system-usage")).toMatchObject({ category: "System", categoryIcon: "computer" });
    });

    test("no socket can register blocks under their panel", async () => {
        const { rpc } = await crane();
        const refused = await rpc.fail("blocks:register", { panelId: CORE_BLOCKS_PANEL, entry: "command.fake", schema: { kind: "command", name: "Fake" } });
        expect(refused.code).toBe("CONFLICT");
    });

    test("read this computer, its usage and its panels", async () => {
        const { call } = await crane();
        const computer = await call("value.this-computer");
        expect(await call("value.computers")).toEqual([computer]);
        expect(await call("type.computer", { field: "this", value: computer })).toBe(true);
        expect(await call("type.computer", { field: "online", value: computer })).toBe(true);
        expect(await call("value.paperboard-version")).toMatch(/^\d+\.\d+\.\d+/);
        expect(typeof (await call("value.operating-system"))).toBe("string");

        const usage = await call("value.system-usage");
        expect(usage["memory-total"]).toBeGreaterThan(0);
        expect(usage["memory-used"]).toBeGreaterThan(0);
        expect(usage.uptime).toBeGreaterThan(0);

        expect(await call("value.installed-panels")).toEqual([PANEL]);
        expect(await call("type.panel", { field: "name", value: PANEL })).toBe("Self Test");
        expect(await call("type.panel", { field: "version", value: PANEL })).toBe("1.2.0");
        expect(await call("type.panel", { field: "enabled", value: PANEL })).toBe(true);
        expect(await call("type.panel", { choices: true })).toEqual([{ label: "Self Test", value: PANEL }]);
        expect(await call("value.problems")).toEqual([]);
    });

    test("disable, enable and remove a panel, and the removal fires", async () => {
        const { rpc, call } = await crane();
        const removedEvent = `blocks:${CORE_BLOCKS_PANEL}:event.panel-removed`;
        await rpc.ok("events:subscribe", { events: [removedEvent] });

        await call("command.disable-panel", { inputs: { panel: PANEL } });
        expect(await call("type.panel", { field: "enabled", value: PANEL })).toBe(false);
        await call("command.enable-panel", { inputs: { panel: PANEL } });
        expect(await call("type.panel", { field: "enabled", value: PANEL })).toBe(true);

        const removed = rpc.next((frame) => frame?.type === "event" && frame.event === removedEvent);
        await call("command.remove-panel", { inputs: { panel: PANEL } });
        expect((await removed).payload).toEqual({ id: PANEL, name: "Self Test" });
        await waitFor("the panel to be gone", async () => (await call("value.installed-panels")).length === 0);
        const missing = await rpc.call("blocks:call", { panelId: CORE_BLOCKS_PANEL, entry: "command.restart-panel", request: { inputs: { panel: PANEL } } });
        expect(missing.error).toContain(`${PANEL} isn't installed on this computer`);
    });
});
