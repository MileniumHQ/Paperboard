// A panel's page reaching its service on every paired computer: the page is
// PaperAPI itself, signed in to one daemon (compiled) with a panel's token,
// and the others are reached through that daemon.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { configureHostConnection, defineContract, everywhere, onComputer, shape, sharedBy, type Everywhere } from "@mileniumhq/paperapi";
import { computerId, printOf } from "daemon/peers/computerLine";
import { readTlsCert } from "daemon/security/tlsIdentity";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, restoreEnv } from "testkit/fs";
import { installPanelFiles, PAPERAPI } from "testkit/panels";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";

setDefaultTimeout(TEST_TIMEOUT_MS);

const LISTS = "test.lists";
const definition = `{
	calls: { add: { input: shape.object({ item: shape.text() }), output: shape.nothing(), changes: true } },
	state: { shape: shape.object({ items: shape.list(shape.text()) }), initial: { items: [] as string[] } },
}`;
const lists = defineContract(LISTS, {
	calls: { add: { input: shape.object({ item: shape.text() }), output: shape.nothing(), changes: true } },
	state: { shape: shape.object({ items: shape.list(shape.text()) }), initial: { items: [] as string[] } },
	shared: { notes: shape.object({ text: shape.text() }) },
});
const service = (from: string) => `import { defineContract, definePanelService, shape } from ${JSON.stringify(PAPERAPI)};
const contract = defineContract(${JSON.stringify(LISTS)}, ${definition});
const items: string[] = [${JSON.stringify(from)}];
definePanelService({
	contract,
	onInit: (ctx: any) => ctx.setState({ items: [...items] }),
	calls: { add: ({ item }: { item: string }, ctx: any) => { items.push(item); ctx.setState({ items: [...items] }); } },
});
`;

const idOf = (dir: string) => computerId(printOf(readTlsCert(path.join(dir, "local"))!));

describe("a panel on every paired computer", () => {
	let appDir: string | undefined;
	const pools: ConnectionPool[] = [];
	const cranes: CraneProcess[] = [];
	const ends: Array<() => void> = [];
	const kept = new Map<string, string>();
	beforeAll(() => {
		appDir = process.env.PAPERBOARD_DIR;
		// what a browser keeps for the page
		Object.assign(globalThis, {
			localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) },
		});
	});
	afterAll(() => {
		restoreEnv("PAPERBOARD_DIR", appDir);
		Reflect.deleteProperty(globalThis, "localStorage");
	});
	afterEach(async () => {
		for (const end of ends.splice(0).reverse()) end();
		for (const pool of pools.splice(0)) pool.dispose();
		for (const crane of cranes.splice(0)) await crane.stop();
	});

	const crane = async (dir: string, port?: number) => {
		const started = await startCrane({ dataDir: dir, host: "0.0.0.0", ...(port ? { port } : {}) });
		cranes.push(started);
		return started;
	};
	const add = async (pool: ConnectionPool, far: CraneProcess) => {
		const rpc = await far.rpc();
		const { code } = await rpc.ok("system:pairing-start");
		await rpc.close();
		return pool.pairComputer("127.0.0.1", far.port, code);
	};
	// the page's own computer, one more with the panel, and the app's own without it
	const three = async () => {
		const own = dataDir();
		const other = dataDir();
		const without = dataDir();
		await installPanelFiles(own, { id: LISTS, service: service("own") });
		await installPanelFiles(other, { id: LISTS, service: service("other") });
		const here = await crane(own);
		const there = await crane(other);
		process.env.PAPERBOARD_DIR = without;
		const pool = new ConnectionPool();
		pools.push(pool);
		await pool.init();
		await add(pool, here);
		const added = await add(pool, there);
		const host = await here.rpc();
		ends.push(() => void host.close());
		await waitFor("the two to know each other", async () => (await host.ok("peer:list")).peers.filter((p: { state: string }) => p.state === "paired").length === 2);
		// the page: a panel's token for its own computer
		const { token, computerId: said } = await host.ok("auth:panel-token", { panelId: LISTS });
		expect(said).toBe(idOf(own));
		ends.push(configureHostConnection(async () => ({ port: here.localPort, token })));
		return { own, other, without, here, there, pool, added };
	};
	const open = (): Everywhere<typeof lists> => {
		const all = everywhere(lists);
		ends.push(() => all.dispose());
		return all;
	};
	const row = (all: Everywhere<typeof lists>, id: string) => all.computers().find((computer) => computer.id === id);

	// Inventory: security — a panel's secrets on another computer are that computer's, apart from its own and from other panels'.
	test("a panel keeps secrets on the computer it names, apart from another panel's there", async () => {
		const { own, other, there } = await three();
		const host = await there.rpc();
		ends.push(() => void host.close());
		await host.ok("secrets:set", { name: "key", value: "someone else's", panelId: "test.other" });
		const all = open();
		await all.ready();
		await waitFor("the other's state", () => row(all, idOf(other))?.status === "connected");

		const far = onComputer(idOf(other)).secrets;
		const near = onComputer(idOf(own)).secrets;
		await far.set("key", "theirs", LISTS);
		expect(await far.get("key", LISTS)).toEqual({ found: true, value: "theirs" });
		expect((await near.get("key", LISTS)).found).toBe(false);
		expect(await far.list(LISTS)).toEqual(["key"]);
		expect(await host.ok("secrets:get", { name: "key", panelId: LISTS })).toMatchObject({ value: "theirs" });

		expect(await far.purge(LISTS)).toBe(1);
		expect(await far.list(LISTS)).toEqual([]);
		expect(await host.ok("secrets:get", { name: "key", panelId: "test.other" })).toMatchObject({ value: "someone else's" });
	});

	test("each computer's own state is mirrored, a call goes to the one it's for, and one that's off keeps what was last seen", async () => {
		const { own, other, without, there, pool, added } = await three();
		const all = open();
		await all.ready();
		expect(all.computers()[0]).toMatchObject({ id: idOf(own), isThis: true, status: "connected", state: { items: ["own"] }, stale: false });
		await waitFor("the other's state", () => row(all, idOf(other))?.status === "connected");
		expect(row(all, idOf(other))).toMatchObject({ isThis: false, state: { items: ["other"] }, stale: false });
		await waitFor("the one without the panel to say so", () => row(all, idOf(without))?.status === "missing");

		await all.on(idOf(other)).service(lists).calls.add({ item: "asked" });
		await waitFor("its change to show", () => row(all, idOf(other))?.state?.items.length === 2);
		expect(row(all, idOf(own))?.state?.items).toEqual(["own"]);

		// nothing of it lands on the page's own computer
		await onComputer(idOf(other)).files.write("note.txt", "theirs", LISTS);
		await onComputer(idOf(own)).files.write("note.txt", "mine", LISTS);
		const note = (dir: string) => fs.readFileSync(path.join(dir, "files", LISTS, "note.txt"), "utf8");
		expect(note(other)).toBe("theirs");
		expect(note(own)).toBe("mine");

		await waitFor("it to be kept", () => [...kept.values()].some((text) => text.includes("asked")));
		const port = there.port;
		await there.stop();
		await waitFor("it to be off", () => row(all, idOf(other))?.status === "off");
		expect(row(all, idOf(other))).toMatchObject({ state: { items: ["other", "asked"] }, stale: true });
		await expect(all.on(idOf(other)).service(lists).calls.add({ item: "lost" })).rejects.toThrow();

		// a page opened while it's off shows what was last seen of it
		const later = open();
		await waitFor("what was last seen", () => row(later, idOf(other))?.state?.items.length === 2);
		expect(row(later, idOf(other))?.stale).toBe(true);

		const back = await crane(other, port);
		await waitFor("it to be back, with what it has now", () => {
			const now = row(all, idOf(other));
			return now?.status === "connected" && now.state?.items.join() === "other";
		});
		expect(row(all, idOf(other))?.stale).toBe(false);

		await pool.renameComputer(added.id, "Workshop");
		await waitFor("its new name", () => row(all, idOf(other))?.name === "Workshop");
		// a client of it kept while it leaves and is paired again hears it again
		const client = onComputer(idOf(other)).service(lists);
		let changed = 0;
		const offChanged = client.onChanged(() => changed++);
		ends.push(offChanged);
		await pool.unpairComputer(added.id);
		await waitFor("it to leave", () => row(all, idOf(other)) === undefined);
		await add(pool, back);
		await waitFor("it to be back", () => row(all, idOf(other))?.status === "connected");
		// coming back may say it changed once: what counts is what comes after
		await waitFor("it to be heard back", () => changed > 0);
		const before = changed;
		await client.calls.add({ item: "again" });
		await waitFor("its change to be heard", () => changed > before);
	});

	test("what it shares is heard by the others, kept while one is off, and read by what each can read", async () => {
		const { other, there } = await three();
		const shared = sharedBy(lists);
		ends.push(() => shared.dispose());
		await shared.ready();
		let heard = 0;
		shared.subscribe(() => heard++);
		const saved = shared.fields.notes.set("one", { text: "from here" });
		expect(shared.fields.notes.get("one")).toEqual({ text: "from here" });
		await saved;
		expect(heard).toBe(1);

		const theirs = async (crane: CraneProcess) => {
			const rpc = await crane.rpc();
			const { values } = await rpc.ok("shared:list", { panelId: LISTS });
			await rpc.close();
			return values.notes ?? {};
		};
		await waitFor("it to reach the other", async () => JSON.stringify(await theirs(there)) === JSON.stringify({ one: { text: "from here" } }));
		const far = await there.rpc();
		await far.ok("shared:set", { panelId: LISTS, field: "notes", name: "two", value: { text: "from there" } });
		await far.ok("shared:set", { panelId: LISTS, field: "notes", name: "odd", value: 12 });
		await far.close();
		await waitFor("its change to show", () => shared.fields.notes.get("two")?.text === "from there");
		expect(Object.keys(shared.fields.notes.all()).sort()).toEqual(["one", "two"]);

		await expect(shared.fields.notes.set("one", { text: 4 } as never)).rejects.toThrow("was not changed");
		await expect(shared.fields.notes.set("a/b", { text: "no" })).rejects.toThrow("slash");
		expect(Object.keys(shared.fields.notes.all()).sort()).toEqual(["one", "two"]);

		const port = there.port;
		await there.stop();
		await shared.fields.notes.delete("one");
		await shared.fields.notes.set("two", { text: "while it was off" });
		const back = await crane(other, port);
		await waitFor("what it missed", async () => JSON.stringify(await theirs(back)) === JSON.stringify({ two: { text: "while it was off" }, odd: 12 }));
	});

	test("one its computer knows is off is off at once on a page opened after, and is followed again once it's back", async () => {
		const { other, here, there } = await three();
		const host = await here.rpc();
		ends.push(() => void host.close());
		const standing = async () => (await host.ok("peer:list")).peers.find((p: { id: string }) => p.id === idOf(other));
		const all = open();
		await waitFor("the other's state", () => row(all, idOf(other))?.status === "connected");
		const port = there.port;
		await there.stop();
		// the page's computer dialed it and found nothing there, and its list of computers says so too
		await waitFor("it to be off", () => row(all, idOf(other))?.error === "The other computer can't be reached. It may be off or away from this network");
		expect(await standing()).toMatchObject({ state: "waiting", error: expect.any(String) });

		// now nothing answers at its address, as a computer that is off doesn't: a dial waits out its whole timeout
		const held: net.Socket[] = [];
		const silent = net.createServer((socket) => void held.push(socket));
		await new Promise<void>((resolve) => silent.listen(port, "0.0.0.0", resolve));
		try {
			const later = open();
			const opened = Date.now();
			await waitFor("it to be off on the new page", () => row(later, idOf(other))?.status === "off");
			// well short of the 5 s the page gives a tunnel to open, which a dial to it would take
			expect(Date.now() - opened).toBeLessThan(2_000);
		} finally {
			for (const socket of held) socket.destroy();
			await new Promise<void>((resolve) => silent.close(() => resolve()));
		}

		await crane(other, port);
		await waitFor("it to be back", () => row(all, idOf(other))?.status === "connected");
		expect((await standing()).state).toBe("paired");
	});

	test("one the app reached somewhere new isn't refused as off, before its computer has asked it again", async () => {
		const { other, here, there } = await three();
		const host = await here.rpc();
		ends.push(() => void host.close());
		const all = open();
		await waitFor("the other's state", () => row(all, idOf(other))?.status === "connected");
		const port = there.port;
		await there.stop();
		await waitFor("it to be off", () => row(all, idOf(other))?.status === "off");
		await crane(other, port);
		// the app found it with its certificate, and says where
		await host.ok("peer:moved", { cert: readTlsCert(path.join(other, "local"))!, host: "127.0.0.1", port });
		const later = open();
		await waitFor("the new page to hear of it", () => ["connected", "off"].includes(row(later, idOf(other))?.status ?? ""));
		expect(row(later, idOf(other))?.status).toBe("connected");
	});

	test("a state this page can't read is outdated, and says what it says no more", async () => {
		const { other } = await three();
		const newer = defineContract(LISTS, {
			calls: {},
			state: { shape: shape.object({ items: shape.list(shape.object({ name: shape.text() })) }), initial: { items: [] as { name: string }[] } },
		});
		const all = everywhere(newer);
		ends.push(() => all.dispose());
		await waitFor("it to be outdated", () => all.computers().find((computer) => computer.id === idOf(other))?.status === "outdated");
		expect(all.computers().find((computer) => computer.id === idOf(other))?.state).toBeUndefined();
	});
});
