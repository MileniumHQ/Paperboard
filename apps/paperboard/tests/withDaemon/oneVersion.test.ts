// One version of each panel on every computer, and a Paperboard Server that
// keeps itself up to date: the app's own computer (embedded) and compiled
// cranes, all asking one loopback registry.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { PAPERCRANE_VERSION } from "daemon/system/discovery";
import { hostPlatformKey } from "daemon/packages/packageChecksum";
import { tarGz } from "testkit/archive";
import { craneBinary, newerCraneBinary, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, restoreEnv, tempDir } from "testkit/fs";
import { FIXTURE_PUBLIC_KEY, serve, sha256, signCrane } from "testkit/release";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";
import { release, startOrigami } from "./support/origami";

setDefaultTimeout(TEST_TIMEOUT_MS);

const origami = startOrigami();
const downloads = serve();
const env = { ORIGAMI_REGISTRY_URL: origami.url, PAPERBOARD_RELEASE_PUBLIC_KEY: FIXTURE_PUBLIC_KEY };
const versionIn = (dir: string, id: string): string | null => {
	const file = path.join(dir, "panels", id, "manifest.json");
	return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).version : null;
};

describe("one version everywhere", () => {
	const before = { PAPERBOARD_DIR: process.env.PAPERBOARD_DIR, ORIGAMI_REGISTRY_URL: process.env.ORIGAMI_REGISTRY_URL, PAPERBOARD_RELEASE_PUBLIC_KEY: process.env.PAPERBOARD_RELEASE_PUBLIC_KEY };
	const pools: ConnectionPool[] = [];
	const cranes: CraneProcess[] = [];
	beforeAll(() => void Object.assign(process.env, env));
	afterAll(async () => {
		for (const [name, value] of Object.entries(before)) restoreEnv(name, value);
		await origami.close();
		await downloads.close();
	});
	afterEach(async () => {
		for (const pool of pools.splice(0)) pool.dispose();
		for (const crane of cranes.splice(0)) await crane.stop();
		origami.downloads.clear();
	});

	const crane = async (dir: string, options: { port?: number; binary?: string } = {}) => {
		const started = await startCrane({ dataDir: dir, host: "0.0.0.0", env, ...options });
		cranes.push(started);
		return started;
	};
	const on = async <T>(far: CraneProcess, action: string, params: Record<string, unknown> = {}): Promise<T> => {
		const rpc = await far.rpc();
		try { return await rpc.ok(action, params) as T; }
		finally { await rpc.close(); }
	};

	// Inventory: Updates — every paired computer runs the same version of a panel, one that was off included.
	test("a panel updated on one computer updates on the others, and one that was off catches up when it's back", async () => {
		const id = "test.same";
		await release(origami, { id, version: "1.0.0" });
		const [mine, theirs] = [dataDir(), dataDir()];
		const far = await crane(theirs);
		await on(far, "panel:install", { panelId: id });
		process.env.PAPERBOARD_DIR = mine;
		const pool = new ConnectionPool();
		pools.push(pool);
		await pool.init();
		const { code } = await on<{ code: string }>(far, "system:pairing-start");
		await pool.pairComputer("127.0.0.1", far.port, code);
		await waitFor("it on both at 1.0.0", () => versionIn(mine, id) === "1.0.0" && versionIn(theirs, id) === "1.0.0");

		// the other computer is off while this one updates, as the app's updater does it
		const port = far.port;
		await far.stop();
		cranes.splice(cranes.indexOf(far), 1);
		await release(origami, { id, version: "1.1.0" });
		await pool.getClient("local").call("panel:install", { panelId: id, version: "1.1.0", ifUnused: true });
		expect(versionIn(mine, id)).toBe("1.1.0");
		expect(versionIn(theirs, id)).toBe("1.0.0");

		await crane(theirs, { port });
		await waitFor("the computer that was off to run 1.1.0 too", () => versionIn(theirs, id) === "1.1.0");
		// and the other way round: an update there reaches here
		await release(origami, { id, version: "1.2.0" });
		await on(cranes[0]!, "panel:install", { panelId: id, version: "1.2.0", ifUnused: true });
		await waitFor("this computer to run 1.2.0 too", () => versionIn(mine, id) === "1.2.0");
	});

	if (process.platform !== "win32") {
		// Inventory: Updates — a headless Paperboard Server updates itself, and a panel never updates past what it runs.
		test("a panel needing a newer Paperboard is refused in plain words, the server updates itself, and then the panel installs", async () => {
			const next = await newerCraneBinary();
			const archive = tarGz([{ name: `papercrane-${hostPlatformKey()}`, content: fs.readFileSync(next.binary), mode: 0o755 }]);
			downloads.set("/papercrane.tar.gz", archive);
			const digest = sha256(archive);
			origami.downloads.set("crane/index.json", JSON.stringify({
				[hostPlatformKey()]: { version: next.version, sha256: digest, signature: signCrane(next.version, digest), downloadUrl: `${downloads.url}/papercrane.tar.gz` },
			}));
			const id = "test.future";
			await release(origami, { id, version: "1.0.0", manifest: { minPaperboard: next.version } });

			// the server as installed: a copy it may replace
			const executable = path.join(tempDir("pb-crane-installed-"), "papercrane");
			fs.copyFileSync(await craneBinary(), executable);
			fs.chmodSync(executable, 0o755);
			const dir = dataDir();
			const old = await crane(dir, { binary: executable });

			const rpc = await old.rpc();
			const refused = await rpc.fail("panel:install", { panelId: id });
			await rpc.close();
			expect(refused.error).toContain(`test.future 1.0.0 needs Paperboard ${next.version} or newer, and this computer has ${PAPERCRANE_VERSION}.`);
			expect(versionIn(dir, id)).toBeNull();

			// it put its own next release in place as it started, for its next start
			const reports = () => execFileSync(executable, ["--version"], { encoding: "utf8" }).trim();
			await waitFor("the server to put its update in place", () => reports() === next.version);
			await old.stop();
			cranes.splice(cranes.indexOf(old), 1);

			const updated = await crane(dir, { binary: executable });
			// started, it lets the release it replaced go by itself, with no app asking: the next can come
			await waitFor("the server to confirm its update", () => !fs.existsSync(`${executable}.update`));
			const info = await on<{ version: string }>(updated, "system:info");
			expect(info.version).toBe(next.version);
			await on(updated, "panel:install", { panelId: id });
			expect(versionIn(dir, id)).toBe("1.0.0");
		});
	}
});
