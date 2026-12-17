// The list every paired computer holds: which line stands, and how two lists
// become one when their computers pair.
import { afterEach, describe, expect, jest, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { vouch, vouchKey } from "@mileniumhq/paperapi/cloud/trust";
import { readParams, type SharedLine } from "@mileniumhq/paperapi/protocol";
import { computerKey, printOf } from "../src/peers/computerLine";
import { selectNetworkIp } from "../src/core/util";
import { NetworkPort } from "../src/peers/networkPort";
import { Peers } from "../src/peers/peers";
import { PanelSync } from "../src/peers/panelSync";
import { PanelKeeper } from "../src/peers/panelKeeper";
import { PaperCraneEngine } from "../src/engine/index";
import { SharedList } from "../src/peers/sharedList";
import { isVouchLine, vouchLineKey } from "../src/peers/vouchLine";
import { proveCode } from "../src/security/pairingCode";
import { PaperCraneAuth } from "../src/security/auth";
import { peerTokens } from "../src/peers/peerToken";
import { loadOrCreateTlsIdentity } from "../src/security/tlsIdentity";
import { dataDir, tempDir } from "testkit/fs";
import { waitFor } from "testkit/wait";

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

	// Inventory: Data loss — changes made as one reach the disk together, or not at all.
	test("an edit saves its changes once, and none of them when it throws", () => {
		const file = path.join(tempDir(), "shared.json");
		const one = new SharedList(file, () => true);
		one.start("note/a", 1, "x");
		one.edit(() => {
			one.start("note/b", 2, "x");
			one.end("note/a", "x");
			expect(new SharedList(file, () => true).all().map((l) => l.key)).toEqual(["note/a"]);
		});
		expect(new SharedList(file, () => true).get("note/a")).toMatchObject({ gone: true });
		expect(() => one.edit(() => {
			one.start("note/a", 3, "x");
			throw new Error("crashed");
		})).toThrow("crashed");
		expect(one.get("note/a")).toMatchObject({ gone: true });
		expect(new SharedList(file, () => true).get("note/a")).toMatchObject({ gone: true });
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

	test("a line handed over twice stands as the newer of the two", () => {
		const mine = list();
		mine.take([line({ life: 5, gone: true }), line({ life: 2, count: 9 })]);
		expect(mine.get("note/a")).toMatchObject({ life: 5, gone: true });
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

	// Inventory: Data loss — a list that isn't one is set aside whole, and the daemon starts.
	test("a file that isn't a list is kept aside, and the list starts anew", () => {
		for (const text of ["null", "[]", '{"lines":{}}']) {
			const dir = tempDir();
			const file = path.join(dir, "shared.json");
			fs.writeFileSync(file, text);
			const mine = new SharedList(file, () => true);
			expect(mine.all()).toEqual([]);
			mine.take([line({})]);
			const [aside] = fs.readdirSync(dir).filter((name) => name.startsWith("shared.json.corrupt-"));
			expect(fs.readFileSync(path.join(dir, aside!), "utf8")).toBe(text);
		}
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
	function computer(port: number, dir = tempDir()) {
		const { cert } = loadOrCreateTlsIdentity(dir);
		const auth = new PaperCraneAuth(false, dir);
		const network = { current: () => ({ port, cert }), open: async () => ({ port, cert }), close: async () => undefined, isKept: () => true, stop: () => undefined };
		const peers = new Peers({ dir, auth, network: network as unknown as NetworkPort, panels: new PanelSync(path.join(dir, "sync")), installed: () => [], icon: "dns" });
		all.push(peers);
		const others = () => peers.peers().peers.map((p) => p.cert).sort();
		const letsIn = () => auth.getAuthorizedClients().length;
		return { dir, cert, auth, peers, others, letsIn, key: computerKey(printOf(cert)) };
	}
	type Computer = ReturnType<typeof computer>;

	async function pair(from: Computer, to: Computer): Promise<void> {
		const { lines, cert } = await from.peers.invite();
		const answer = to.peers.join(cert, lines, "127.0.0.1");
		await from.peers.keep(answer, to.cert, { host: "127.0.0.1", port: 1 });
	}
	/** one hands its lines to the other, and hears what that one knows */
	async function sync(from: Computer, to: Computer): Promise<void> {
		const token = from.peers.peers().peers.find((p) => p.cert === to.cert)!.token;
		await from.peers.invite();
		const lines = await from.peers.sharedLines();
		const removed = to.peers.removedLine(token);
		const answer = removed ? { lines: [removed] } : await to.peers.sync(token, lines, "127.0.0.1");
		await new Promise((resolve) => setImmediate(resolve));
		await from.peers.mergeSharedLines(answer.lines);
	}
	const certs = (...of: Computer[]) => of.map((c) => c.cert).sort();
	/** every computer syncs with each one it lists, until a round changes nothing */
	async function settleAll(...computers: Computer[]): Promise<void> {
		for (let round = 0; round < 6; round++) {
			for (const from of computers) for (const to of computers) if (from !== to && from.others().includes(to.cert)) await sync(from, to);
		}
	}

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

	test("a chosen symbol survives restarts and pairing, and a peer can change or reset it", async () => {
		const first = computer(1);
		expect(first.peers.peers()).not.toHaveProperty("customIcon");
		first.peers.setIcon(undefined, "emoji:👩🏽‍💻");
		first.peers.stop();
		const a = computer(1, first.dir);
		const b = computer(2);
		expect(a.peers.ownIcon()).toBe("emoji:👩🏽‍💻");
		expect(a.peers.peers()).toMatchObject({ icon: "emoji:👩🏽‍💻", customIcon: "emoji:👩🏽‍💻" });
		await pair(a, b);
		expect(b.peers.group()[0]?.icon).toBe("emoji:👩🏽‍💻");
		expect(b.peers.peers().peers[0]).toMatchObject({ icon: "emoji:👩🏽‍💻", customIcon: "emoji:👩🏽‍💻" });
		b.peers.setIcon(a.cert, "monogram:PB");
		await sync(b, a);
		a.peers.stop();
		const again = computer(1, a.dir);
		expect(again.peers.ownIcon()).toBe("monogram:PB");
		expect(again.peers.peers().customIcon).toBe("monogram:PB");
		b.peers.setIcon(a.cert, null);
		await sync(b, again);
		expect(again.peers.ownIcon()).toBe("dns");
		// reset: it shows its kind's icon, and nobody is told one was chosen
		expect(again.peers.peers()).not.toHaveProperty("customIcon");
		expect(b.peers.peers().peers[0]).toMatchObject({ icon: "dns" });
		expect(b.peers.peers().peers[0]).not.toHaveProperty("customIcon");
	});

	test("invalid or oversized computer symbols cannot enter through RPC or a peer", async () => {
		const a = computer(1);
		const b = computer(2);
		const { lines } = await a.peers.invite();
		const line = lines.find((l) => l.key === a.key)!;
		for (const icon of ["emoji:abc", "monogram:ABCD", "emoji:🦊" + "\u0301".repeat(121), 42]) {
			expect(() => readParams("peer:set-icon", { icon })).toThrow();
			for (const field of ["icon", "customIcon"]) {
				const bad = { ...line, value: { ...line.value as object, [field]: icon } };
				expect(() => b.peers.join(a.cert, [bad], "127.0.0.1")).toThrow();
			}
		}
		expect(b.others()).toEqual([]);
	});

	// Inventory: Security — a removed computer can't put itself back, however high it counts its own line.
	test("a removed computer that raises its own line at one that hasn't heard stays removed everywhere", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		await sync(c, a);
		expect(c.others()).toEqual(certs(a, b));
		await a.peers.remove(b.cert);
		// b hasn't heard, and hands c its own line one life on, as new as it likes
		const own = (await b.peers.sharedLines()).find((l) => l.key === b.key)!;
		const raised = { ...own, life: own.life + 1, count: own.count + 1000 };
		const token = b.peers.peers().peers.find((p) => p.cert === c.cert)!.token;
		await c.peers.sync(token, [raised], "127.0.0.1");
		await sync(c, a);
		await sync(a, c);
		expect(a.others()).toEqual(certs(c));
		expect(c.others()).toEqual(certs(a));
	});

	// Inventory: Security — only a listed computer's word lets one back in: not its own, nor one from outside the list.
	test("a removed computer's line vouched for by itself or by a computer that isn't listed stays removed", async () => {
		const [a, b, c, outsider] = [computer(1), computer(2), computer(3), computer(4)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		await sync(c, a);
		await a.peers.remove(b.cert);
		const handed = await b.peers.sharedLines();
		const own = handed.find((l) => l.key === b.key)!;
		// its vouches for the others still go along, as an updated computer's do
		const others = handed.filter(isVouchLine);
		expect(others.some((l) => l.by === printOf(b.cert))).toBe(true);
		const life = own.life + 1;
		const signed = async (by: Computer): Promise<SharedLine> => line({ key: vouchLineKey(printOf(b.cert), printOf(by.cert)), by: printOf(by.cert), life, value: {
			sig: await vouch(await vouchKey(new Uint8Array(crypto.createPrivateKey(loadOrCreateTlsIdentity(by.dir).key).export({ type: "pkcs8", format: "der" }))), printOf(b.cert), life),
		} });
		const raised = { ...own, life, count: own.count + 1000 };
		// the outsider's own line comes along, so its certificate is known
		const outsiderLine = (await outsider.peers.invite()).lines.find((l) => l.key === outsider.key)!;
		const token = b.peers.peers().peers.find((p) => p.cert === c.cert)!.token;
		await c.peers.sync(token, [raised, ...others, await signed(b), await signed(outsider), outsiderLine], "127.0.0.1");
		expect(c.others()).toEqual(certs(a, b));
		await sync(c, a);
		await sync(a, c);
		expect(a.others()).toEqual(certs(c));
		expect(c.others()).toEqual(certs(a));
	});

	// Inventory: Security — removing a computer that vouched for others leaves them listed, and their vouches still count.
	test("removing the computer another joined through leaves that one listed, and those it brings are let in", async () => {
		const [a, b, c, d, e] = [computer(1), computer(2), computer(3), computer(4), computer(5)];
		await pair(a, b);
		await pair(c, a);
		await sync(b, a);
		// d joins through c, which is the only one that vouched for it so far
		await pair(d, c);
		await sync(c, a);
		await sync(b, a);
		expect(b.others()).toEqual(certs(a, c, d));
		await a.peers.remove(c.cert);
		await sync(b, a);
		await sync(d, a);
		expect(b.others()).toEqual(certs(a, d));
		// e joins through d: the others let it in on d's word
		await pair(e, d);
		await sync(d, b);
		await sync(a, b);
		expect(b.others()).toEqual(certs(a, d, e));
		expect(a.others()).toEqual(certs(b, d, e));
	});

	// Inventory: Data loss — what a person calls a computer isn't undone by another computer vouching for it meanwhile.
	test("a computer renamed on one while another vouches for it keeps its new name everywhere", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		// b vouches for c, on top of changes of its own that count further, and a names c before it hears
		b.peers.setIcon(undefined, "monogram:B");
		b.peers.setIcon(undefined, null);
		b.peers.setIcon(undefined, "monogram:B");
		await b.peers.sharedLines();
		a.peers.rename(c.cert, "Workshop");
		await settleAll(a, b, c);
		expect([a, b].map((x) => x.peers.peers().peers.find((p) => p.cert === c.cert)!.name)).toEqual(["Workshop", "Workshop"]);
		expect(c.peers.ownName()).toBe("Workshop");
	});

	/** what a v0.5 computer hands over: its lines, with no vouch of its own among them */
	async function handedByV05(from: Computer): Promise<SharedLine[]> {
		const own = printOf(from.cert);
		return (await from.peers.sharedLines()).filter((line) => !(isVouchLine(line) && line.by === own));
	}
	const tokenAt = (from: Computer, to: Computer) => from.peers.peers().peers.find((p) => p.cert === to.cert)!.token;

	// Inventory: Updates — a computer a v0.5 one paired is listed by the updated ones on that one's word, and only that one's.
	// TODO(remove after v0.7): with the v0.5 word in Peers.admitted().
	test("a computer paired through one still on v0.5 is let in by those that updated, when that one hands it over itself", async () => {
		const [a, b, c, d] = [computer(1), computer(2), computer(3), computer(4)];
		await pair(a, b);
		await pair(a, c);
		await settleAll(a, b, c);
		// b, still on v0.5, pairs d
		await pair(b, d);
		const handed = await handedByV05(b);
		// nobody's word, through Cloud, lets it in
		await c.peers.mergeSharedLines(handed);
		expect(c.others()).toEqual(certs(a, b));
		await c.peers.sync(tokenAt(b, c), handed, "127.0.0.1");
		expect(c.others()).toEqual(certs(a, b, d));
		// and c vouches for it to the rest
		await sync(c, a);
		expect(a.others()).toEqual(certs(b, c, d));
	});

	// Inventory: Security — a v0.5 computer's word never brings back a computer that was removed.
	// TODO(remove after v0.7): with the v0.5 word in Peers.admitted().
	test("a computer still on v0.5 that hasn't heard of a removal doesn't bring the removed one back", async () => {
		const [a, b, c, d] = [computer(1), computer(2), computer(3), computer(4)];
		await pair(a, b);
		await pair(a, c);
		await pair(a, d);
		await settleAll(a, b, c, d);
		await a.peers.remove(d.cert);
		await sync(c, a);
		expect(c.others()).toEqual(certs(a, b));
		// b hasn't heard, and hands c d's line one life on, as d raised it there
		const handed = await handedByV05(b);
		const theirs = handed.find((l) => l.key === d.key)!;
		const raised = { ...theirs, life: theirs.life + 1, count: theirs.count + 1000 };
		await c.peers.sync(tokenAt(b, c), [...handed.filter((l) => l !== theirs), raised], "127.0.0.1");
		expect(c.others()).toEqual(certs(a, b));
		await sync(c, a);
		await sync(a, c);
		expect(a.others()).toEqual(certs(b, c));
		expect(c.others()).toEqual(certs(a, b));
	});

	// Inventory: Security — a v0.5 computer's word is taken only for a first life, which any removal outranks.
	// TODO(remove after v0.7): with the v0.5 word in Peers.admitted().
	test("a computer that never heard of a removed one doesn't take a raised life of it on the word of one still on v0.5", async () => {
		const [a, b, c, d] = [computer(1), computer(2), computer(3), computer(4)];
		await pair(a, b);
		await pair(a, c);
		await settleAll(a, b, c);
		// d pairs and is removed while c isn't listening; b, still on v0.5, heard of d but not of the removal
		await pair(d, a);
		await sync(b, a);
		await a.peers.remove(d.cert);
		const handed = await handedByV05(b);
		const theirs = handed.find((l) => l.key === d.key)!;
		const raised = { ...theirs, life: theirs.life + 1, count: theirs.count + 1000 };
		await c.peers.sync(tokenAt(b, c), [...handed.filter((l) => l !== theirs), raised], "127.0.0.1");
		expect(c.others()).toEqual(certs(a, b));
		// its first life is taken, and the removal ends it once c hears
		await c.peers.sync(tokenAt(b, c), handed, "127.0.0.1");
		expect(c.others()).toEqual(certs(a, b, d));
		await sync(c, a);
		expect(c.others()).toEqual(certs(a, b));
	});

	// Inventory: Security — removals heard in any order leave every computer with the same list.
	test("a computer and the one it joined through, removed in either order, or two that remove each other, leave one list", async () => {
		const [a, b, c, d, e] = [computer(1), computer(2), computer(3), computer(4), computer(5)];
		await pair(a, b);
		await pair(c, a);
		await pair(d, a);
		await pair(e, d);
		await settleAll(a, b, c, d, e);
		expect(b.others()).toEqual(certs(a, c, d, e));
		// a takes out d and then e, which joined through it; b takes them out the other way round
		await a.peers.remove(d.cert);
		await a.peers.remove(e.cert);
		await b.peers.remove(e.cert);
		await b.peers.remove(d.cert);
		await settleAll(a, b, c, d, e);
		expect([a.others(), b.others(), c.others()]).toEqual([certs(b, c), certs(a, c), certs(a, b)]);
		expect([d.others(), e.others()]).toEqual([[], []]);
		// and b and c each take the other out: whichever a hears first stands, everywhere
		await b.peers.remove(c.cert);
		await c.peers.remove(b.cert);
		await settleAll(a, b, c);
		const [kept, out] = a.others().includes(b.cert) ? [b, c] : [c, b];
		expect([a.others(), kept.others(), out.others()]).toEqual([certs(kept), certs(a), []]);
	});

	// Inventory: Data loss — a pairing stopped half way doesn't count as a removal when the two pair again.
	test("a computer whose pairing stopped after the other took it in pairs again and keeps its others", async () => {
		const [a, b, q] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await sync(b, a);
		const { lines, cert } = await a.peers.invite();
		q.peers.join(cert, lines, "127.0.0.1");
		// a never kept q, and asked it to forget a
		q.peers.leaves(peerTokens(loadOrCreateTlsIdentity(a.dir), q.cert).theirs);
		expect(q.others()).not.toContain(a.cert);
		// a doesn't leave b on the way, not even for a moment
		const seen: string[][] = [];
		a.peers.on("change", () => seen.push(a.others()));
		await pair(a, q);
		expect(seen.filter((others) => !others.includes(b.cert))).toEqual([]);
		expect(a.others()).toEqual(certs(b, q));
		await settleAll(a, b, q);
		expect(b.others()).toEqual(certs(a, q));
		expect(q.others()).toEqual(certs(a, b));
	});

	test("a computer named before it pairs keeps the name, and pairs under it", async () => {
		const [a, b] = [computer(1), computer(2)];
		a.peers.rename(undefined, "Office");
		expect(a.peers.computers()).toMatchObject([{ name: "Office", isThis: true }]);
		await pair(a, b);
		expect(b.peers.computers().find((c) => !c.isThis)?.name).toBe("Office");
		// and after a restart
		a.peers.stop();
		const again = computer(1, a.dir);
		expect(again.peers.computers().find((c) => c.isThis)?.name).toBe("Office");
	});

	// Inventory: Security — a computer removed while another was off isn't let in there before that one asked the others.
	test("a starting computer lets no other in until its first round asked them what they know", async () => {
		const [a, b] = [computer(1), computer(2)];
		await pair(a, b);
		const presented = b.peers.peers().peers.find((p) => p.cert === a.cert)!.token;
		// a panel's token b was given through its own, which a removal of b takes back with it
		const given = a.auth.issuePanelToken("test.held", presented);
		a.peers.stop();
		const again = computer(1, a.dir);
		for (const token of [presented, given]) {
			expect(again.auth.matchToken(token)).toBeNull();
			expect(again.auth.isHeldPeer(token)).toBe(true);
		}
		await again.peers.start();
		// b is asked (and is off): then it is let in, with the tokens it had
		await waitFor("the first round to be over", () => again.auth.matchToken(presented) !== null);
		expect(again.auth.isHeldPeer(presented)).toBe(false);
		expect(again.auth.matchToken(given)?.panelId).toBe("test.held");
		// b, and the panel's token it was given
		expect(again.letsIn()).toBe(2);
	});

	// Inventory: Security — a removal counts as heard only once the other kept it.
	test("a computer that can't keep what it's handed says so, and isn't counted as told", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		await sync(b, a);
		void a.peers.remove(b.cert); // quiet: only its lines are handed on here, by hand
		// c's list can't be written: a's lines, the removal of b among them, aren't kept there
		const file = path.join(c.dir, "shared.json");
		fs.rmSync(file);
		fs.mkdirSync(file);
		const token = a.peers.peers().peers.find((p) => p.cert === c.cert)!.token;
		const { lines } = await a.peers.invite();
		await expect(c.peers.sync(token, lines, "127.0.0.1")).rejects.toThrow();
		expect(c.others()).toEqual(certs(a, b));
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

	test("a computer removed while it was pairing with another isn't paired half way", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, c);
		const { lines, cert } = await a.peers.invite();
		// asked what joining adds, and meanwhile c removes it
		c.peers.remove(a.cert);
		(a.peers as unknown as { take(lines: SharedLine[]): void }).take([c.peers.removedLine(a.peers.peers().peers[0]!.token)!]);
		expect(a.others()).toEqual([]);
		const answer = b.peers.join(cert, lines, "127.0.0.1");
		await expect(a.peers.keep(answer, b.cert, { host: "127.0.0.1", port: 1 })).rejects.toThrow("Try again");
		expect(a.others()).toEqual([]);
		// nothing of it is kept here, where it answered included
		expect(Object.keys(JSON.parse(fs.readFileSync(path.join(a.dir, "peers.json"), "utf8")).reach)).not.toContain(printOf(b.cert));
		await pair(a, b);
		expect(a.others()).toContain(b.cert);
		expect(b.others()).toContain(a.cert);
	});

	// Inventory: Data loss — Home stays the group's when a computer it removed, and that hasn't heard, joins again.
	test("a removed computer that rejoins before hearing it takes the group's Home, however far its own got", async () => {
		const [a, j, t, u] = [computer(1), computer(2), computer(3), computer(4)];
		const home = (widgetId: string) => ({ version: 2, items: [{ id: widgetId, widgetId }] });
		a.peers.setHome("window", home("groups"));
		await pair(j, a);
		a.peers.remove(j.cert);
		// it hasn't heard: it pairs into two other groups, whose Homes it takes, each a life further on
		t.peers.setHome("window", home("t"));
		await pair(j, t);
		u.peers.setHome("window", home("u"));
		await pair(j, u);
		expect(j.peers.home().window).toEqual(home("u"));
		// back to the first, which knows it as removed: a fresh start, with only itself brought
		await pair(j, a);
		expect(a.peers.home().window).toEqual(home("groups"));
		expect(j.peers.home().window).toEqual(home("groups"));
	});

	test("a joining computer's line with a life that is no count changes nothing here", async () => {
		const [a, b] = [computer(1), computer(2)];
		const { lines, cert } = await a.peers.invite();
		await b.peers.invite();
		b.peers.join(cert, [...lines, { key: b.key, value: {}, by: "x", count: 1, life: 1e20, gone: true }], "127.0.0.1");
		const again = new SharedList(path.join(b.dir, "shared.json"), () => true);
		expect(again.get(b.key)).toMatchObject({ life: 1 });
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

	// Inventory: Data loss — a panel added again on a computer alone isn't removed by what it removed before.
	test("a panel removed and added again counts as added, with no other computer left too", async () => {
		const [a, b] = [computer(1), computer(2)];
		await pair(a, b);
		a.peers.addPanel("test.notes", "1.0.0");
		a.peers.remove(b.cert);
		a.peers.removePanel("test.notes");
		expect(a.peers.panels().get("test.notes")).toBeNull();
		a.peers.addPanel("test.notes", "1.0.0");
		expect(a.peers.panels().get("test.notes")).toEqual({ version: "1.0.0" });
	});

	test("a panel's line that makes no sense isn't taken in by pairing", async () => {
		const [a, b] = [computer(1), computer(2)];
		const { lines, cert } = await a.peers.invite();
		await b.peers.invite();
		b.peers.addPanel("test.notes", "1.0.0");
		const panel = (key: string, value: unknown): SharedLine => ({ key, value, by: "x", count: 1, life: 1 });
		b.peers.join(cert, [...lines, panel("panel/../x", { version: "1.0.0" }), panel("panel/test.odd", "yes"), panel("panel/test.unversioned", {})], "127.0.0.1");
		expect([...b.peers.panels().keys()].filter((id) => id !== "test.notes")).toEqual([]);
		expect(() => b.peers.join(a.cert, [], "127.0.0.1")).toThrow("didn't say who it is");
	});

	// Inventory: Updates — a v0.4 computer's panel lines, which name no version, stand, and a computer that has the panel raises them.
	test("a v0.4 computer's panel line stands without a version until one that has the panel names it", async () => {
		const [a, b] = [computer(1), computer(2)];
		const { lines, cert } = await a.peers.invite();
		await b.peers.invite();
		const v04 = (key: string, gone?: true): SharedLine => ({ key, value: true, by: "x", count: 1, life: 1, ...(gone ? { gone } : {}) });
		b.peers.join(cert, [...lines, v04("panel/test.old"), v04("panel/test.removed", true)], "127.0.0.1");
		expect(b.peers.panels().get("test.old")).toEqual({ version: null });
		// what a v0.4 computer removed stays removed
		expect(b.peers.panels().get("test.removed")).toBeNull();
		b.peers.raisePanel("test.old", "1.0.0");
		expect(b.peers.panels().get("test.old")).toEqual({ version: "1.0.0" });
		// and its list, read back after the update to v0.5, keeps them
		b.peers.stop();
		expect(new SharedList(path.join(b.dir, "shared.json"), () => true).get("panel/test.removed")).toMatchObject({ gone: true });
	});

	describe("the panel keeper", () => {
		/** the engine as the keeper sees it: what is installed here, and what it was asked to do */
		function engine(installed: Record<string, string>) {
			const changed = new Set<() => void>();
			const fake = {
				installed,
				asked: [] as string[],
				installedPanels: () => Object.entries(fake.installed).map(([id, version]) => ({ id, version })),
				panelPlace: (id: string) => (id in fake.installed ? "installed" : null),
				installedPanelVersion: (id: string) => fake.installed[id] ?? null,
				onPanelsChanged: (listener: () => void) => (changed.add(listener), () => changed.delete(listener)),
				panelsChanged: () => { for (const listener of changed) listener(); },
				installPanel: async (id: string) => void fake.asked.push(`install ${id}`),
				// the update lands: the next look finds nothing due
				updatePanel: async (id: string, expected: { atLeast?: string }) => {
					fake.asked.push(`update ${id}`);
					fake.installed[id] = expected.atLeast!;
					return { panel: {} };
				},
				uninstallPanel: async (id: string) => {
					fake.asked.push(`remove ${id}`);
					delete fake.installed[id];
				},
			};
			return fake;
		}
		const keepers: PanelKeeper[] = [];
		afterEach(() => {
			for (const keeper of keepers.splice(0)) keeper.stop();
		});
		function keep(peers: Peers, fake: ReturnType<typeof engine>): PanelKeeper {
			const keeper = new PanelKeeper({ peers, engine: fake as unknown as PaperCraneEngine, onRemoved: () => undefined });
			keepers.push(keeper);
			keeper.start();
			return keeper;
		}

		// Inventory: Updates — a panel installed older on purpose isn't updated back, here or by the others.
		test("a release installed older on purpose isn't updated back by this computer or raised back by another", async () => {
			const [a, b] = [computer(1), computer(2)];
			await pair(a, b);
			a.peers.addPanel("test.notes", "1.1.0");
			await sync(b, a);
			const here = engine({ "test.notes": "1.1.0" });
			const there = engine({ "test.notes": "1.1.0" });
			const keeper = keep(a.peers, here);
			keep(b.peers, there);

			// as panel:install with allowDowngrade does it: the install says the panels changed as it lands, then the line hears of it
			await keeper.installHere("test.notes", true, async () => {
				here.installed["test.notes"] = "1.0.0";
				here.panelsChanged();
				return { version: "1.0.0" };
			});
			await sync(b, a);
			there.panelsChanged();
			await sync(a, b);
			expect(a.peers.panels().get("test.notes")).toEqual({ version: "1.0.0" });
			expect(b.peers.panels().get("test.notes")).toEqual({ version: "1.0.0" });
			expect(here.asked).toEqual([]);
			expect(there.asked).toEqual([]);

			// a release newer than either, installed there, reaches here as before
			there.installed["test.notes"] = "1.2.0";
			there.panelsChanged();
			await sync(a, b);
			await waitFor("this computer to update to 1.2.0", () => here.installed["test.notes"] === "1.2.0");
			expect(here.asked).toEqual(["update test.notes"]);
		});

		// Inventory: Data loss — a panel removed elsewhere and installed again here stays, with no remove in between.
		test("a panel removed on another computer and installed again here isn't removed first", async () => {
			const [a, b] = [computer(1), computer(2)];
			await pair(a, b);
			a.peers.addPanel("test.notes", "1.0.0");
			a.peers.removePanel("test.notes");
			const here = engine({});
			const keeper = keep(a.peers, here);
			await keeper.installHere("test.notes", false, async () => {
				here.installed["test.notes"] = "1.0.0";
				here.panelsChanged();
				return { version: "1.0.0" };
			});
			expect(a.peers.panels().get("test.notes")).toEqual({ version: "1.0.0" });
			expect(here.asked).toEqual([]);
		});

		// Inventory: Updates — an update rolled back keeps what every computer runs, and says why it failed.
		test("an update whose release is rolled back leaves the line where it was, and its failure shows", async () => {
			const [a, b] = [computer(1), computer(2)];
			await pair(a, b);
			a.peers.addPanel("test.notes", "1.1.0");
			const here = engine({ "test.notes": "1.0.0" });
			// the new release lands, its service doesn't start, and the one before is put back
			here.updatePanel = async (id: string) => {
				here.asked.push(`update ${id}`);
				here.installed[id] = "1.1.0";
				here.panelsChanged();
				here.installed[id] = "1.0.0";
				here.panelsChanged();
				throw new Error("its service didn't start");
			};
			const keeper = keep(a.peers, here);
			await waitFor("the update to fail", () => keeper.failures().length === 1);
			expect(keeper.failures()).toEqual([{ id: "test.notes", error: "its service didn't start" }]);
			expect(a.peers.panels().get("test.notes")).toEqual({ version: "1.1.0" });
		});

		// Inventory: Core contract — what is installed is read once, not on every event the keeper hears, and again once it changes.
		test("the installed panels are read once until the panels here or their folder change", () => {
			const dir = dataDir();
			const install = (id: string, version: string) => {
				fs.mkdirSync(path.join(dir, "panels", id), { recursive: true });
				fs.writeFileSync(path.join(dir, "panels", id, "manifest.json"), JSON.stringify({ id, name: id, version }));
			};
			install("test.notes", "1.0.0");
			const real = new PaperCraneEngine(dir);
			const first = real.installedPanels();
			expect(first).toEqual([{ id: "test.notes", version: "1.0.0" }]);
			expect(real.installedPanels()).toBe(first);
			// a release installed in place, which only the engine sees
			fs.writeFileSync(path.join(dir, "panels", "test.notes", "manifest.json"), JSON.stringify({ id: "test.notes", name: "test.notes", version: "1.1.0" }));
			expect(real.installedPanels()).toBe(first);
			real.panelsChanged();
			expect(real.installedPanels()).toEqual([{ id: "test.notes", version: "1.1.0" }]);
			// a panel folder put there by hand
			install("test.clock", "2.0.0");
			const folder = path.join(dir, "panels");
			const later = new Date(fs.statSync(folder).mtimeMs + 5_000);
			fs.utimesSync(folder, later, later);
			expect([...real.installedPanels()].sort((x, y) => x.id.localeCompare(y.id))).toEqual([{ id: "test.clock", version: "2.0.0" }, { id: "test.notes", version: "1.1.0" }]);
		});

		// Inventory: Updates — a computer paired with a newer release than the others run raises them to it.
		test("a computer paired with a newer release raises the others to it", async () => {
			const [a, b] = [computer(1), computer(2)];
			await pair(a, b);
			a.peers.addPanel("test.notes", "1.0.0");
			const there = engine({ "test.notes": "1.1.0" });
			keep(b.peers, there);
			await sync(b, a);
			expect(b.peers.panels().get("test.notes")).toEqual({ version: "1.1.0" });
		});
	});

	// Inventory: Security — a code that was entered leaves nothing behind when nobody joins.
	test("what a code let in is over when nobody joined in time", async () => {
		jest.useFakeTimers();
		try {
			const a = computer(1);
			const { code } = await a.peers.showCode();
			const { request, finish } = await proveCode(code);
			const begun = await a.auth.beginPairing(request, "");
			if ("error" in begun) throw new Error(begun.error);
			expect(a.auth.pair(begun, finish(begun.response, ""))).toHaveProperty("token");
			expect(a.letsIn()).toBe(1);
			// the dialog that showed it closes meanwhile
			a.peers.hideCode();
			jest.advanceTimersByTime(10 * 60_000);
			expect(a.letsIn()).toBe(0);
			expect(a.peers.codeStatus()).toEqual({ waiting: false, paired: null });
		} finally {
			jest.useRealTimers();
		}
	});

	// Inventory: Security — what a code let in ends when it should, even for a daemon that ended first.
	test("what a code let in is over by its time after a restart, and isn't kept", async () => {
		let now = Date.now();
		const a = computer(1);
		const { code } = await a.peers.showCode();
		const { request, finish } = await proveCode(code);
		const begun = await a.auth.beginPairing(request, "");
		if ("error" in begun) throw new Error(begun.error);
		const entered = a.auth.pair(begun, finish(begun.response, ""));
		if ("error" in entered) throw new Error(entered.error);
		// the daemon is killed before its timer runs: the next one reads what it saved
		const before = new PaperCraneAuth(false, a.dir, () => now);
		expect(before.matchToken(entered.token)).not.toBeNull();
		now = Date.now() + 10 * 60_000;
		expect(before.matchToken(entered.token)).toBeNull();
		const after = new PaperCraneAuth(false, a.dir, () => now);
		expect(after.matchToken(entered.token)).toBeNull();
		expect(after.getAuthorizedClients()).toEqual([]);
	});

	// Inventory: Security — a computer that left lets none of the others in, whichever of its writes a kill stopped.
	test("a computer killed between leaving's writes lets none of the others in when it starts", async () => {
		const [a, b, c] = [computer(1), computer(2), computer(3)];
		await pair(a, b);
		await pair(a, c);
		expect(a.letsIn()).toBe(2);
		a.peers.stop();
		// the list was cut down to its own line, and the tokens weren't taken back yet
		const file = path.join(a.dir, "shared.json");
		const { lines } = JSON.parse(fs.readFileSync(file, "utf8")) as { lines: SharedLine[] };
		fs.writeFileSync(file, JSON.stringify({ lines: lines.filter((l) => l.key === a.key).map((l) => ({ ...l, gone: true, count: l.count + 100 })) }));
		const again = computer(1, a.dir);
		expect(again.letsIn()).toBe(2);
		await again.peers.start();
		expect(again.others()).toEqual([]);
		expect(again.letsIn()).toBe(0);
	});

	// Inventory: Security — a list too large for a pairing socket is refused with a reason, and the network closes again.
	test("a computer whose list won't fit a pairing says so, and doesn't stay open", async () => {
		const a = computer(1);
		let closed = 0;
		(a.peers as unknown as { options: { network: { close(): Promise<void> } } }).options.network.close = async () => { closed++; };
		// names past ASCII count as the bytes they take
		const wide = "📁".repeat(120);
		for (let i = 0; i < 400; i++) {
			const id = `d-${i.toString(16).padStart(12, "0")}`;
			a.peers.putLocation({ id, label: "📁", rev: "1", kind: "s3", s3: { endpoint: wide, region: wide, bucket: wide, prefix: wide, accessKeyId: wide, pathStyle: false } });
		}
		closed = 0;
		await expect(a.peers.invite()).rejects.toThrow("too large to pair");
		expect(closed).toBe(1);
	});

	// Inventory: Security — a removal that was saved is finished, however the computer ended.
	test("a computer that ended before it left leaves when it starts", async () => {
		const [a, b] = [computer(1), computer(2)];
		await pair(a, b);
		b.peers.stop();
		const file = path.join(b.dir, "shared.json");
		const { lines } = JSON.parse(fs.readFileSync(file, "utf8")) as { lines: SharedLine[] };
		fs.writeFileSync(file, JSON.stringify({ lines: lines.map((l) => (l.key === b.key ? { ...l, gone: true, count: l.count + 100 } : l)) }));
		const again = computer(2, b.dir);
		expect(again.others()).toEqual(certs(a));
		await again.peers.start();
		expect(again.others()).toEqual([]);
		expect(again.letsIn()).toBe(0);
		expect(again.peers.peers().over).toHaveLength(1);
	});

	test("what each computer answered from is kept aside when it isn't that, and the pairings stay", async () => {
		for (const text of ["null", '{"reach":{"x":null}}', '{"over":{}}']) {
			const [a, b] = [computer(1), computer(2)];
			await pair(a, b);
			a.peers.stop();
			fs.writeFileSync(path.join(a.dir, "peers.json"), text);
			const again = computer(1, a.dir);
			expect(again.others()).toEqual(certs(b));
			expect(fs.readdirSync(a.dir).some((name) => name.startsWith("peers.json.corrupt-") && fs.readFileSync(path.join(a.dir, name), "utf8") === text)).toBe(true);
		}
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

// Inventory: Security — the port is open exactly while it's used, in whatever order it was asked to open and close.
test("a close asked for while the port opens doesn't close it under what uses it", async () => {
	const dir = tempDir();
	const port = new NetworkPort({ dir, preferredPort: 0, serve: () => undefined, own: () => null, refusal: null, advertise: null, onChange: () => undefined });
	let used = false;
	const opening = port.open().then(() => { used = true; });
	await Promise.all([opening, port.close(() => used)]);
	expect(port.current()).not.toBeNull();
	expect(port.isKept()).toBe(true);
	used = false;
	await port.close(() => used);
	expect(port.current()).toBeNull();
	expect(port.isKept()).toBe(false);
	port.stop();
});

test("a kept port that isn't one is set aside, and the network port opens", async () => {
	const dir = tempDir();
	fs.writeFileSync(path.join(dir, "network.json"), "null");
	const port = new NetworkPort({ dir, preferredPort: 0, serve: () => undefined, own: () => null, refusal: null, advertise: null, onChange: () => undefined });
	await port.open();
	expect(port.current()).not.toBeNull();
	expect(port.isKept()).toBe(true);
	expect(fs.readdirSync(dir).some((name) => name.startsWith("network.json.corrupt-"))).toBe(true);
	port.stop();
});

// Inventory: Core contract — the address a person types on the other computer is one it can reach.
test("the address shown is the network's, not a container's or virtual machine's listed before it", () => {
	const at = (address: string) => [{ address, family: "IPv4", internal: false }];
	for (const name of ["docker0", "podman0", "br-5f2a91", "veth12", "virbr0", "vmnet8", "vboxnet0", "vEthernet (WSL)"]) {
		expect(selectNetworkIp({ [name]: at("172.17.0.1"), wlan0: at("192.168.1.20") })).toBe("192.168.1.20");
	}
	// a person's own bridge is a network
	expect(selectNetworkIp({ br0: at("192.168.1.20"), eth1: at("10.0.0.5") })).toBe("192.168.1.20");
});
