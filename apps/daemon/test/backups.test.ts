import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import * as tarLib from "tar";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { PaperCraneEngine } from "../src/engine/index";
import { BackupService, backupContents } from "../src/backups/service";
import { extractOldArchive } from "../src/backups/archive";
import { listBackups, readBackupList } from "../src/backups/catalog";
import { oldBackup, peersAlone, seedDrive, shelfOf } from "./helpers/backups";
import { recoverRestores, swapIn } from "../src/backups/restore";
import { LocalBackupStore } from "../src/backups/localStore";
import { S3BackupStore, signS3Request } from "../src/backups/s3Store";
import { DriveBackupStore } from "../src/backups/driveStore";
import { DropboxBackupStore } from "../src/backups/dropboxStore";
import { OneDriveBackupStore } from "../src/backups/oneDriveStore";
import { backupPathsProblem, newBackupId, parseBackupRecord, type BackupRecord } from "../src/backups/types";
import { tarGz } from "testkit/archive";
import { fakeDrive, fakeDropbox, fakeOneDrive, fakeS3 } from "testkit/cloud";
import { killWorkloads, startCrane } from "testkit/crane";
import { dataDir, listTree, tempDir } from "testkit/fs";
import { startDaemon, stopDaemon } from "testkit/inproc";
import { installPanelFiles, PAPERAPI, serviceCall, serviceSource } from "testkit/panels";
import type { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

afterEach(stopDaemon);

async function readyService(rpc: Rpc, panelId: string, call = "ping") {
	await waitFor(`${panelId}'s service`, async () => !(await rpc.call("blocks:call", serviceCall(panelId, call))).error);
}

const PING = "{ ping: async () => 'pong' }";
const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

// A service that logs each start and each hook it hears to `log`, and
// backs up what `contents` names. Its afterRestore writes the data it was
// handed to settings.json, and refuses restored files when `refuse` exists.
function hookedService(log: string, contents: string, refuse = "/nonexistent") {
	const note = (what: string) => `fs.appendFileSync(${JSON.stringify(log)}, ${what} + "\\n")`;
	return serviceSource({
		calls: PING,
		extra: `import * as fs from "node:fs";\n${note('"start"')};`,
		options: `
			beforeBackup: async (_ctx, { target }) => { ${note('"before-backup " + target')}; return ${contents}; },
			afterBackup: async (_ctx, copied) => { ${note('"after-backup " + JSON.stringify(copied)')}; },
			beforeRestore: async (_ctx, { target }) => { ${note('"before-restore " + target')}; },
			afterRestore: async (ctx, ended) => {
				${note('"after-restore " + ended.ok')};
				if (ended.ok && fs.existsSync(${JSON.stringify(refuse)})) throw new Error("the restored files are not usable");
				if (ended.ok) fs.writeFileSync(${JSON.stringify(path.join(path.dirname(log), "settings.json"))}, JSON.stringify(ended.data));
			},`,
	});
}

async function members(archive: string): Promise<string[]> {
	const out: string[] = [];
	await tarLib.t({ file: archive, onReadEntry: (e) => out.push(e.path.replace(/\/$/, "")) });
	return out.sort();
}

describe("a panel's service runs its own backups", () => {
	test("a backup holds what beforeBackup names, nothing restarts, and a restore swaps only those files and hands back the data", async () => {
		const dir = dataDir();
		const log = path.join(tempDir(), "hooks.log");
		const contents = `{ paths: ["world"], exclude: ["world/cache"], skip: ["session.lock"], data: { difficulty: "hard" } }`;
		await installPanelFiles(dir, { id: "test.saver", version: "1.2.3", service: hookedService(log, contents) });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		const panel = await daemon.panelRpc("test.saver");
		await readyService(host, "test.saver");
		const storage = path.join(dir, "files", "test.saver");
		for (const [name, content] of [["world/level.dat", "original"], ["world/deep/session.lock", "lock"], ["world/cache/big.bin", "cache-1"], ["notes.txt", "notes-1"]]) {
			await panel.ok("file:write", { targetPath: name!, content: content! });
		}

		expect((await panel.fail("backup:create", { panelId: "test.saver", target: "w1" })).code).toBe("CONFLICT");
		await host.ok("backup:panel-location-set", { panelId: "test.saver", locationId: "local" });
		const record: BackupRecord = await panel.ok("backup:create", { panelId: "test.saver", target: "w1", label: "before change" });
		expect(record).toMatchObject({ format: 3, panelId: "test.saver", target: "w1", panelVersion: "1.2.3", label: "before change", paths: ["world"], exclude: ["world/cache"], needs: [] });
		expect(lines(log)).toEqual(["start", "before-backup w1", 'after-backup {"target":"w1","ok":true}']);
		const archive = path.join(dir, "backups", "panels", "test.saver", "w1", `${record.id}.pbbackup`);
		expect(await members(archive)).toEqual(["files/world/level.dat"]);
		const list = await readBackupList(shelfOf(new LocalBackupStore(path.join(dir, "backups", "panels"))), record);
		expect(list.folders).toEqual(["world", "world/deep"]);
		expect(list.data).toEqual({ difficulty: "hard" });
		// the panel as a whole and other targets have their own history
		expect((await panel.ok("backup:list", { panelId: "test.saver", target: "w1" })).backups.map((b: BackupRecord) => b.id)).toEqual([record.id]);
		expect((await panel.ok("backup:list", { panelId: "test.saver" })).backups).toEqual([]);

		await panel.ok("file:write", { targetPath: "world/level.dat", content: "changed" });
		await panel.ok("file:write", { targetPath: "world/new.dat", content: "new" });
		await panel.ok("file:write", { targetPath: "world/cache/big.bin", content: "cache-2" });
		await panel.ok("file:write", { targetPath: "notes.txt", content: "notes-2" });
		await panel.ok("backup:restore", { panelId: "test.saver", target: "w1", backupId: record.id });
		expect(fs.readFileSync(path.join(storage, "world", "level.dat"), "utf8")).toBe("original");
		expect(fs.existsSync(path.join(storage, "world", "new.dat"))).toBe(false);
		// what the backup left out, and what it never named, stay as they are
		expect(fs.readFileSync(path.join(storage, "world", "cache", "big.bin"), "utf8")).toBe("cache-2");
		expect(fs.readFileSync(path.join(storage, "notes.txt"), "utf8")).toBe("notes-2");
		expect(JSON.parse(fs.readFileSync(path.join(path.dirname(log), "settings.json"), "utf8"))).toEqual({ difficulty: "hard" });
		expect(lines(log).slice(3)).toEqual(["before-restore w1", "after-restore true"]);
		expect(lines(log).filter((l) => l === "start")).toHaveLength(1);
		expect(fs.readdirSync(path.join(dir, "backups", ".work"))).toEqual([]);

		// a backup made by a newer panel version is refused before files move
		const manifest = path.join(dir, "panels", "test.saver", "manifest.json");
		fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), version: "1.0.0" }));
		await panel.ok("file:write", { targetPath: "world/level.dat", content: "keep me" });
		expect((await panel.fail("backup:restore", { panelId: "test.saver", target: "w1", backupId: record.id })).code).toBe("CONFLICT");
		expect(fs.readFileSync(path.join(storage, "world", "level.dat"), "utf8")).toBe("keep me");
		await panel.close();
		await host.close();
	});

	test("in Spanish, a backup and its restore work the same and a refusal says why in Spanish", async () => {
		const dir = dataDir();
		const log = path.join(tempDir(), "hooks.log");
		await installPanelFiles(dir, { id: "test.saver", version: "1.2.3", service: hookedService(log, `{ paths: ["world"] }`) });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		await host.ok("system:language", { language: "es-419" });
		try {
			const panel = await daemon.panelRpc("test.saver");
			await readyService(host, "test.saver");
			await panel.ok("file:write", { targetPath: "world/level.dat", content: "original" });
			const refused = await panel.fail("backup:create", { panelId: "test.saver", target: "w1" });
			expect(refused).toMatchObject({ code: "CONFLICT", error: expect.stringContaining("No se eligió una ubicación") });
			await host.ok("backup:panel-location-set", { panelId: "test.saver", locationId: "local" });
			const record: BackupRecord = await panel.ok("backup:create", { panelId: "test.saver", target: "w1" });
			await panel.ok("file:write", { targetPath: "world/level.dat", content: "changed" });
			await panel.ok("backup:restore", { panelId: "test.saver", target: "w1", backupId: record.id });
			expect(fs.readFileSync(path.join(dir, "files", "test.saver", "world", "level.dat"), "utf8")).toBe("original");
			expect(lines(log)).toContain("after-restore true");
			await panel.close();
		} finally {
			setLanguage("en");
			await host.close();
		}
	});

	test("a folder outside the storage is backed up, its files are copied back where they were, and it is never restored over", async () => {
		const dir = dataDir();
		const root = tempDir();
		const photos = path.join(root, "photos");
		fs.mkdirSync(path.join(photos, "2026"), { recursive: true });
		fs.writeFileSync(path.join(photos, "2026", "a.jpg"), "a1");
		fs.writeFileSync(path.join(photos, "b.jpg"), "b1");
		const log = path.join(root, "hooks.log");
		await installPanelFiles(dir, { id: "test.folders", version: "1.0.0", service: hookedService(log, `{ root: target === "all" ? ${JSON.stringify(dir)} : target === "gone" ? ${JSON.stringify(path.join(root, "gone"))} : ${JSON.stringify(photos)}, paths: [""], name: "photos" }`) });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		await readyService(host, "test.folders");
		await host.ok("backup:panel-location-set", { panelId: "test.folders", locationId: "local" });
		const of = { panelId: "test.folders", target: "t" };
		const first: BackupRecord = await host.ok("backup:create", of);
		expect(first).toMatchObject({ root: photos, paths: [""], name: "photos", needs: [] });
		fs.writeFileSync(path.join(photos, "b.jpg"), "b2 is longer");
		const second: BackupRecord = await host.ok("backup:create", of);
		expect(second.needs).toEqual([first.id]);

		expect((await host.fail("backup:restore", { ...of, backupId: first.id })).code).toBe("CONFLICT");
		expect(fs.readFileSync(path.join(photos, "b.jpg"), "utf8")).toBe("b2 is longer");
		// one file back over what is there, what the backup doesn't have kept
		fs.writeFileSync(path.join(photos, "2026", "mine.jpg"), "mine");
		expect((await host.ok("backup:copy", { ...of, backupId: first.id, into: photos, paths: ["b.jpg"], as: "files", exists: "replace" })).made).toEqual(["b.jpg"]);
		expect(fs.readFileSync(path.join(photos, "b.jpg"), "utf8")).toBe("b1");
		fs.rmSync(path.join(photos, "2026", "a.jpg"));
		await host.ok("backup:copy", { ...of, backupId: second.id, into: photos, as: "files", exists: "replace" });
		expect([fs.readFileSync(path.join(photos, "2026", "a.jpg"), "utf8"), fs.readFileSync(path.join(photos, "b.jpg"), "utf8"), fs.readFileSync(path.join(photos, "2026", "mine.jpg"), "utf8")]).toEqual(["a1", "b2 is longer", "mine"]);

		// the folder the backups themselves are in, and one that isn't there
		expect((await host.fail("backup:create", { ...of, target: "all" })).error).toContain("its own backups");
		expect((await host.fail("backup:create", { ...of, target: "gone" })).error).toContain("no folder");
	});

	test("backups of two targets of one panel take turns instead of refusing each other", async () => {
		const dir = dataDir();
		const log = path.join(tempDir(), "hooks.log");
		const gate = path.join(tempDir(), "gate");
		// the first target's beforeBackup holds until the test opens the gate
		const contents = `await (async () => {
			if (target === "t1") while (!fs.existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 20));
			return { paths: [target] };
		})()`;
		await installPanelFiles(dir, { id: "test.turns", service: hookedService(log, contents) });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		await readyService(host, "test.turns");
		for (const target of ["t1", "t2"]) await host.ok("file:write", { appId: "test.turns", targetPath: `${target}/a.txt`, content: target });
		await host.ok("backup:panel-location-set", { panelId: "test.turns", locationId: "local" });

		const first = host.call("backup:create", { panelId: "test.turns", target: "t1" });
		await waitFor("t1's beforeBackup", async () => lines(log).includes("before-backup t1"));
		const second = host.call("backup:create", { panelId: "test.turns", target: "t2" });
		await waitFor("t2's queued backup", async () => (await host.ok("backup:status", { panelId: "test.turns", target: "t2" })).progress !== null);
		expect((await host.ok("backup:status", { panelId: "test.turns", target: "t2" })).progress).toMatchObject({ kind: "create", step: "preparing" });
		expect(lines(log)).not.toContain("before-backup t2");

		fs.writeFileSync(gate, "");
		const [made1, made2] = await Promise.all([first, second]);
		expect([made1.error, made2.error]).toEqual([undefined, undefined]);
		expect([made1.result.target, made2.result.target]).toEqual(["t1", "t2"]);
		expect(lines(log).filter((l) => l.startsWith("before-backup"))).toEqual(["before-backup t1", "before-backup t2"]);
		await host.close();
	});

	test("a restore that can't be marked finished keeps its files, says so as a problem, and tells the panel once", async () => {
		const dir = dataDir();
		const log = path.join(tempDir(), "hooks.log");
		const work = path.join(dir, "backups", ".work");
		const note = (what: string) => `fs.appendFileSync(${JSON.stringify(log)}, ${what} + "\\n")`;
		// its afterRestore leaves the swap folder read-only, so the journal in it can't be deleted
		const service = serviceSource({
			calls: PING,
			extra: `import * as fs from "node:fs";\nimport * as path from "node:path";`,
			options: `
				beforeBackup: async () => ({ paths: ["state.txt"] }),
				afterRestore: async (_ctx, ended) => {
					${note('"after-restore " + ended.ok')};
					for (const name of fs.readdirSync(${JSON.stringify(work)})) if (name.startsWith("restore-")) fs.chmodSync(path.join(${JSON.stringify(work)}, name), 0o555);
				},`,
		});
		await installPanelFiles(dir, { id: "test.unfinished", service });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		await readyService(host, "test.unfinished");
		await host.ok("file:write", { appId: "test.unfinished", targetPath: "state.txt", content: "old" });
		await host.ok("backup:panel-location-set", { panelId: "test.unfinished", locationId: "local" });
		const record: BackupRecord = await host.ok("backup:create", { panelId: "test.unfinished" });
		await host.ok("file:write", { appId: "test.unfinished", targetPath: "state.txt", content: "current" });

		try {
			expect((await host.ok("backup:restore", { panelId: "test.unfinished", backupId: record.id })).id).toBe(record.id);
			expect(fs.readFileSync(path.join(dir, "files", "test.unfinished", "state.txt"), "utf8")).toBe("old");
			expect(lines(log)).toEqual(["after-restore true"]);
			const { problems } = await host.ok("problems:list", { panelId: "test.unfinished" });
			expect(problems).toEqual([expect.objectContaining({ key: "paperboard:unfinished-restore", message: expect.stringContaining("journal.json") })]);
		} finally {
			for (const name of fs.readdirSync(work)) fs.chmodSync(path.join(work, name), 0o755);
		}
		await host.close();
	});

	test("restored files the panel can't pick up from are put back, and it hears the failure", async () => {
		const dir = dataDir();
		const log = path.join(tempDir(), "hooks.log");
		const refuse = path.join(tempDir(), "refuse");
		await installPanelFiles(dir, { id: "test.fragile", service: hookedService(log, `{ paths: [""], data: null }`, refuse) });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		await readyService(host, "test.fragile");
		await host.ok("file:write", { appId: "test.fragile", targetPath: "state.txt", content: "old" });
		await host.ok("backup:panel-location-set", { panelId: "test.fragile", locationId: "local" });
		const record = await host.ok("backup:create", { panelId: "test.fragile" });
		await host.ok("file:write", { appId: "test.fragile", targetPath: "state.txt", content: "current" });
		await host.ok("file:write", { appId: "test.fragile", targetPath: "added.txt", content: "added" });

		fs.writeFileSync(refuse, "");
		const failed = await host.call("backup:restore", { panelId: "test.fragile", backupId: record.id });
		expect(failed.error).toContain("put back");
		const storage = path.join(dir, "files", "test.fragile");
		expect(fs.readFileSync(path.join(storage, "state.txt"), "utf8")).toBe("current");
		expect(fs.readFileSync(path.join(storage, "added.txt"), "utf8")).toBe("added");
		expect(lines(log).slice(-3)).toEqual(["before-restore null", "after-restore true", "after-restore false"]);
		expect(fs.readdirSync(path.join(dir, "backups", ".work"))).toEqual([]);
		await host.close();
	});

	test("a refused, failed or malformed backup lets the panel carry on, and keeps nothing", async () => {
		const dir = dataDir();
		const cases: Array<[string, string, string]> = [
			["test.busy", "(() => { throw new Error('world is busy'); })()", "world is busy"],
			["test.missing", `{ paths: ["nowhere"] }`, "nothing there"],
			["test.escape", `{ paths: ["../other"] }`, "not a path"],
			["test.nested", `{ paths: ["a", "a/b"] }`, "inside"],
			["test.empty", `{ paths: [] }`, "no files"],
		];
		const logs = new Map<string, string>();
		for (const [id, contents] of cases) {
			const log = path.join(tempDir(), "hooks.log");
			logs.set(id, log);
			await installPanelFiles(dir, { id, service: hookedService(log, contents) });
		}
		await installPanelFiles(dir, { id: "test.nohooks", service: serviceSource({ calls: PING }) });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		for (const id of [...logs.keys(), "test.nohooks"]) {
			await readyService(host, id);
			await host.ok("backup:panel-location-set", { panelId: id, locationId: "local" });
		}
		for (const [id, , why] of cases) {
			expect({ id, error: (await host.call("backup:create", { panelId: id })).error }).toEqual({ id, error: expect.stringContaining(why) });
			expect((await host.ok("backup:list", { panelId: id })).backups).toEqual([]);
		}
		// a copy that failed after the panel got ready is told to it
		expect(lines(logs.get("test.missing")!).at(-1)).toContain('"ok":false');
		expect((await host.fail("backup:create", { panelId: "test.nohooks" })).error).toContain("no beforeBackup");
		expect((await host.fail("backup:restore", { panelId: "test.nohooks", backupId: newBackupId() })).error).toContain("no afterRestore");
		expect(fs.readdirSync(path.join(dir, "backups", ".work"))).toEqual([]);
		await host.close();
	});

	test("a block in the panel's own service backs it up and restores it while the service keeps answering", async () => {
		const dir = dataDir();
		await installPanelFiles(dir, {
			id: "test.blocksave",
			service: serviceSource({
				extra: `import { backupApi, blocksApi } from ${JSON.stringify(PAPERAPI)};`,
				calls: PING,
				options: `onInit: () => blocksApi.panel("test.blocksave").register({ commands: [
					{ id: "save", name: "Save", run: () => backupApi.create("test.blocksave", { label: "from block" }) },
					{ id: "put-back", name: "Put Back", inputs: { id: { type: "text", name: "Backup ID" } }, run: ({ id }) => backupApi.restore("test.blocksave", id) },
				] }),
				beforeBackup: async () => ({ paths: [""] }),
				afterRestore: async () => {},`,
			}),
		});
		const crane = await startCrane({ dataDir: dir });
		try {
			const host = await crane.rpc();
			await readyService(host, "test.blocksave");
			await host.ok("file:write", { appId: "test.blocksave", targetPath: "data.txt", content: "saved" });
			await host.ok("backup:panel-location-set", { panelId: "test.blocksave", locationId: "local" });
			const block = (entry: string, inputs: Record<string, unknown> = {}) =>
				host.ok("blocks:call", { panelId: "test.blocksave", entry, request: { inputs } }, 70_000);

			await block("command.save");
			const [made] = (await host.ok("backup:list", { panelId: "test.blocksave" })).backups;
			expect(made).toMatchObject({ panelId: "test.blocksave", target: null, label: "from block" });
			await host.ok("file:write", { appId: "test.blocksave", targetPath: "data.txt", content: "changed" });
			await block("command.put-back", { id: made.id });
			expect(fs.readFileSync(path.join(dir, "files", "test.blocksave", "data.txt"), "utf8")).toBe("saved");
			expect((await host.call("blocks:call", serviceCall("test.blocksave", "ping"))).result).toBeTruthy();
			await host.close();
		} finally {
			await crane.stop();
			await killWorkloads(dir);
		}
	});
});

describe("backup archives and restores never reach past the panel's files", () => {
	const archiveOf = (members: Parameters<typeof tarGz>[0]) => {
		const file = path.join(tempDir(), "backup.pbbackup");
		fs.writeFileSync(file, tarGz(members));
		return file;
	};

	test("members outside files/ and data.json, links, and archives over the entry budget are refused with staging left empty", async () => {
		const data = { name: "data.json", content: "null" };
		const cases = [
			[data, { name: "files/ok.txt", content: "ok" }, { name: "configs/test.other.json", content: "{}" }],
			[data, { name: "../escape.txt", content: "x" }],
			[data, { name: "files/link", type: "symlink" as const, target: "../../local/secrets.json" }],
			[data, ...Array.from({ length: 100_001 }, (_, i) => ({ name: `files/f${i}`, content: "" }))],
			[{ name: "files/ok.txt", content: "no data.json" }],
		];
		for (const members of cases) {
			const staging = tempDir();
			await expect(extractOldArchive(archiveOf(members), staging)).rejects.toThrow();
			if (members[0] === data) expect(listTree(staging)).toEqual([]);
		}
	});

	test("a restore a crash interrupted is rolled back at the next start, keeping what the backup left out", async () => {
		const storage = tempDir();
		const work = tempDir();
		fs.mkdirSync(path.join(storage, "servers", "x", "install"), { recursive: true });
		fs.writeFileSync(path.join(storage, "servers", "x", "world.dat"), "live");
		fs.writeFileSync(path.join(storage, "servers", "x", "install", "game.bin"), "game");
		const staged = tempDir();
		fs.mkdirSync(path.join(staged, "servers", "x"), { recursive: true });
		fs.writeFileSync(path.join(staged, "servers", "x", "world.dat"), "backup");
		fs.writeFileSync(path.join(work, "leftover.pbbackup"), "x");

		fs.mkdirSync(path.join(staged, "notes"), { recursive: true });
		fs.writeFileSync(path.join(staged, "notes", "new.txt"), "only in the backup");

		swapIn(work, "test.crash", storage, staged, { paths: ["servers/x", "notes"], exclude: ["servers/x/install"] });
		expect(fs.readFileSync(path.join(storage, "servers", "x", "world.dat"), "utf8")).toBe("backup");
		expect(fs.readFileSync(path.join(storage, "servers", "x", "install", "game.bin"), "utf8")).toBe("game");
		expect(fs.existsSync(path.join(storage, "notes", "new.txt"))).toBe(true);
		// the daemon died here, before afterRestore and the commit
		expect(recoverRestores(work, () => storage)).toEqual([]);
		expect(fs.readFileSync(path.join(storage, "servers", "x", "world.dat"), "utf8")).toBe("live");
		expect(fs.readFileSync(path.join(storage, "servers", "x", "install", "game.bin"), "utf8")).toBe("game");
		// a path the storage didn't have goes again
		expect(fs.existsSync(path.join(storage, "notes"))).toBe(false);
		expect(fs.readdirSync(work)).toEqual([]);
	});

	test("once a restore is committed, a crash in its cleanup keeps the restored files", async () => {
		const storage = tempDir();
		const work = tempDir();
		fs.mkdirSync(path.join(storage, "world"), { recursive: true });
		fs.writeFileSync(path.join(storage, "world", "level.dat"), "live");
		const staged = tempDir();
		fs.mkdirSync(path.join(staged, "world"), { recursive: true });
		fs.writeFileSync(path.join(staged, "world", "level.dat"), "backup");

		const swap = swapIn(work, "test.commit", storage, staged, { paths: ["world"], exclude: [] });
		swap.commit();
		// the daemon died here, before the parked originals were cleared
		const [ended] = fs.readdirSync(work);
		expect(fs.readFileSync(path.join(work, ended!, "parked", "world", "level.dat"), "utf8")).toBe("live");
		expect(recoverRestores(work, () => storage)).toEqual([]);
		expect(fs.readFileSync(path.join(storage, "world", "level.dat"), "utf8")).toBe("backup");
		expect(fs.readdirSync(work)).toEqual([]);
	});

	test("a whole-storage restore never moves what it leaves out, and rolls back without it", async () => {
		const storage = tempDir();
		const work = tempDir();
		fs.mkdirSync(path.join(storage, "servers", "other"), { recursive: true });
		fs.writeFileSync(path.join(storage, "servers", "other", "world.dat"), "running sibling");
		fs.writeFileSync(path.join(storage, "level.dat"), "live");
		const staged = tempDir();
		fs.writeFileSync(path.join(staged, "level.dat"), "backup");
		const sibling = fs.statSync(path.join(storage, "servers")).ino;

		const swap = swapIn(work, "test.whole", storage, staged, { paths: [""], exclude: ["servers"] });
		expect(fs.statSync(path.join(storage, "servers")).ino).toBe(sibling);
		expect(fs.readFileSync(path.join(storage, "level.dat"), "utf8")).toBe("backup");
		swap.rollback();
		expect(fs.statSync(path.join(storage, "servers")).ino).toBe(sibling);
		expect(fs.readFileSync(path.join(storage, "level.dat"), "utf8")).toBe("live");
		expect(fs.readFileSync(path.join(storage, "servers", "other", "world.dat"), "utf8")).toBe("running sibling");
	});

	test("what a backup left out never comes from its archive, even where the storage had nothing", async () => {
		const storage = tempDir();
		const work = tempDir();
		fs.mkdirSync(path.join(storage, "servers", "x"), { recursive: true });
		fs.writeFileSync(path.join(storage, "servers", "x", "world.dat"), "live");
		const staged = tempDir();
		fs.mkdirSync(path.join(staged, "servers", "x", "install"), { recursive: true });
		fs.writeFileSync(path.join(staged, "servers", "x", "world.dat"), "backup");
		fs.writeFileSync(path.join(staged, "servers", "x", "install", "planted.bin"), "not from this storage");

		const swap = swapIn(work, "test.planted", storage, staged, { paths: ["servers/x"], exclude: ["servers/x/install"] });
		expect(fs.readFileSync(path.join(storage, "servers", "x", "world.dat"), "utf8")).toBe("backup");
		expect(fs.existsSync(path.join(storage, "servers", "x", "install"))).toBe(false);
		swap.commit();
		await swap.clear();
		expect(fs.readdirSync(work)).toEqual([]);
	});

	test("a restore whose journal can't be deleted keeps the backup's files and names the journal", () => {
		const storage = tempDir();
		const work = tempDir();
		fs.writeFileSync(path.join(storage, "a.txt"), "live");
		const staged = tempDir();
		fs.writeFileSync(path.join(staged, "a.txt"), "backup");
		const swap = swapIn(work, "test.stuck", storage, staged, { paths: ["a.txt"], exclude: [] });
		const [dir] = fs.readdirSync(work);
		fs.chmodSync(path.join(work, dir!), 0o555);
		try {
			expect(() => swap.commit()).toThrow(path.join(work, dir!, "journal.json"));
		} finally {
			fs.chmodSync(path.join(work, dir!), 0o755);
		}
		expect(fs.readFileSync(path.join(storage, "a.txt"), "utf8")).toBe("backup");
	});

	test("a rollback whose swap folder can't be deleted still puts the files back, and no later start undoes it again", () => {
		const storage = tempDir();
		const work = tempDir();
		fs.writeFileSync(path.join(storage, "a.txt"), "live");
		const staged = tempDir();
		fs.writeFileSync(path.join(staged, "a.txt"), "backup");
		const swap = swapIn(work, "test.busy", storage, staged, { paths: ["a.txt"], exclude: [] });
		const [dir] = fs.readdirSync(work);
		// something in the swap folder that won't go, as an open file on Windows wouldn't
		const busy = path.join(work, dir!, "busy");
		fs.mkdirSync(path.join(busy, "inner"), { recursive: true });
		fs.writeFileSync(path.join(busy, "inner", "x"), "x");
		fs.chmodSync(busy, 0o555);
		try {
			swap.rollback();
			expect(fs.readFileSync(path.join(storage, "a.txt"), "utf8")).toBe("live");
			expect(fs.existsSync(path.join(work, dir!, "journal.json"))).toBe(false);
			fs.writeFileSync(path.join(storage, "a.txt"), "changed after");
			expect(recoverRestores(work, () => storage)).toEqual([]);
			expect(fs.readFileSync(path.join(storage, "a.txt"), "utf8")).toBe("changed after");
		} finally {
			fs.chmodSync(busy, 0o755);
		}
	});

	test("each interrupted restore is recovered on its own, and one that can't be is named, not thrown", async () => {
		const work = tempDir();
		const good = tempDir();
		fs.writeFileSync(path.join(good, "a.txt"), "live");
		const staged = tempDir();
		fs.writeFileSync(path.join(staged, "a.txt"), "backup");
		swapIn(work, "test.good", good, staged, { paths: ["a.txt"], exclude: [] });
		// a second swap whose journal names a panel whose storage can't be reached
		fs.mkdirSync(path.join(work, "restore-broken", "parked"), { recursive: true });
		fs.writeFileSync(path.join(work, "restore-broken", "parked", "b.txt"), "original");
		fs.writeFileSync(path.join(work, "restore-broken", "journal.json"), JSON.stringify({ panelId: "test.broken", units: [{ path: "b.txt", existed: true }], exclude: [] }));
		fs.mkdirSync(path.join(work, "restore-unreadable"));
		fs.writeFileSync(path.join(work, "restore-unreadable", "journal.json"), "{damaged");
		// a journal that can't be read at all is named the same way
		fs.mkdirSync(path.join(work, "restore-locked", "journal.json"), { recursive: true });
		// a leftover that can't be deleted doesn't stop the swaps after it
		const stuck = path.join(work, "aaa-leftover");
		fs.mkdirSync(path.join(stuck, "inner"), { recursive: true });
		fs.writeFileSync(path.join(stuck, "inner", "x"), "x");
		fs.chmodSync(stuck, 0o555);

		const failed = recoverRestores(work, (panelId) => {
			if (panelId === "test.broken") throw new Error("no storage for test.broken");
			return good;
		});
		fs.chmodSync(stuck, 0o755);
		expect(failed.map((f) => [f.panelId, f.error])).toEqual(expect.arrayContaining([["test.broken", "no storage for test.broken"], [null, expect.any(String)]]));
		expect(failed).toHaveLength(3);
		expect(failed.filter((f) => f.panelId === null)).toHaveLength(2);
		expect(fs.readFileSync(path.join(good, "a.txt"), "utf8")).toBe("live");
		// what could not be undone is kept where the problem says
		expect(fs.readFileSync(path.join(work, "restore-broken", "parked", "b.txt"), "utf8")).toBe("original");
	});

	test("paths and excludes that a swap can't keep apart are refused, from a panel and from a store's record", () => {
		const refused: Array<[string[], string[]]> = [
			[["a", "a"], []],
			[["a", "a/b"], []],
			[["", "a"], []],
			[["s"], ["s/a/b", "s/a"]],
			[["s"], [""]],
			[["s"], ["s"]],
			[["s"], ["t/x"]],
		];
		for (const [paths, exclude] of refused) {
			expect({ paths, exclude, refused: backupPathsProblem(paths, exclude) !== null }).toEqual({ paths, exclude, refused: true });
			expect(() => backupContents({ paths, exclude })).toThrow();
			const record = { format: 2, id: newBackupId(), panelId: "test.paths", target: null, createdAt: new Date().toISOString(), size: 1, sha256: "a".repeat(64), panelVersion: null, label: null, paths, exclude };
			expect(parseBackupRecord(record)).toBeNull();
		}
		expect(backupPathsProblem([""], ["servers", "cache/tmp"])).toBeNull();
		expect(backupPathsProblem(["servers/a"], ["servers/a/install"])).toBeNull();
	});
});

describe("backup stores", () => {
	const s3 = fakeS3("bucket");
	const drive = fakeDrive();
	const oneDrive = fakeOneDrive();
	const dropbox = fakeDropbox();
	for (const { accounts } of [drive, oneDrive, dropbox]) {
		accounts.set("refresh-alice", "alice");
		accounts.set("refresh-bob", "bob");
	}
	afterAll(async () => {
		for (const fake of [s3, drive, oneDrive, dropbox]) await fake.close();
	});

	test("SigV4 reproduces AWS's published example signature", () => {
		const authorization = signS3Request({
			method: "GET",
			url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
			headers: {
				host: "examplebucket.s3.amazonaws.com",
				range: "bytes=0-9",
				"x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
				"x-amz-date": "20130524T000000Z",
			},
			payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
			region: "us-east-1",
			accessKeyId: "AKIAIOSFODNN7EXAMPLE",
			secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
			amzDate: "20130524T000000Z",
		});
		expect(authorization).toBe(
			"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
		);
	});

	test("every kind of store checks, puts part of a file, lists by prefix, gets it byte-identical and removes", async () => {
		const driveStore = new DriveBackupStore("d-alice", { clientId: "client", folderId: "" }, { clientSecret: "secret", refreshToken: "refresh-alice" }, drive.endpoints);
		const folderId = await driveStore.createFolder();
		const kept: string[] = [];
		const stores = {
			local: new LocalBackupStore(path.join(tempDir(), "panels")),
			s3: new S3BackupStore({ endpoint: s3.url, region: "us-east-1", bucket: "bucket", prefix: "pb", accessKeyId: "AKID", pathStyle: true }, { secretAccessKey: "s3cret" }),
			drive: new DriveBackupStore("d-alice", { clientId: "client", folderId }, { clientSecret: "secret", refreshToken: "refresh-alice" }, drive.endpoints),
			// uploads in pieces of 4 bytes
			onedrive: new OneDriveBackupStore("d-one", { clientId: "client", driveId: "drive-alice" }, { refreshToken: "refresh-alice", onRefreshToken: (token) => kept.push(token) }, oneDrive.endpoints, 4),
			dropbox: new DropboxBackupStore("d-box", { clientId: "client", accountId: "dbid:alice" }, { refreshToken: "refresh-alice" }, dropbox.endpoints, 4),
		};
		const source = path.join(tempDir(), "source");
		fs.writeFileSync(source, "0123456789");
		for (const [kind, store] of Object.entries(stores)) {
			await store.check();
			expect({ kind, empty: await store.list("") }).toEqual({ kind, empty: [] });
			await store.put("test.cloud/alpha/a.bin", { path: source, start: 2, size: 5 });
			await store.put("test.cloud/_panel/b.bin", { path: source, start: 0, size: 10 });
			await store.put("test.cloud/alpha/empty.bin", { path: source, start: 0, size: 0 });
			if (kind === "dropbox") expect([...dropbox.files.get("alice")!.keys()].every((name) => name.startsWith("Paperboard Backups/test.cloud/"))).toBe(true);
			const listed = async (prefix: string) => (await store.list(prefix)).sort((a, b) => (a.name < b.name ? -1 : 1));
			expect({ kind, alpha: await listed("test.cloud/alpha/") }).toEqual({ kind, alpha: [{ name: "test.cloud/alpha/a.bin", size: 5 }, { name: "test.cloud/alpha/empty.bin", size: 0 }] });
			expect((await listed("")).map((f) => f.name)).toEqual(["test.cloud/_panel/b.bin", "test.cloud/alpha/a.bin", "test.cloud/alpha/empty.bin"]);
			const back = path.join(tempDir(), "back");
			await store.get("test.cloud/alpha/a.bin", back, 5);
			expect(fs.readFileSync(back, "utf8")).toBe("23456");
			// never past what the caller expects, and never over a file that is there
			await expect(store.get("test.cloud/_panel/b.bin", path.join(tempDir(), "large"), 9)).rejects.toThrow("larger than 9 bytes");
			await expect(store.get("test.cloud/alpha/a.bin", back, 5)).rejects.toThrow();
			await expect(store.get("test.cloud/alpha/none.bin", path.join(tempDir(), "none"), 5)).rejects.toThrow();
			for (const name of ["test.cloud/alpha/a.bin", "test.cloud/alpha/a.bin", "test.cloud/_panel/b.bin", "test.cloud/alpha/empty.bin"]) await store.remove(name);
			expect(await store.list("")).toEqual([]);
		}
		expect(kept).toEqual(["refresh-alice+"]);
		expect([await stores.onedrive.available(), await stores.dropbox.available()]).toEqual([999, 999]);
		// told to slow down, they wait and go on
		for (const [fake, store] of [[oneDrive, stores.onedrive], [dropbox, stores.dropbox]] as const) {
			fake.busy = 2;
			expect(await store.list("")).toEqual([]);
			expect(fake.busy).toBe(0);
		}
		expect(s3.requests.every((r) => r.authorization?.startsWith("AWS4-HMAC-SHA256 Credential=AKID/"))).toBe(true);
	});

	test("OneDrive and Dropbox locations keep what signs in to them in the vault, and only their own account signs in again", async () => {
		const dir = dataDir();
		const engine = new PaperCraneEngine(dir);
		const { locations } = new BackupService(engine, { onedrive: oneDrive.endpoints, dropbox: dropbox.endpoints });
		locations.usePeers(peersAlone());
		for (const [kind, fake] of [["onedrive", oneDrive], ["dropbox", dropbox]] as const) {
			const location = await locations.add({ kind, label: kind, clientId: "client", refreshToken: "refresh-alice" });
			const vaulted = () => engine.getSecret(`${location.id}.refresh-token`, "shell-backups").value;
			// Microsoft's is a new one each time it is used
			expect(vaulted()).toBe(kind === "onedrive" ? "refresh-alice+" : "refresh-alice");
			expect(fs.readFileSync(path.join(dir, "backups", "destinations.json"), "utf8")).not.toContain("refresh-alice");
			fake.accounts.set("again", "alice");
			expect((await locations.reconnect(location.id, { clientId: "client", refreshToken: "again" })).id).toBe(location.id);
			expect(vaulted()).toBe(kind === "onedrive" ? "again+" : "again");
			await expect(locations.reconnect(location.id, { clientId: "client", refreshToken: "refresh-bob" })).rejects.toThrow("another");
			await expect(locations.reconnect(location.id, { clientId: "client", refreshToken: "nobody's" })).rejects.toThrow("refused the saved sign-in");
			expect(vaulted()).toBe(kind === "onedrive" ? "again+" : "again");
			await locations.remove(location.id);
			expect(engine.getSecret(`${location.id}.refresh-token`, "shell-backups").found).toBe(false);
		}
	});

	test("reconnecting Drive keeps the location, folder and backups, and a different account is refused", async () => {
		const dir = dataDir();
		await installPanelFiles(dir, { id: "test.cloud" });
		const engine = new PaperCraneEngine(dir);
		const { locations } = new BackupService(engine, { gdrive: drive.endpoints });
		locations.usePeers(peersAlone());
		const location = await locations.add({ kind: "gdrive", label: "Drive", clientId: "client", clientSecret: "secret", refreshToken: "refresh-alice" });
		await locations.setForPanel("test.cloud", null, location.id);
		const { record, file } = oldBackup("test.cloud", null);
		seedDrive(drive, [...drive.files.values()].at(-1)!.id, "alice", record, file);
		const vaulted = () => engine.getSecret(`${location.id}.refresh-token`, "shell-backups").value;

		drive.accounts.set("refresh-alice-2", "alice");
		const again = await locations.reconnect(location.id, { clientId: "client", clientSecret: "secret", refreshToken: "refresh-alice-2" });
		expect(again.id).toBe(location.id);
		expect(vaulted()).toBe("refresh-alice-2");
		expect((await listBackups(await locations.shelfFor("test.cloud", null), "test.cloud", null)).map((r) => r.id)).toEqual([record.id]);

		await expect(locations.reconnect(location.id, { clientId: "client", clientSecret: "secret", refreshToken: "refresh-bob" })).rejects.toThrow();
		expect(vaulted()).toBe("refresh-alice-2");
		expect(locations.list().filter((l) => l.kind === "gdrive").map((l) => l.id)).toEqual([location.id]);
	});
});

// Unreadable backup metadata fails loudly and is never overwritten.
describe("unreadable backup metadata", () => {
	test("a corrupt record makes list throw for local, S3 and Drive stores", async () => {
		const s3 = fakeS3("bucket");
		const drive = fakeDrive();
		drive.accounts.set("refresh", "alice");
		try {
			const id = newBackupId();
			const root = path.join(tempDir(), "panels");
			fs.mkdirSync(path.join(root, "test.bad", "_panel"), { recursive: true });
			fs.writeFileSync(path.join(root, "test.bad", "_panel", `${id}.json`), "{not a record");
			fs.writeFileSync(path.join(root, "test.bad", "_panel", `${id}.pbbackup`), "x");
			await expect(listBackups(shelfOf(new LocalBackupStore(root)), "test.bad", null)).rejects.toThrow("could not be read");

			s3.objects.set(`test.bad/_panel/${id}.pbbackup`, Buffer.from("x"));
			s3.objects.set(`test.bad/_panel/${id}.json`, Buffer.from("{not a record"));
			const s3Store = new S3BackupStore({ endpoint: s3.url, region: "us-east-1", bucket: "bucket", prefix: "", accessKeyId: "AKID", pathStyle: true }, { secretAccessKey: "k" });
			await expect(listBackups(shelfOf(s3Store), "test.bad", null)).rejects.toThrow("could not be read");

			const store = new DriveBackupStore("d-bad", { clientId: "c", folderId: "" }, { clientSecret: "s", refreshToken: "refresh" }, drive.endpoints);
			const folderId = await store.createFolder();
			const { record, file } = oldBackup("test.bad", null);
			seedDrive(drive, folderId, "alice", record, file);
			[...drive.files.values()].at(-1)!.description = "{not a record";
			const listed = new DriveBackupStore("d-bad", { clientId: "c", folderId }, { clientSecret: "s", refreshToken: "refresh" }, drive.endpoints);
			await expect(listBackups(shelfOf(listed), "test.bad", null)).rejects.toThrow("could not be read");
		} finally {
			await s3.close();
			await drive.close();
		}
	});

	test("an unreadable destinations.json refuses listing and changes until recovered, and keeps its bytes", async () => {
		const dir = dataDir();
		await installPanelFiles(dir, { id: "test.meta" });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		const file = path.join(dir, "backups", "destinations.json");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{damaged");
		expect((await host.call("backup:locations")).error).toBeTruthy();
		expect((await host.call("backup:panel-location-set", { panelId: "test.meta", locationId: "local" })).error).toBeTruthy();
		expect(fs.readFileSync(file, "utf8")).toBe("{damaged");
		expect((await host.ok("backup:locations-problem")).problem).toBeTruthy();
		const { keptAs } = await host.ok("backup:locations-recover");
		expect(fs.readFileSync(path.join(path.dirname(file), keptAs), "utf8")).toBe("{damaged");
		expect((await host.ok("backup:locations")).locations.map((l: { id: string }) => l.id)).toEqual(["local"]);
		await host.close();
	});

	test("S3 validation errors are human-readable instead of raw schema messages", async () => {
		const service = new BackupService(new PaperCraneEngine(dataDir()));
		const valid = {
			kind: "s3" as const,
			label: "Offsite",
			endpoint: "https://s3.us-east-1.amazonaws.com",
			region: "us-east-1",
			bucket: "my-backups",
			prefix: "",
			accessKeyId: "AKIAEXAMPLE",
			secretAccessKey: "secret",
			pathStyle: false,
		};
		await expect(service.locations.add({ ...valid, label: "" })).rejects.toThrow("Name is required.");
		await expect(service.locations.add({ ...valid, endpoint: "" })).rejects.toThrow("S3 endpoint is required.");
		await expect(service.locations.add({ ...valid, region: "" })).rejects.toThrow("Region is required.");
		await expect(service.locations.add({ ...valid, bucket: "" })).rejects.toThrow("Bucket name is required.");
		await expect(service.locations.add({ ...valid, bucket: "a".repeat(64) })).rejects.toThrow("Bucket name must be at most 63 characters.");
		await expect(service.locations.add({ ...valid, accessKeyId: "" })).rejects.toThrow("Access key ID is required.");
		await expect(service.locations.add({ ...valid, secretAccessKey: "" })).rejects.toThrow("Secret access key is required.");
	});
});
