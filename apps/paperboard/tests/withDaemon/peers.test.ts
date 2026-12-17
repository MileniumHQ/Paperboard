// Pairing both ways: the app's own daemon (embedded, on loopback) and
// another computer's (compiled, on the network).
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as https from "node:https";
import * as path from "node:path";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";
import { certFingerprint, pinnedTlsOptions } from "daemon/security/pinnedTls";
import { readTlsCert } from "daemon/security/tlsIdentity";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, restoreEnv } from "testkit/fs";
import { pairWith } from "testkit/pairing";
import { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

const local = (dir: string, file: string) => path.join(dir, "local", file);
const read = (dir: string, file: string) => JSON.parse(fs.readFileSync(local(dir, file), "utf8"));
/** the computers on its list, itself included; none when it's alone */
const listed = (dir: string): string[] => (read(dir, "shared.json").lines as Array<{ key: string; gone?: true }>).filter((l) => l.key.startsWith("computer/") && !l.gone).map((l) => l.key).sort();
const code = async (crane: CraneProcess): Promise<string> => {
	const rpc = await crane.rpc();
	const shown = await rpc.ok("system:pairing-start");
	await rpc.close();
	return shown.code;
};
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
		const paired = await pool.pairComputer("127.0.0.1", far.port, await code(far));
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

		const { code: shown } = await host.ok("peer:code-show");
		const { port } = JSON.parse(fs.readFileSync(network, "utf8"));
		process.env.PAPERBOARD_DIR = dataDir();
		const pool = openPool();
		await pool.init();
		expect((await pool.pairComputer("127.0.0.1", port, shown)).peer).toBe(true);
		const status = await host.ok("peer:code-status");
		expect(status.waiting).toBe(false);
		expect(status.paired).toBeTruthy();
		expect((await host.ok("peer:list")).peers).toHaveLength(1);
		// the dialog closes after the code was entered
		await host.ok("peer:code-hide");
		expect((await host.ok("peer:list")).open).toBe(true);
		await host.close();
	});

	test("Add Computer doesn't offer a computer that is already paired, nor this one", async () => {
		const { mine, theirs, far, pool } = await pair();
		const found = (id: string, dir: string, port: number) => ({ id, name: id, host: "127.0.0.1", port, icon: "computer" as const, fingerprint: certFingerprint(readTlsCert(path.join(dir, "local"))!) });
		const stranger = { id: "stranger", name: "Stranger", host: "192.168.1.9", port: 45464, icon: "computer" as const, fingerprint: "AA:BB" };
		const older = { id: "older", name: "Older", host: "192.168.1.10", port: 45464, icon: "computer" as const };
		// this computer's own certificate is made once it opens to the network, which pairing did
		expect(pool.addable([found("paired", theirs, far.port), found("self", mine, 0), stranger, older]).map((c) => c.id)).toEqual(["stranger", "older"]);
	});

	// Inventory: data loss — a computer paired before Unity keeps working one way, and pairing it again keeps its entry.
	test("a computer paired one way still answers, has no shared id, and keeps its id when paired again", async () => {
		const mine = dataDir();
		const theirs = dataDir();
		const far = await crane(theirs);
		const entering = await Rpc.open(far.url);
		const { token } = await pairWith((action, params) => entering.ok(action, params), await code(far), "before");
		await entering.close();
		// as v0.4 kept it
		fs.writeFileSync(local(mine, "paired_computers.json"), JSON.stringify({
			activeId: "local",
			computers: [{ id: "remote-1", name: "Far", host: "127.0.0.1", port: far.port, token, cert: readTlsCert(path.join(theirs, "local")) }],
		}));
		process.env.PAPERBOARD_DIR = mine;
		const pool = openPool();
		await pool.init();
		pool.connectAll();
		const far1 = () => pool.listComputers().filter((c) => !c.isLocal);
		await waitFor("the one-way computer to connect", () => far1()[0]?.status.connected);
		expect(far1()).toMatchObject([{ id: "remote-1", name: "Far" }]);
		expect(far1()[0]!.sharedId).toBeUndefined();

		expect((await pool.pairComputer("127.0.0.1", far.port, await code(far))).id).toBe("remote-1");
		expect(far1().map((c) => c.id)).toEqual(["remote-1"]);
		expect(far1()[0]!.sharedId).toBeString();
		expect(listed(theirs)).toEqual(listed(mine));
		await waitFor("the old token to be given back", () => !(read(theirs, "authorized_tokens.json") as Array<{ token: string }>).some((t) => t.token === token));
		await waitFor("it to connect on the new one", () => far1()[0]?.status.connected);
	});

	// Inventory: Security — one paired before Unity either forgets this computer too, or the person hears it doesn't.
	test("removing a computer paired one way gives its token back, or says why it couldn't", async () => {
		const mine = dataDir();
		const theirs = dataDir();
		const far = await crane(theirs);
		const trusted = () => (read(theirs, "authorized_tokens.json") as Array<{ token: string }>).map((t) => t.token);
		const pairedOneWay = async () => {
			const entering = await Rpc.open(far.url);
			const { token } = await pairWith((action, params) => entering.ok(action, params), await code(far), "before");
			await entering.close();
			fs.mkdirSync(path.dirname(local(mine, "x")), { recursive: true });
			fs.writeFileSync(local(mine, "paired_computers.json"), JSON.stringify({
				activeId: "local",
				computers: [{ id: "remote-1", name: "Far", host: "127.0.0.1", port: far.port, token, cert: readTlsCert(path.join(theirs, "local")) }],
			}));
			process.env.PAPERBOARD_DIR = mine;
			const pool = openPool();
			await pool.init();
			return { pool, token };
		};
		const near = await pairedOneWay();
		near.pool.connectAll();
		await waitFor("the one-way computer to connect", () => near.pool.listComputers().find((c) => c.id === "remote-1")?.status.connected);
		expect((await near.pool.unpairComputer("remote-1")).untold).toBeNull();
		expect(trusted()).not.toContain(near.token);
		near.pool.dispose();

		const away = await pairedOneWay();
		expect((await away.pool.unpairComputer("remote-1")).untold).toContain("can't be reached");
		expect(away.pool.listComputers().some((c) => c.id === "remote-1")).toBe(false);
		expect(trusted()).toContain(away.token);
	});

	// Inventory: Security — the network reaches this computer only while a computer is paired; both hold the pairing, and either ends it for both.
	test("opens the running daemon's own port, is trusted on both sides, and closes again with the last computer", async () => {
		const { mine, theirs, pool, paired } = await pair();
		const cert = readTlsCert(path.join(mine, "local"))!;
		const { port } = read(mine, "network.json");
		// the same daemon, beside its loopback port
		expect(read(mine, "crane.json")).toMatchObject({ pid: process.pid, listen: { port, secure: true } });
		expect(await answers(port, cert)).toBe(true);
		expect(paired.notice).toBeUndefined();
		expect(listed(theirs)).toEqual(listed(mine));
		expect(listed(mine)).toHaveLength(2);
		// what the code let in is over: each signs in with what both work out
		expect(tokens(theirs)).toHaveLength(1);
		expect(fs.readFileSync(local(mine, "shared.json"), "utf8")).not.toContain("pc_");

		// what it is let in with opens this daemon, and none of its peers
		const [issued] = read(mine, "authorized_tokens.json").filter((t: { panelId?: string; clientName?: string }) => !t.panelId && t.clientName !== "host");
		const back = await Rpc.authed(`ws://127.0.0.1:${read(mine, "crane.json").port}`, issued.token);
		expect((await back.fail("peer:list")).error).toContain("own host credential");
		await back.close();

		await pool.unpairComputer(paired.id);
		expect(pool.listComputers().map((c) => c.id)).toEqual(["local"]);
		expect(tokens(mine)).toEqual([]);
		await waitFor("the network port to close", async () => !(await answers(port, cert)));
		expect(fs.existsSync(local(mine, "network.json"))).toBe(false);
		await waitFor("the other computer to forget this one", () => listed(theirs).length === 0 && tokens(theirs).length === 0);
		await waitFor("it to have been told", () => read(mine, "peers.json").untold.length === 0);
	});

	test("a computer that is off when it is removed hears it once it's back, and pairs again", async () => {
		const { mine, theirs, far, pool, paired } = await pair();
		const port = far.port;
		await far.stop();
		await pool.unpairComputer(paired.id);
		expect(tokens(mine)).toEqual([]);
		expect(read(mine, "peers.json").untold).toHaveLength(1);
		pool.dispose();
		pools.length = 0;
		const back = await crane(theirs, port);
		expect(listed(theirs)).toHaveLength(2);
		const again = openPool();
		await again.init();
		await waitFor("the other computer to forget this one", () => listed(theirs).length === 0 && tokens(theirs).length === 0);
		await waitFor("it to have been told", () => read(mine, "peers.json").untold.length === 0);

		expect((await again.pairComputer("127.0.0.1", port, await code(back))).id).toBe(paired.id);
		expect(listed(mine)).toHaveLength(2);
		expect(listed(theirs)).toEqual(listed(mine));
	});

	// Inventory: Security — a pairing that stops after the other computer took this one in leaves neither listing the other.
	test("a pairing that stops before this computer keeps the other is forgotten there too, and pairs again", async () => {
		const mine = dataDir();
		const theirs = dataDir();
		const far = await crane(theirs);
		process.env.PAPERBOARD_DIR = mine;
		const pool = openPool();
		await pool.init();
		const { port, token } = read(mine, "crane.json");
		const own = await Rpc.authed(`ws://127.0.0.1:${port}`, token);
		// the app's steps up to peer:keep, which never comes
		const invitation = await own.ok("peer:invite");
		const entering = await Rpc.open(far.url);
		await pairWith((action, params) => entering.ok(action, params), await code(far), "mine");
		await entering.ok("peer:join", { from: invitation.cert, lines: invitation.lines });
		await entering.ok("auth:revoke-self");
		await entering.close();
		expect(listed(theirs)).toHaveLength(2);
		expect(tokens(theirs)).toHaveLength(1);

		await own.ok("peer:abandon", { joined: { cert: readTlsCert(path.join(theirs, "local"))!, host: "127.0.0.1", port: far.port } });
		await own.close();
		expect(listed(theirs)).toHaveLength(1);
		expect(tokens(theirs)).toEqual([]);

		await pool.pairComputer("127.0.0.1", far.port, await code(far));
		expect(listed(mine)).toHaveLength(2);
		expect(listed(theirs)).toEqual(listed(mine));
	});

	test("the other computer ending it takes it off this one's list, and the port opens again after a restart while it lasts", async () => {
		const { mine, theirs, far, pool, paired } = await pair();
		pool.dispose();
		pools.length = 0;
		const again = openPool();
		await again.init();
		const cert = readTlsCert(path.join(mine, "local"))!;
		// the port it had, or another when a daemon in another test took that one meanwhile (every new one asks for the same first)
		const port = () => read(mine, "network.json").port as number;
		await waitFor("the network port to open again", () => answers(port(), cert));
		const opened = port();

		const rpc = await far.rpc();
		await rpc.ok("peer:remove", { cert });
		await rpc.close();
		await waitFor("it to leave the list", () => !again.listComputers().some((c) => c.id === paired.id));
		expect(tokens(mine)).toEqual([]);
		expect(listed(theirs)).toHaveLength(1);
		await waitFor("the network port to close", async () => !(await answers(opened, cert)));
	});

	// Inventory: Security — a computer added to one is added to all, and one removed from one is removed from all.
	test("a third computer pairs with every other, one that was off included, and leaves them all", async () => {
		const { mine, theirs: second, far, pool } = await pair();
		const third = dataDir();
		const newest = await crane(third);
		const port = far.port;
		await far.stop();
		const added = await pool.pairComputer("127.0.0.1", newest.port, await code(newest));
		expect(listed(third)).toHaveLength(3);
		await waitFor("the one that's off to be waited for", async () => {
			const states = await pool.pairingStates();
			return states.length === 2 && states.some((c) => c.id === added.id && c.state === "paired") && states.some((c) => c.state === "waiting" && c.error);
		});

		const back = await crane(second, port);
		await waitFor("it to hear of the third", () => listed(second).length === 3 && listed(second).join() === listed(third).join());
		const rpc = await back.rpc();
		await waitFor("the two to know each other", async () => (await rpc.ok("peer:list")).peers.every((peer: { state: string }) => peer.state === "paired"));
		// named on one, named on all
		await pool.renameComputer(added.id, "Workshop");
		await waitFor("its new name to get around", async () => (await rpc.ok("peer:list")).peers.some((peer: { name: string }) => peer.name === "Workshop"));

		// the one that stays was told before the removal answered
		expect((await pool.unpairComputer(added.id)).unheard).toEqual([]);
		// each keeps its list first, and who it lets in right after: both are waited for
		await waitFor(
			"the third to leave them all",
			() => listed(mine).length === 2 && listed(second).length === 2 && tokens(second).length === 1 && listed(third).length === 0 && tokens(third).length === 0,
		);
		await rpc.close();
	});

	// Inventory: Security — removing a computer names the ones that stay and weren't told, which it can still reach until they hear.
	test("a removal names the computers that stay and couldn't be told yet", async () => {
		const { far, pool, paired } = await pair();
		const newest = await crane(dataDir());
		const added = await pool.pairComputer("127.0.0.1", newest.port, await code(newest));
		const name = pool.listComputers().find((c) => c.id === paired.id)!.name;
		await far.stop();
		expect((await pool.unpairComputer(added.id)).unheard).toEqual([name]);
	});

	// Inventory: Security — nothing is added before the person has seen what is.
	test("what else pairing adds is asked first, and a no adds nothing", async () => {
		const { theirs, far, pool } = await pair();
		const other = dataDir();
		process.env.PAPERBOARD_DIR = other;
		const joining = openPool();
		await joining.init();
		const asked: string[][] = [];
		const answering = (yes: boolean) => async (names: string[]) => {
			asked.push(names);
			return yes;
		};
		await expect(joining.pairComputer("127.0.0.1", far.port, await code(far), undefined, answering(false))).rejects.toThrow("Nothing was added");
		expect(asked).toHaveLength(1);
		expect(asked[0]).toHaveLength(1);
		expect(listed(theirs)).toHaveLength(2);
		expect(tokens(theirs)).toHaveLength(1);
		expect(tokens(other)).toEqual([]);
		expect(fs.existsSync(local(other, "network.json"))).toBe(false);

		await joining.pairComputer("127.0.0.1", far.port, await code(far), undefined, answering(true));
		expect(listed(theirs)).toHaveLength(3);
		expect(joining.listComputers()).toHaveLength(3);
		// added already: nothing more to ask
		await joining.pairComputer("127.0.0.1", far.port, await code(far), undefined, answering(false));
		expect(asked).toHaveLength(2);
		expect(pool.listComputers().length).toBeGreaterThan(1);
	});

	test("a wrong code leaves neither computer open or trusted", async () => {
		const mine = dataDir();
		const theirs = dataDir();
		const far = await crane(theirs);
		process.env.PAPERBOARD_DIR = mine;
		const pool = openPool();
		await pool.init();
		const shown = await code(far);
		await expect(pool.pairComputer("127.0.0.1", far.port, shown === "111111" ? "222222" : "111111")).rejects.toThrow("didn't match");
		expect(tokens(mine)).toEqual([]);
		expect(tokens(theirs)).toEqual([]);
		expect(fs.existsSync(local(mine, "network.json"))).toBe(false);
		expect(pool.listComputers().map((c) => c.id)).toEqual(["local"]);
	});
	// Inventory: Core contracts — Home arranged on one computer is every computer's, stays with one that leaves, and no panel arranges it.
	test("Home arranged on one computer shows on the other, stays on one that leaves, and a panel can't arrange it", async () => {
		const { far, pool, paired } = await pair();
		const local = pool.getClient("local");
		const there = await far.rpc();
		const window = { version: 2, items: [{ id: "clock-1", source: "builtin", computerId: (await local.call("home:get", {})).computerId, widgetId: "clock", size: "4x1", x: 0, y: 0 }] };
		await local.call("home:set", { layout: "window", value: window });
		await waitFor("Home to reach the other", async () => JSON.stringify((await there.ok("home:get")).layouts.window) === JSON.stringify(window));
		expect((await there.ok("home:get")).layouts.phone).toBeNull();
		const phone = { version: 2, items: [] };
		await there.ok("home:set", { layout: "phone", value: phone });
		await waitFor("the phone's to come back", async () => JSON.stringify((await local.call("home:get", {})).layouts.phone) === JSON.stringify(phone));

		expect((await there.fail("home:set", { layout: "tablet", value: phone })).error).toContain("no \"tablet\" layout");
		expect((await there.fail("home:set", { layout: "window", value: "not a layout" })).error).toContain("must be an object");
		const { token } = await there.ok("auth:panel-token", { panelId: "test.home" });
		const panel = await Rpc.authed(far.url, token);
		expect((await panel.fail("home:set", { layout: "window", value: phone })).code).toBe("FORBIDDEN");
		expect((await panel.fail("home:get")).code).toBe("FORBIDDEN");
		await panel.close();

		await pool.unpairComputer(paired.id);
		await waitFor("the other to be forgotten", async () => (await there.ok("peer:list")).peers.length === 0);
		expect(JSON.stringify((await there.ok("home:get")).layouts.window)).toBe(JSON.stringify(window));
		await there.close();
	});

	// Inventory: Data loss — two computers that each have a Home pair by a rule, not by whose list was busier.
	test("a computer that enters another's code takes that group's Home, and brings its own only where the group has none", async () => {
		const far = await crane(dataDir());
		const there = await far.rpc();
		const home = (computerId: string, widgetId: string) => ({ version: 2, items: [{ id: `${widgetId}-1`, source: "builtin", computerId, widgetId, size: "2x2", x: 0, y: 0 }] });
		const groups = home((await there.ok("home:get")).computerId, "cpu");
		await there.ok("home:set", { layout: "window", value: groups });

		process.env.PAPERBOARD_DIR = dataDir();
		const pool = openPool();
		await pool.init();
		const local = pool.getClient("local");
		const self = (await local.call("home:get", {})).computerId;
		// arranged here far more often, so a count would pick this one
		for (const widgetId of ["memory", "network", "disk", "panels", "clock", "memory"]) await local.call("home:set", { layout: "window", value: home(self, widgetId) });
		const phone = home(self, "clock");
		await local.call("home:set", { layout: "phone", value: phone });

		await pool.pairComputer("127.0.0.1", far.port, await code(far));
		const same = (layouts: { window: unknown; phone: unknown }) => JSON.stringify(layouts) === JSON.stringify({ window: groups, phone });
		await waitFor("both to hold the group's Home and this one's phone Home", async () => same((await local.call("home:get", {})).layouts) && same((await there.ok("home:get")).layouts));
		await there.close();
	});
});
