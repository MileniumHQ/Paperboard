// The list every paired computer holds: which line stands, and how two lists
// become one when their computers pair.
import { afterEach, describe, expect, test } from "bun:test";
import * as path from "node:path";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { computerKey, printOf } from "../src/peers/computerLine";
import type { NetworkPort } from "../src/peers/networkPort";
import { Peers } from "../src/peers/peers";
import { SharedList } from "../src/peers/sharedList";
import { PaperCraneAuth } from "../src/security/auth";
import { loadOrCreateTlsIdentity } from "../src/security/tlsIdentity";
import { tempDir } from "testkit/fs";

const list = () => new SharedList(path.join(tempDir(), "shared.json"), () => true);
const line = (over: Partial<SharedLine>): SharedLine => ({ key: "note/a", value: 1, by: "x", count: 1, life: 1, ...over });

describe("the shared list", () => {
	// Inventory: Data loss — two computers that know the same lines agree, in whatever order they heard them.
	test("computers that heard the same lines in any order hold the same", () => {
		const lines = [line({ value: "old" }), line({ value: "newer", count: 3 }), line({ value: "same count, other writer", count: 3, by: "y" }), line({ key: "later/b", value: { a: ["kept as it came"] }, count: 9 })];
		const one = list();
		const two = list();
		for (const l of lines) one.take([l]);
		for (const l of [...lines].reverse()) two.take([l]);
		expect(one.get("note/a")).toEqual(two.get("note/a")!);
		expect(one.get("note/a")!.value).toBe("same count, other writer");
		expect(one.get("later/b")!.value).toEqual({ a: ["kept as it came"] });
	});

	// Inventory: Security — a line taken out stays out, however new what a computer that missed it says.
	test("a line taken out stays out until it's started again", () => {
		const mine = list();
		mine.take([line({})]);
		expect(mine.end("note/a", "me")).toBe(true);
		expect(mine.take([line({ value: "missed it", count: 5000 })])).toBe(false);
		expect(mine.set("note/a", "again", "me")).toBe(false);
		mine.start("note/a", "back", "me");
		expect(mine.get("note/a")).toMatchObject({ value: "back", life: 2 });
		expect(mine.take([line({ gone: true, count: 9000 })])).toBe(false);
	});

	test("a change counts past everything heard, and the list is read back as it was", () => {
		const file = path.join(tempDir(), "shared.json");
		const mine = new SharedList(file, () => true);
		mine.take([line({ count: 41 })]);
		expect(mine.set("note/a", 2, "me")).toBe(true);
		expect(mine.get("note/a")).toMatchObject({ value: 2, count: 42 });
		expect(mine.set("note/a", 2, "me")).toBe(false);
		expect(new SharedList(file, () => true).all()).toEqual(mine.all());
	});

	test("nonsense, and counts past counting, are left out", () => {
		const mine = list();
		expect(mine.take([line({ count: Number.MAX_SAFE_INTEGER }), line({ life: 0 }), line({ value: "x".repeat(20_000) }), null as unknown as SharedLine])).toBe(false);
		expect(mine.all()).toEqual([]);
	});
});

describe("pairing two lists", () => {
	const all: Peers[] = [];
	afterEach(() => {
		for (const peers of all.splice(0)) peers.stop();
	});

	/** a computer whose network is open, and which asks nobody on its own */
	function computer(port: number) {
		const dir = tempDir();
		const { cert } = loadOrCreateTlsIdentity(dir);
		const auth = new PaperCraneAuth(false, dir);
		const network = { current: () => ({ port, cert }), open: async () => ({ port, cert }), close: async () => undefined, isKept: () => true, stop: () => undefined };
		const peers = new Peers({ dir, auth, network: network as unknown as NetworkPort, icon: "dns" });
		all.push(peers);
		const others = () => peers.peers().peers.map((p) => p.cert).sort();
		const letsIn = () => auth.getAuthorizedClients().length;
		return { cert, peers, others, letsIn, key: computerKey(printOf(cert)) };
	}
	type Computer = ReturnType<typeof computer>;

	async function pair(from: Computer, to: Computer): Promise<void> {
		const { lines, cert } = await from.peers.invite();
		const answer = to.peers.join(cert, lines, "127.0.0.1");
		from.peers.keep(answer, to.cert, { host: "127.0.0.1", port: 1 });
	}
	/** one hands its lines to the other, and hears what that one knows */
	async function sync(from: Computer, to: Computer): Promise<void> {
		const token = from.peers.peers().peers.find((p) => p.cert === to.cert)!.token;
		const { lines } = await from.peers.invite();
		const removed = to.peers.removedLine(token);
		const answer = removed ? { lines: [removed] } : to.peers.sync(token, lines, "127.0.0.1");
		await new Promise((resolve) => setImmediate(resolve));
		(from.peers as unknown as { take(lines: SharedLine[]): void }).take(answer.lines);
	}
	const certs = (...of: Computer[]) => of.map((c) => c.cert).sort();

	// Inventory: Security — each computer is let in by exactly the others, with what both work out.
	test("two groups become one, each letting in the others", async () => {
		const [a, b, c, d] = [computer(1), computer(2), computer(3), computer(4)];
		await pair(a, b);
		await pair(c, d);
		await pair(a, c);
		expect(a.others()).toEqual(certs(b, c, d));
		expect(c.others()).toEqual(certs(a, b, d));
		await sync(b, a);
		await sync(d, c);
		expect(b.others()).toEqual(certs(a, c, d));
		expect(d.others()).toEqual(certs(a, b, c));
		// they never spoke, and each lets the other in
		await sync(b, d);
		expect([a, b, c, d].map((x) => x.letsIn())).toEqual([3, 3, 3, 3]);
	});

	test("a removed computer hears it from any other, and is let in by none", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		await sync(c, b);
		a.peers.remove(c.cert);
		expect(a.others()).toEqual(certs(b));
		// b hasn't heard yet; then it has
		expect(b.others()).toEqual(certs(a, c));
		await sync(b, a);
		expect(b.letsIn()).toBe(1);
		await sync(c, b);
		expect(c.others()).toEqual([]);
		expect(c.letsIn()).toBe(0);
		expect(c.peers.peers().over).toHaveLength(2);
	});

	test("paired again, it isn't removed by a computer that only knows the removal", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		await sync(c, b);
		a.peers.remove(c.cert);
		await sync(b, a);
		await sync(c, b);
		await pair(c, a);
		expect(c.others()).toEqual(certs(a, b));
		await sync(c, b);
		expect(c.others()).toEqual(certs(a, b));
		await sync(a, b);
		expect(b.others()).toEqual(certs(a, c));
	});

	// Inventory: Security — pairing a computer again doesn't bring back others it still remembers.
	test("a computer that hadn't heard it was removed brings only itself when it pairs again", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		await sync(c, b);
		a.peers.remove(b.cert);
		a.peers.remove(c.cert);
		await pair(b, a);
		expect(a.others()).toEqual(certs(b));
		expect(b.others()).toEqual(certs(a));
		expect(b.letsIn()).toBe(1);
	});

	test("the one that did the removing joins the other's list alone, when it's the one that was behind", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		a.peers.remove(b.cert);
		// the removed one shows the code: what it remembers is over
		await pair(a, b);
		expect(a.others()).toEqual(certs(b, c));
		expect(b.others()).toEqual(certs(a, c));
	});

	// Inventory: Data loss — what a panel shares reaches the others, the newest stands, and what was taken out stays out.
	test("what a panel shares is the same on both, and one taken out can be shared again", async () => {
		const [a, b] = [computer(1), computer(2)];
		a.peers.setShared("test.notes", "notes", "one", { text: "before they paired" });
		await pair(a, b);
		expect(b.peers.shared("test.notes")).toEqual({ notes: { one: { text: "before they paired" } } });
		const heard: string[] = [];
		b.peers.on("shared", (panelId: string) => heard.push(panelId));
		// changed on one, then on the other, which had not heard
		a.peers.setShared("test.notes", "notes", "one", "a's");
		a.peers.setShared("test.notes", "notes", "two", "a's too");
		await sync(a, b);
		b.peers.setShared("test.notes", "notes", "one", "b's");
		a.peers.setShared("test.notes", "notes", "two", null);
		await sync(b, a);
		await sync(a, b);
		expect(a.peers.shared("test.notes")).toEqual({ notes: { one: "b's" } });
		expect(b.peers.shared("test.notes")).toEqual(a.peers.shared("test.notes"));
		expect(new Set(heard)).toEqual(new Set(["test.notes"]));
		expect(a.peers.shared("test.other")).toEqual({});
		b.peers.setShared("test.notes", "notes", "two", "back");
		await sync(b, a);
		expect(a.peers.shared("test.notes").notes).toEqual({ one: "b's", two: "back" });
		// each keeps its copy when they part
		a.peers.remove(b.cert);
		await sync(b, a);
		expect(b.others()).toEqual([]);
		expect(b.peers.shared("test.notes").notes).toEqual({ one: "b's", two: "back" });
	});

	test("a shared value has a name of its own, and a panel shares only so much", () => {
		const { peers } = computer(1);
		peers.setShared("test.notes", "__proto__", "__proto__", "kept as any other");
		peers.setShared("test.notes", "__proto__", "polluted", true);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(() => peers.setShared("test.notes", "notes", "a/b", 1)).toThrow("no slash");
		expect(() => peers.setShared("test.notes", "notes", "big", "x".repeat(17_000))).toThrow("16 KB");
		expect(() => peers.setShared("test.notes", "notes", "none", undefined)).toThrow("missing");
		for (let i = 0; i < 198; i++) peers.setShared("test.notes", "notes", `n${i}`, i);
		expect(() => peers.setShared("test.notes", "notes", "one more", 1)).toThrow("at most 200");
		// one it has can still change, and another panel has its own room
		peers.setShared("test.notes", "notes", "n1", "changed");
		peers.setShared("test.other", "notes", "n1", 1);
		expect(peers.shared("test.notes").notes!.n1).toBe("changed");
	});

	test("a line naming another computer's certificate as its own is left out", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		const { lines } = await c.peers.invite();
		const forged = { ...lines[0]!, key: a.key, count: 5000 };
		(b.peers as unknown as { take(lines: SharedLine[]): void }).take([forged]);
		expect(b.others()).toEqual(certs(a));
	});
});
