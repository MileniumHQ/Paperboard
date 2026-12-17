// Paperboard's panels on every computer: the app's own (embedded) and two
// more (compiled), all asking one loopback registry.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, restoreEnv } from "testkit/fs";
import { installPanelFiles, serviceCall, serviceSource } from "testkit/panels";
import { FIXTURE_PUBLIC_KEY } from "testkit/release";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";
import { release, startOrigami } from "./support/origami";

setDefaultTimeout(TEST_TIMEOUT_MS);

const origami = startOrigami();
const env = { ORIGAMI_REGISTRY_URL: origami.url, PAPERBOARD_RELEASE_PUBLIC_KEY: FIXTURE_PUBLIC_KEY };
const has = (dir: string, id: string) => fs.existsSync(path.join(dir, "panels", id, "manifest.json"));
const keep = (dir: string, id: string) => {
	const file = path.join(dir, "files", id, "save.txt");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "kept");
	return file;
};

describe("the panels of every computer", () => {
	const before = { PAPERBOARD_DIR: process.env.PAPERBOARD_DIR, ORIGAMI_REGISTRY_URL: process.env.ORIGAMI_REGISTRY_URL, PAPERBOARD_RELEASE_PUBLIC_KEY: process.env.PAPERBOARD_RELEASE_PUBLIC_KEY };
	const pools: ConnectionPool[] = [];
	const cranes: CraneProcess[] = [];
	beforeAll(() => void Object.assign(process.env, env));
	afterAll(async () => {
		for (const [name, value] of Object.entries(before)) restoreEnv(name, value);
		await origami.close();
	});
	afterEach(async () => {
		for (const pool of pools.splice(0)) pool.dispose();
		for (const crane of cranes.splice(0)) await crane.stop();
	});

	const crane = async (dir: string) => {
		const started = await startCrane({ dataDir: dir, host: "0.0.0.0", env });
		cranes.push(started);
		return started;
	};
	const app = async (dir: string) => {
		process.env.PAPERBOARD_DIR = dir;
		const pool = new ConnectionPool();
		pools.push(pool);
		await pool.init();
		return pool;
	};
	const pair = async (pool: ConnectionPool, far: CraneProcess) => {
		const rpc = await far.rpc();
		const { code } = await rpc.ok("system:pairing-start");
		await rpc.close();
		return pool.pairComputer("127.0.0.1", far.port, code);
	};
	const on = async <T>(far: CraneProcess, action: string, params: Record<string, unknown> = {}): Promise<T> => {
		const rpc = await far.rpc();
		try { return await rpc.ok(action, params) as T; }
		finally { await rpc.close(); }
	};
	const missing = (far: CraneProcess) => on<{ missing: { id: string; error: string }[] }>(far, "panel:list").then((list) => list.missing);

	// Inventory: Data loss — a removed panel leaves every computer, and its data none.
	test("pairing gives each the others' panels; one added or removed is on all, one that was off included, and data stays", async () => {
		await release(origami, { id: "test.first", version: "1.0.0" });
		await release(origami, { id: "test.second", version: "1.0.0" });
		const [mine, one, two] = [dataDir(), dataDir(), dataDir()];
		const first = await crane(one);
		const second = await crane(two);
		await on(first, "panel:install", { panelId: "test.first" });
		const pool = await app(mine);
		await pair(pool, first);
		await pair(pool, second);
		await waitFor("the first panel on every computer", () => [mine, one, two].every((dir) => has(dir, "test.first")));

		await second.stop();
		const saved = [mine, one, two].map((dir) => keep(dir, "test.first"));
		await on(first, "panel:uninstall", { panelId: "test.first" });
		await on(first, "panel:install", { panelId: "test.second" });
		await waitFor("the change on the app's computer", () => !has(mine, "test.first") && has(mine, "test.second"));
		expect(has(two, "test.first")).toBe(true);
		// back on whatever port it gets: it asks the others itself, and tells them where it is
		await crane(two);
		await waitFor("it to catch up", () => !has(two, "test.first") && has(two, "test.second"));
		expect(saved.map((file) => fs.readFileSync(file, "utf8"))).toEqual(["kept", "kept", "kept"]);

		// added again, it's on all again
		await on(first, "panel:install", { panelId: "test.first" });
		await waitFor("it to be back", () => [mine, one, two].every((dir) => has(dir, "test.first")));
	});

	test("what one removed before they paired stays on the other, and is back on both", async () => {
		await release(origami, { id: "test.kept", version: "1.0.0" });
		const [mine, one, two] = [dataDir(), dataDir(), dataDir()];
		const first = await crane(one);
		await on(first, "panel:install", { panelId: "test.kept" });
		const pool = await app(mine);
		const paired = await pair(pool, first);
		await waitFor("it on both", () => has(mine, "test.kept"));
		await on(first, "panel:uninstall", { panelId: "test.kept" });
		await waitFor("it to go", () => !has(mine, "test.kept"));
		await pool.unpairComputer(paired.id);

		const second = await crane(two);
		await on(second, "panel:install", { panelId: "test.kept" });
		await pair(pool, second);
		await waitFor("it on both again", () => has(mine, "test.kept"));
		expect(has(two, "test.kept")).toBe(true);
	});

	test("a computer that can't get a panel says why, and one linked from a working tree is left alone", async () => {
		await release(origami, { id: "test.linked", version: "1.0.0" });
		const [mine, one] = [dataDir(), dataDir()];
		const tree = await installPanelFiles(dataDir(), { id: "test.linked" });
		fs.mkdirSync(path.join(mine, "panels"), { recursive: true });
		fs.symlinkSync(tree, path.join(mine, "panels", "test.linked"));
		const first = await crane(one);
		await on(first, "panel:install", { panelId: "test.linked" });
		await installPanelFiles(one, { id: "test.unpublished" });
		const pool = await app(mine);
		await pair(pool, first);
		const local = pool.getClient("local");
		await waitFor("it to say why", async () => {
			const { missing } = await local.call("panel:list", {});
			return missing?.length === 1 && missing[0]!.id === "test.unpublished" && /registry record unavailable/.test(missing[0]!.error);
		});
		expect(has(mine, "test.unpublished")).toBe(false);
		await on(first, "panel:uninstall", { panelId: "test.linked" });
		await on(first, "panel:uninstall", { panelId: "test.unpublished" });
		await waitFor("nothing to be missing", async () => (await local.call("panel:list", {})).missing?.length === 0);
		expect(fs.lstatSync(path.join(mine, "panels", "test.linked")).isSymbolicLink()).toBe(true);
	});

	test("a disabled panel starts nothing here, through a restart and an update, until it's enabled", async () => {
		const id = "test.resting";
		const service = serviceSource({ calls: `{ ping: async () => "up" }` });
		await release(origami, { id, version: "1.0.0", service });
		const dir = dataDir();
		const first = await crane(dir);
		await on(first, "panel:install", { panelId: id });
		expect((await on<{ result: unknown }>(first, "blocks:call", serviceCall(id, "ping"))).result).toBe("up");
		await on(first, "panel:setEnabled", { panelId: id, enabled: false });

		const resting = async (far: CraneProcess) => {
			expect(await on<{ running: number }>(far, "service:count")).toEqual({ running: 0 });
			const { panels } = await on<{ panels: { id: string; disabled?: boolean }[] }>(far, "panel:list");
			expect(panels.find((panel) => panel.id === id)?.disabled).toBe(true);
			const rpc = await far.rpc();
			expect((await rpc.fail("blocks:call", serviceCall(id, "ping"))).code).toBe("DISABLED");
			await rpc.close();
		};
		await resting(first);
		await first.stop();
		const again = await crane(dir);
		await resting(again);
		await release(origami, { id, version: "1.1.0", service });
		await on(again, "panel:install", { panelId: id });
		await resting(again);

		await on(again, "panel:setEnabled", { panelId: id, enabled: true });
		expect((await on<{ result: unknown }>(again, "blocks:call", serviceCall(id, "ping"))).result).toBe("up");
		const panel = await again.rpc();
		expect((await panel.fail("panel:setEnabled", { panelId: "test.nothing", enabled: false })).error).toContain("not installed");
		await panel.close();
	});

	test("a panel disabled here runs again once it's removed and added again", async () => {
		const id = "test.readded";
		const service = serviceSource({ calls: `{ ping: async () => "up" }` });
		await release(origami, { id, version: "1.0.0", service });
		const first = await crane(dataDir());
		await on(first, "panel:install", { panelId: id });
		await on(first, "panel:setEnabled", { panelId: id, enabled: false });
		await on(first, "panel:uninstall", { panelId: id });
		await on(first, "panel:install", { panelId: id });
		const { panels } = await on<{ panels: { id: string; disabled?: boolean }[] }>(first, "panel:list");
		expect(panels.find((panel) => panel.id === id)?.disabled).toBeUndefined();
		expect((await on<{ result: unknown }>(first, "blocks:call", serviceCall(id, "ping"))).result).toBe("up");
	});

	test("disabling a panel that runs something asks first", async () => {
		const id = "test.busy";
		const service = serviceSource({
			extra: `import { processApi } from ${JSON.stringify(path.resolve(import.meta.dir, "../../../../packages/paperapi/src/index.ts"))};`,
			calls: `{ go: async () => { await processApi.start({ id: "busy", command: process.platform === "win32" ? "ping" : "sleep", args: process.platform === "win32" ? ["-n", "600", "127.0.0.1"] : ["600"] }); return true; } }`,
		});
		await release(origami, { id, version: "1.0.0", service });
		const first = await crane(dataDir());
		await on(first, "panel:install", { panelId: id });
		await on(first, "blocks:call", serviceCall(id, "go"));
		const { held } = await on<{ held?: string[] }>(first, "panel:setEnabled", { panelId: id, enabled: false });
		expect(held).toHaveLength(1);
		expect(await on<{ running: boolean }>(first, "process:exists", { id: held![0] })).toMatchObject({ running: true });
		expect(await on<object>(first, "panel:setEnabled", { panelId: id, enabled: false, stop: true })).toEqual({});
		expect(await on<{ running: boolean }>(first, "process:exists", { id: held![0] })).toMatchObject({ running: false });
	});
});
