// Backups across paired computers: the locations they share, one kept on
// another computer, and a computer's backups put back on another.
import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PaperCraneEngine } from "daemon/engine/index";
import { computerId, printOf } from "daemon/peers/computerLine";
import { readTlsCert } from "daemon/security/tlsIdentity";
import { fakeS3 } from "testkit/cloud";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, restoreEnv, tempDir } from "testkit/fs";
import { installPanelFiles, serviceCall, serviceSource } from "testkit/panels";
import type { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";

setDefaultTimeout(TEST_TIMEOUT_MS);

const PANEL = "test.worlds";
/** what the computer's vault has for a location, read by itself */
const vaulted = (dir: string, id: string) => new PaperCraneEngine(dir).getSecret(`${id}.secret-key`, "shell-backups").value ?? null;
const idOf = (dir: string) => computerId(printOf(readTlsCert(path.join(dir, "local"))!));

// backs each target's folder up; a backup of another target goes into the one it is restored to
const service = serviceSource({
	calls: "{ ping: async () => 'pong' }",
	options: `
		beforeBackup: async (_ctx, { target }) => ({ paths: ["worlds/" + target], exclude: ["worlds/" + target + "/cache"], data: { name: target }, name: "World " + target }),
		beforeRestore: async (_ctx, { target, backup }) => ({ paths: { [backup.paths[0]]: "worlds/" + target } }),
		afterRestore: async () => {},`,
});

let appDir: string | undefined;
const pools: ConnectionPool[] = [];
const cranes: CraneProcess[] = [];
const ends: Array<() => Promise<void> | void> = [];
beforeAll(() => { appDir = process.env.PAPERBOARD_DIR; });
afterAll(() => restoreEnv("PAPERBOARD_DIR", appDir));
afterEach(async () => {
	for (const end of ends.splice(0).reverse()) await end();
	for (const pool of pools.splice(0)) pool.dispose();
	for (const crane of cranes.splice(0)) await crane.stop();
});

async function computer(dir: string, port?: number) {
	const crane = await startCrane({ dataDir: dir, host: "0.0.0.0", ...(port ? { port } : {}) });
	cranes.push(crane);
	const rpc = await crane.rpc();
	ends.push(() => rpc.close());
	await waitFor("the panel's service", async () => !(await rpc.call("blocks:call", serviceCall(PANEL, "ping"))).error);
	return { crane, rpc, dir, id: idOf(dir) };
}

/** two computers with the panel, paired through the app's own */
async function two() {
	const dirs = [dataDir(), dataDir()];
	for (const dir of dirs) await installPanelFiles(dir, { id: PANEL, version: "1.0.0", service });
	const one = await computer(dirs[0]!);
	const other = await computer(dirs[1]!);
	const app = dataDir();
	// the app's own computer has it too, so nothing is fetched
	await installPanelFiles(app, { id: PANEL, version: "1.0.0", service });
	process.env.PAPERBOARD_DIR = app;
	const pool = new ConnectionPool();
	pools.push(pool);
	await pool.init();
	for (const { crane, rpc } of [one, other]) {
		const { code } = await rpc.ok("system:pairing-start");
		await pool.pairComputer("127.0.0.1", crane.port, code);
	}
	for (const { rpc } of [one, other]) await waitFor("the computers to know each other", async () => (await rpc.ok("peer:list")).peers.filter((p: { state: string }) => p.state === "paired").length === 2);
	return { one, other };
}

const write = (rpc: Rpc, target: string, name: string, content: string) => rpc.ok("file:write", { appId: PANEL, targetPath: `worlds/${target}/${name}`, content });
const readWorld = (dir: string, target: string, name: string) => fs.readFileSync(path.join(dir, "files", PANEL, "worlds", target, name), "utf8");
const locationIds = async (rpc: Rpc) => (await rpc.ok("backup:locations")).locations.map((l: { id: string }) => l.id);

test("a computer's backups are kept on another, only what changed, and restore onto a third target there when the first is gone", async () => {
	const { one, other } = await two();
	expect(await locationIds(one.rpc)).toContain(other.id);
	await write(one.rpc, "w1", "level.dat", "first world");
	await write(one.rpc, "w1", "cache/tiles", "tiles");
	await one.rpc.ok("backup:panel-location-set", { panelId: PANEL, target: "w1", locationId: other.id });
	const first = await one.rpc.ok("backup:create", { panelId: PANEL, target: "w1" }, 60_000);
	await write(one.rpc, "w1", "mobs.dat", "mobs");
	const second = await one.rpc.ok("backup:create", { panelId: PANEL, target: "w1" }, 60_000);
	expect(second).toMatchObject({ needs: [first.id], added: 4, computer: { id: one.id }, name: "World w1" });
	expect(fs.readdirSync(path.join(other.dir, "backups", "panels", PANEL, "w1"))).toContain(`${second.id}.json`);

	await one.rpc.ok("backup:restore", { panelId: PANEL, target: "w1", backupId: first.id }, 60_000);
	expect(fs.existsSync(path.join(one.dir, "files", PANEL, "worlds", "w1", "mobs.dat"))).toBe(false);
	expect(readWorld(one.dir, "w1", "cache/tiles")).toBe("tiles");

	// the first is lost: its backups are still there, and none of them are the other's own
	await one.rpc.close();
	await one.crane.stop();
	expect((await other.rpc.ok("backup:everywhere", { panelId: PANEL }, 60_000)).locations.find((l: { location: { id: string } }) => l.location.id === one.id).error).toContain("can't be reached");
	const own = (await other.rpc.ok("backup:everywhere", {}, 60_000)).locations.find((l: { location: { id: string } }) => l.location.id === "local");
	expect(own.backups.map((b: { id: string }) => b.id)).toEqual([second.id, first.id]);
	expect(own.backups[0].computer.id).toBe(one.id);
	await other.rpc.ok("backup:panel-location-set", { panelId: PANEL, locationId: "local" });
	expect((await other.rpc.ok("backup:list", { panelId: PANEL, target: "w1" })).backups).toEqual([]);

	const at = { panelId: PANEL, target: "w1", backupId: second.id, locationId: "local" };
	const inside = await other.rpc.ok("backup:contents", { ...at, folder: "worlds/w1" });
	expect(inside.entries.map((e: { name: string }) => e.name)).toEqual(["level.dat", "mobs.dat"]);
	expect(inside.data).toEqual({ name: "w1" });
	await write(other.rpc, "w9", "cache/tiles", "theirs");
	await other.rpc.ok("backup:restore", { panelId: PANEL, target: "w9", backupId: second.id, from: { target: "w1", locationId: "local" } }, 60_000);
	expect(readWorld(other.dir, "w9", "level.dat")).toBe("first world");
	expect(readWorld(other.dir, "w9", "mobs.dat")).toBe("mobs");
	// what the backup left out stays, in the place it has here
	expect(readWorld(other.dir, "w9", "cache/tiles")).toBe("theirs");

	const into = tempDir();
	expect((await other.rpc.ok("backup:copy", { ...at, into, paths: ["worlds/w1/level.dat"], as: "files", exists: "keep-both" }, 60_000)).made).toEqual(["level.dat"]);
	expect((await other.rpc.ok("backup:copy", { ...at, into, paths: ["worlds/w1/level.dat"], as: "files", exists: "keep-both" }, 60_000)).made).toEqual(["level 2.dat"]);
	expect((await other.rpc.ok("backup:copy", { ...at, into, as: "archive", exists: "keep-both", name: "World" }, 60_000)).made).toEqual(["World.tar.gz"]);
	expect((await other.rpc.fail("backup:copy", { ...at, into, paths: ["../../etc"], as: "files", exists: "keep-both" })).error).toContain("paths");
	await other.rpc.ok("backup:delete", at);
	await other.rpc.ok("backup:delete", { ...at, backupId: first.id });
	expect(fs.readdirSync(path.join(other.dir, "backups", "panels", PANEL, "w1"))).toEqual([]);
});

test("a location added on one computer works on the other with its secret, and is gone from both once removed", async () => {
	const s3 = fakeS3("bucket");
	ends.push(() => s3.close());
	const { one, other } = await two();
	const location = { kind: "s3", label: "Bucket", endpoint: s3.url, region: "us-east-1", bucket: "bucket", accessKeyId: "AKID", secretAccessKey: "s3cret", pathStyle: true };
	const { id } = await one.rpc.ok("backup:location-add", { location }, 60_000);
	await waitFor("the other to have it", async () => (await locationIds(other.rpc)).includes(id));
	// the list says where it is, never what signs in to it
	for (const { dir } of [one, other]) expect(fs.readFileSync(path.join(dir, "local", "shared.json"), "utf8")).not.toContain("s3cret");

	await other.rpc.ok("backup:panel-location-set", { panelId: PANEL, locationId: id });
	await write(other.rpc, "w2", "level.dat", "second world");
	const made = await other.rpc.ok("backup:create", { panelId: PANEL, target: "w2" }, 60_000);
	expect([...s3.objects.keys()].some((key) => key.endsWith(`${made.id}.json`))).toBe(true);
	// both hold what signs in to it, for when the other is off; nothing but a paired computer may ask
	await waitFor("its secret to be kept", async () => vaulted(other.dir, id) === "s3cret");
	expect((await other.rpc.fail("backup:location-secrets", { locationId: id })).code).toBe("FORBIDDEN");

	await other.rpc.ok("backup:location-remove", { locationId: id });
	await waitFor("it to be gone there", async () => !(await locationIds(one.rpc)).includes(id));
	await waitFor("its secret to be forgotten", async () => vaulted(one.dir, id) === null);
	expect((await other.rpc.fail("backup:create", { panelId: PANEL, target: "w2" })).error).toContain("No backup location");
	// what is there stays
	expect([...s3.objects.keys()].some((key) => key.endsWith(`${made.id}.json`))).toBe(true);
});

test("a location added before v0.5 joins the shared ones with its panels' choice, and its secret where it was", async () => {
	const dir = dataDir();
	await installPanelFiles(dir, { id: PANEL, version: "1.0.0", service });
	new PaperCraneEngine(dir).setSecret("d-0123456789ab.secret-key", "s3cret", "shell-backups");
	const file = path.join(dir, "backups", "destinations.json");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const s3 = { endpoint: "https://s3.example.com", region: "us-east-1", bucket: "bucket", prefix: "", accessKeyId: "AKID", pathStyle: false };
	fs.writeFileSync(file, JSON.stringify({ version: 1, destinations: [{ id: "d-0123456789ab", kind: "s3", label: "Old bucket", s3 }], panels: { [PANEL]: "d-0123456789ab" } }));
	const { rpc: again } = await computer(dir);
	await waitFor("it to be one of the shared ones", async () => (await locationIds(again)).includes("d-0123456789ab"));
	expect((await again.ok("backup:status", { panelId: PANEL, target: "w1" })).location).toMatchObject({ id: "d-0123456789ab", label: "Old bucket" });
	expect(vaulted(dir, "d-0123456789ab")).toBe("s3cret");
	expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({ destinations: [], panels: { [PANEL]: "d-0123456789ab" }, held: { "d-0123456789ab": "" } });
});
