// Pairing both ways: the app's own daemon (embedded, on loopback) and
// another computer's (compiled, on the network).
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as https from "node:https";
import * as path from "node:path";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";
import { pinnedTlsOptions } from "daemon/security/pinnedTls";
import { readTlsCert } from "daemon/security/tlsIdentity";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, restoreEnv } from "testkit/fs";
import { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

const local = (dir: string, file: string) => path.join(dir, "local", file);
const read = (dir: string, file: string) => JSON.parse(fs.readFileSync(local(dir, file), "utf8"));
const tokens = (dir: string) => (read(dir, "authorized_tokens.json") as Array<{ panelId?: string; clientName?: string }>).filter((t) => !t.panelId && t.clientName !== "host");

function answers(port: number, cert: string): Promise<boolean> {
	return new Promise((resolve) => {
		https.get({ host: "127.0.0.1", port, path: "/health", ...pinnedTlsOptions(cert) }, (res) => {
			res.resume();
			resolve(res.statusCode === 200);
		}).on("error", () => resolve(false));
	});
}

describe("pairing both ways", () => {
	let appDir: string | undefined;
	const pools: ConnectionPool[] = [];
	const cranes: CraneProcess[] = [];
	beforeAll(() => { appDir = process.env.PAPERBOARD_DIR; });
	afterAll(() => restoreEnv("PAPERBOARD_DIR", appDir));
	afterEach(async () => {
		for (const pool of pools.splice(0)) pool.dispose();
		for (const crane of cranes.splice(0)) await crane.stop();
	});

	const openPool = () => {
		const pool = new ConnectionPool();
		pools.push(pool);
		return pool;
	};
	const crane = async (dir: string, port?: number) => {
		const started = await startCrane({ dataDir: dir, host: "0.0.0.0", ...(port ? { port } : {}) });
		cranes.push(started);
		return started;
	};
	const pair = async () => {
		const mine = dataDir();
		const theirs = dataDir();
		const far = await crane(theirs);
		process.env.PAPERBOARD_DIR = mine;
		const pool = openPool();
		await pool.init();
		const rpc = await far.rpc();
		const { code } = await rpc.ok("system:pairing-start");
		await rpc.close();
		const paired = await pool.pairComputer("127.0.0.1", far.port, code);
		return { mine, theirs, far, pool, paired };
	};

	// Inventory: Security — showing a code opens this computer only while the code waits, or once it's entered.
	test("a shown code opens the network until it's hidden; entered, it pairs both ways and stays open", async () => {
		const shows = dataDir();
		const showing = await startCrane({ dataDir: shows });
		cranes.push(showing);
		const host = await showing.rpc();
		const network = path.join(shows, "local", "network.json");
		await host.ok("peer:code-show");
		expect(fs.existsSync(network)).toBe(true);
		await host.ok("peer:code-hide");
		await waitFor("the port to close", () => !fs.existsSync(network));
		expect(await host.ok("peer:code-status")).toEqual({ waiting: false, paired: null });

		const { code } = await host.ok("peer:code-show");
		const { port } = JSON.parse(fs.readFileSync(network, "utf8"));
		process.env.PAPERBOARD_DIR = dataDir();
		const pool = openPool();
		await pool.init();
		expect((await pool.pairComputer("127.0.0.1", port, code)).peer).toBe(true);
		const status = await host.ok("peer:code-status");
		expect(status.waiting).toBe(false);
		expect(status.paired).toBeTruthy();
		expect((await host.ok("peer:list")).peers).toHaveLength(1);
		// the dialog closes after the code was entered
		await host.ok("peer:code-hide");
		expect((await host.ok("peer:list")).open).toBe(true);
		await host.close();
	});

	// Inventory: Security — the network reaches this computer only while a computer is paired; both hold the pairing, and either ends it for both.
	test("opens the running daemon's own port, is trusted on both sides, and closes again with the last computer", async () => {
		const { mine, theirs, far, pool, paired } = await pair();
		const cert = readTlsCert(path.join(mine, "local"))!;
		const { port } = read(mine, "network.json");
		// the same daemon, beside its loopback port
		expect(read(mine, "crane.json")).toMatchObject({ pid: process.pid, listen: { port, secure: true } });
		expect(await answers(port, cert)).toBe(true);
		expect(paired.notice).toBeUndefined();
		const there = read(theirs, "peers.json").peers;
		expect(there).toHaveLength(1);
		expect(there[0]).toMatchObject({ cert, port });
		expect(read(mine, "peers.json").peers[0]).toMatchObject({ id: paired.id, cert: paired.cert });

		// the token it was let in with opens this daemon, and none of its peers
		const back = await Rpc.authed(`ws://127.0.0.1:${read(mine, "crane.json").port}`, there[0].token);
		expect((await back.fail("peer:list")).error).toContain("own host credential");
		await back.close();

		await pool.unpairComputer(paired.id);
		expect(pool.listComputers().map((c) => c.id)).toEqual(["local"]);
		expect(tokens(mine)).toEqual([]);
		await waitFor("the network port to close", async () => !(await answers(port, cert)));
		expect(fs.existsSync(local(mine, "network.json"))).toBe(false);
		await waitFor("the other computer to forget this one", () => read(theirs, "peers.json").peers.length === 0 && tokens(theirs).length === 0);
		await waitFor("the goodbye to be over", () => read(mine, "peers.json").goodbyes.length === 0);
		expect(far.port).toBeGreaterThan(0);
	});

	test("a computer that is off when it is forgotten is told once it is found", async () => {
		const { mine, theirs, far, pool, paired } = await pair();
		const port = far.port;
		await far.stop();
		await pool.unpairComputer(paired.id);
		expect(tokens(mine)).toEqual([]);
		expect(read(mine, "peers.json").goodbyes).toHaveLength(1);
		pool.dispose();
		pools.length = 0;
		await crane(theirs, port);
		expect(read(theirs, "peers.json").peers).toHaveLength(1);
		await openPool().init();
		await waitFor("the other computer to forget this one", () => read(theirs, "peers.json").peers.length === 0 && tokens(theirs).length === 0);
		await waitFor("the goodbye to be over", () => read(mine, "peers.json").goodbyes.length === 0);
	});

	test("the other computer ending it takes it off this one's list, and the port opens again after a restart while it lasts", async () => {
		const { mine, theirs, far, pool, paired } = await pair();
		const { port } = read(mine, "network.json");
		pool.dispose();
		pools.length = 0;
		const again = openPool();
		await again.init();
		const cert = readTlsCert(path.join(mine, "local"))!;
		await waitFor("the network port to open again", () => answers(port, cert));

		const rpc = await far.rpc();
		const [peer] = read(theirs, "peers.json").peers;
		await rpc.ok("peer:forget", { computer: { host: peer.host, address: peer.address, port: peer.port, cert: peer.cert, token: peer.token } });
		await rpc.close();
		await waitFor("it to leave the list", () => !again.listComputers().some((c) => c.id === paired.id));
		expect(tokens(mine)).toEqual([]);
		await waitFor("the network port to close", async () => !(await answers(port, cert)));
	});

	test("a wrong code leaves neither computer open or trusted", async () => {
		const mine = dataDir();
		const theirs = dataDir();
		const far = await crane(theirs);
		process.env.PAPERBOARD_DIR = mine;
		const pool = openPool();
		await pool.init();
		const rpc = await far.rpc();
		const { code } = await rpc.ok("system:pairing-start");
		await rpc.close();
		await expect(pool.pairComputer("127.0.0.1", far.port, code === "111111" ? "222222" : "111111")).rejects.toThrow("didn't match");
		expect(tokens(mine)).toEqual([]);
		expect(tokens(theirs)).toEqual([]);
		expect(fs.existsSync(local(mine, "network.json"))).toBe(false);
		expect(pool.listComputers().map((c) => c.id)).toEqual(["local"]);
	});
});
