// A request its caller stops waiting for (PaperAPI sends a "cancel" frame
// when a call's signal aborts, as a stopped flow's does): a backup stops and
// keeps nothing, and its panel carries on as it was; a download stops and
// leaves no file; a restore is never stopped halfway, and finishes.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { dataDir, listTree, tempDir } from "testkit/fs";
import { startDaemon, stopDaemon } from "testkit/inproc";
import { installPanelFiles, serviceCall, serviceSource } from "testkit/panels";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS * 2);

afterEach(stopDaemon);

const PANEL = "test.stopped";
const STOPPED = "The caller stopped waiting for it";
const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

// A service that logs each hook it hears, and holds its beforeBackup and
// beforeRestore until the test opens `gate`, as a game server stopping for one does.
function heldService(log: string, gate: string) {
	const note = (what: string) => `fs.appendFileSync(${JSON.stringify(log)}, ${what} + "\\n")`;
	const held = `while (!fs.existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 20));`;
	return serviceSource({
		calls: "{ ping: async () => 'pong' }",
		extra: `import * as fs from "node:fs";`,
		options: `
			beforeBackup: async () => { ${note('"before-backup"')}; ${held} return { paths: ["world"] }; },
			afterBackup: async (_ctx, copied) => { ${note('"after-backup " + copied.ok')}; },
			beforeRestore: async () => { ${note('"before-restore"')}; ${held} },
			afterRestore: async (_ctx, ended) => { ${note('"after-restore " + ended.ok')}; },`,
	});
}

async function heldPanel() {
	const dir = dataDir();
	const work = tempDir();
	const log = path.join(work, "hooks.log");
	const gate = path.join(work, "gate");
	await installPanelFiles(dir, { id: PANEL, version: "1.0.0", service: heldService(log, gate) });
	const daemon = await startDaemon({ dataDir: dir });
	const host = await daemon.rpc();
	const panel = await daemon.panelRpc(PANEL);
	await waitFor("the service", async () => !(await host.call("blocks:call", serviceCall(PANEL, "ping"))).error);
	await host.ok("backup:panel-location-set", { panelId: PANEL, locationId: "local" });
	await panel.ok("file:write", { targetPath: "world/level.dat", content: "original" });
	return { dir, log, gate, host, panel, close: async () => (await panel.close(), await host.close()) };
}

const heard = (log: string, line: string) => waitFor(line, () => lines(log).includes(line));

describe("a call its caller stops waiting for", () => {
	test("a backup stops: nothing of it is kept, and the panel hears it so it carries on as it was", async () => {
		const { dir, log, gate, panel, close } = await heldPanel();
		const backup = panel.cancellable("backup:create", { panelId: PANEL, target: "w1" }, TEST_TIMEOUT_MS);
		await heard(log, "before-backup");
		backup.cancel();
		fs.writeFileSync(gate, "");
		expect((await backup.answer).error).toContain(STOPPED);
		expect(lines(log)).toEqual(["before-backup", "after-backup false"]);
		expect((await panel.ok("backup:list", { panelId: PANEL, target: "w1" })).backups).toEqual([]);
		expect(listTree(path.join(dir, "backups", "panels"))).toEqual([]);
		expect(fs.readdirSync(path.join(dir, "backups", ".work"))).toEqual([]);
		expect((await panel.ok("backup:status", { panelId: PANEL, target: "w1" })).progress).toBeNull();

		// the next one isn't held up by it
		const record = await panel.ok("backup:create", { panelId: PANEL, target: "w1" }, TEST_TIMEOUT_MS);
		expect((await panel.ok("backup:list", { panelId: PANEL, target: "w1" })).backups.map((b: { id: string }) => b.id)).toEqual([record.id]);
		await close();
	});

	test("a restore asked to stop finishes, so no target is left half restored", async () => {
		const { dir, log, gate, panel, close } = await heldPanel();
		fs.writeFileSync(gate, "");
		const record = await panel.ok("backup:create", { panelId: PANEL, target: "w1" }, TEST_TIMEOUT_MS);
		fs.rmSync(gate);
		await panel.ok("file:write", { targetPath: "world/level.dat", content: "changed" });
		await panel.ok("file:write", { targetPath: "world/new.dat", content: "new" });

		const restore = panel.cancellable("backup:restore", { panelId: PANEL, target: "w1", backupId: record.id }, TEST_TIMEOUT_MS);
		await heard(log, "before-restore");
		restore.cancel();
		fs.writeFileSync(gate, "");
		const answer = await restore.answer;
		expect(answer.error).toBeUndefined();
		expect(answer.result.id).toBe(record.id);
		const world = path.join(dir, "files", PANEL, "world");
		expect(fs.readFileSync(path.join(world, "level.dat"), "utf8")).toBe("original");
		expect(fs.existsSync(path.join(world, "new.dat"))).toBe(false);
		expect(lines(log).slice(-2)).toEqual(["before-restore", "after-restore true"]);
		await close();
	});

	test("a download stops: its connection is closed, and no file is left", async () => {
		const asked = Promise.withResolvers<void>();
		const closed = Promise.withResolvers<void>();
		// sends the start of a large file, then nothing more
		const server = http.createServer((_req, res) => {
			res.writeHead(200, { "Content-Length": String(64 * 1024 * 1024) });
			res.write(Buffer.alloc(64 * 1024));
			res.on("close", () => closed.resolve());
			asked.resolve();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const daemon = await startDaemon();
			const panel = await daemon.panelRpc(PANEL);
			const storage = path.join(daemon.dataDir, "files", PANEL);
			const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/server.jar`;
			const download = panel.cancellable("file:download", { downloadId: "d", url, targetPath: "server.jar" }, TEST_TIMEOUT_MS);
			await asked.promise;
			await waitFor("the first bytes on disk", () => listTree(storage).some((file) => file.startsWith("server.jar.tmp-")));
			download.cancel();
			expect((await download.answer).error).toContain(STOPPED);
			await closed.promise;
			expect(listTree(storage)).toEqual([]);
			await panel.close();
		} finally {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
