// What panels share: a list for each, and how two computers' lists become one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PanelSync } from "../src/peers/panelSync";
import { tempDir } from "testkit/fs";
import { TEST_TIMEOUT_MS } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

const NOTES = "test.notes";

function computer(dir = path.join(tempDir(), "sync")) {
	const sync = new PanelSync(dir);
	return { dir, sync, set: (name: string, value: unknown, panelId = NOTES) => sync.set(panelId, "notes", name, value), notes: () => sync.values(NOTES).notes ?? {} };
}
type Computer = ReturnType<typeof computer>;

/** as Peers does: the panels that differ are handed over, and answered */
function meet(from: Computer, to: Computer): string[] {
	const differ = to.sync.differing(from.sync.fingerprints());
	for (const panelId of differ) {
		to.sync.take(panelId, from.sync.list(panelId));
		from.sync.take(panelId, to.sync.list(panelId));
	}
	return differ;
}

describe("what panels share", () => {
	// Inventory: Data loss — what a panel shares reaches the others, the newest stands, and what was taken out stays out.
	test("is the same once two computers met, whatever each changed apart", () => {
		const [a, b] = [computer(), computer()];
		a.set("one", { text: "before they met" });
		b.set("theirs", 1, "test.other");
		expect(meet(a, b).sort()).toEqual([NOTES, "test.other"]);
		expect(b.notes()).toEqual({ one: { text: "before they met" } });
		a.set("one", "a's");
		a.set("two", "a's too");
		meet(a, b);
		b.set("one", "b's");
		a.set("two", null);
		meet(b, a);
		expect(a.notes()).toEqual({ one: "b's" });
		expect(b.notes()).toEqual(a.notes());
		b.set("two", "back");
		meet(a, b);
		expect(a.notes()).toEqual({ one: "b's", two: "back" });
		// nothing is handed over while nothing differs
		expect(meet(a, b)).toEqual([]);
		expect(a.sync.values("test.other")).toEqual({ notes: { theirs: 1 } });
	});

	test("is a file for each panel, read back as it was", () => {
		const a = computer();
		a.set("one", 1);
		a.set("one", 1, "test.other");
		expect(fs.readdirSync(a.dir).sort()).toEqual([`${NOTES}.json`, "test.other.json"]);
		const again = new PanelSync(a.dir);
		expect(again.values(NOTES)).toEqual({ notes: { one: 1 } });
		expect(again.fingerprints()).toEqual(a.sync.fingerprints());
	});

	test("a list that can't be read now is left where it is, and is whole once it can be", () => {
		const a = computer();
		a.set("one", 1);
		const file = path.join(a.dir, `${NOTES}.json`);
		const whole = `${file}.whole`;
		fs.renameSync(file, whole);
		// a folder in its place: refused like a permission or disk error, for any account and system
		fs.mkdirSync(file);
		expect(() => new PanelSync(a.dir).values(NOTES)).toThrow();
		expect(fs.readdirSync(a.dir).filter((name) => name.includes(".corrupt-"))).toEqual([]);
		fs.rmdirSync(file);
		fs.renameSync(whole, file);
		expect(new PanelSync(a.dir).values(NOTES)).toEqual({ notes: { one: 1 } });
	});

	test("a computer that was off doesn't bring back what was deleted", () => {
		const [a, b, off] = [computer(), computer(), computer()];
		for (let i = 0; i < 3; i++) a.set(`n${i}`, i);
		meet(a, b);
		meet(a, off);
		a.set("n1", null);
		meet(a, b);
		meet(off, b);
		expect(off.notes()).toEqual({ n0: 0, n2: 2 });
		expect(meet(off, a)).toEqual([]);
	});

	// Inventory: Security — a panel's id names a file, and names are the panel's to choose.
	test("a name is only a name", () => {
		const a = computer();
		a.sync.set(NOTES, "__proto__", "polluted", true);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(a.sync.values(NOTES)).toHaveProperty(["__proto__", "polluted"], true);
		expect(() => a.set("a/b", 1)).toThrow("no slash");
		expect(() => a.sync.set("../local/secrets", "f", "n", 1)).toThrow("Invalid panel id");
		expect(() => a.sync.take("../local/secrets", { self: "0".repeat(16), lines: [], seen: {} })).toThrow("Invalid panel id");
		expect(a.sync.differing({ "../local/secrets": "x" })).toEqual([NOTES]);
	});

	test("a panel has room of its own, and what it deleted takes none of it", () => {
		const a = computer();
		expect(() => a.set("big", "x".repeat(17_000))).toThrow("16 KB");
		expect(() => a.set("none", undefined)).toThrow("missing");
		for (let i = 0; i < 200; i++) a.set(`n${i}`, i);
		expect(() => a.set("one more", 1)).toThrow("at most 200");
		// one it has can still change, and another panel has its own room
		a.set("n1", "changed");
		a.set("n1", 1, "test.other");
		expect(a.notes().n1).toBe("changed");
	});

	// Inventory: Data loss — what was deleted stays deleted, however much of it a computer missed.
	test("a computer that missed any number of deletions brings none of them back", () => {
		const [a, b, off] = [computer(), computer(), computer()];
		a.set("kept", 1);
		for (let i = 0; i < 150; i++) a.set(`n${i}`, i);
		meet(a, b);
		meet(a, off);
		for (let i = 0; i < 150; i++) a.set(`n${i}`, null);
		for (let i = 0; i < 700; i++) {
			a.set(`t${i}`, i);
			a.set(`t${i}`, null);
		}
		meet(a, b);
		meet(off, b);
		expect(off.notes()).toEqual({ kept: 1 });
		expect(meet(off, a)).toEqual([]);
		// nothing is kept of what was deleted
		expect(fs.statSync(path.join(a.dir, `${NOTES}.json`)).size).toBeLessThan(500);
	});

	test("one that was changed elsewhere while it was deleted stays", () => {
		const [a, b] = [computer(), computer()];
		a.set("one", 1);
		meet(a, b);
		a.set("one", null);
		b.set("one", 2);
		meet(a, b);
		expect([a.notes(), b.notes()]).toEqual([{ one: 2 }, { one: 2 }]);
	});

	test("all of it is taken out everywhere, by those that were off too, and it starts anew", () => {
		const [a, b, off] = [computer(), computer(), computer()];
		a.set("one", 1);
		meet(a, b);
		meet(a, off);
		expect(a.sync.clear(NOTES)).toBe(true);
		meet(a, b);
		meet(off, b);
		expect([b.notes(), off.notes()]).toEqual([{}, {}]);
		off.set("one", "again");
		meet(off, a);
		meet(b, a);
		expect(b.notes()).toEqual({ one: "again" });
	});

	// Inventory: Data loss — a lost or put-back file never takes the others' values with it.
	test("a computer that lost its file, or got an old copy of it back, loses and takes nothing", () => {
		const [a, b] = [computer(), computer()];
		const file = path.join(a.dir, `${NOTES}.json`);
		a.set("one", 1);
		const old = fs.readFileSync(file);
		for (let i = 0; i < 5; i++) a.set(`n${i}`, i);
		a.set("one", "newer");
		meet(a, b);
		const held = { one: "newer", n0: 0, n1: 1, n2: 2, n3: 3, n4: 4 };

		fs.writeFileSync(file, old);
		const restored = computer(a.dir);
		restored.set("since", "kept");
		meet(restored, b);
		meet(restored, b);
		expect(restored.notes()).toEqual({ ...held, since: "kept" });
		expect(b.notes()).toEqual(restored.notes());

		fs.rmSync(file);
		const lost = computer(a.dir);
		lost.set("anew", 1);
		meet(lost, b);
		expect(lost.notes()).toEqual({ ...held, since: "kept", anew: 1 });
		expect(b.notes()).toEqual(lost.notes());

		fs.writeFileSync(file, JSON.stringify({ self: "0".repeat(16), lines: [{ key: "nonsense" }], seen: {} }));
		const damaged = computer(a.dir);
		expect(damaged.notes()).toEqual({});
		meet(damaged, b);
		expect(damaged.notes()).toEqual(b.notes());
		expect(Object.keys(b.notes())).toHaveLength(8);
	});

	test("a list with a line that makes no sense is refused whole", () => {
		const [a, b] = [computer(), computer()];
		a.set("one", 1);
		const list = a.sync.list(NOTES);
		const [line] = list.lines;
		for (const bad of [{ ...line!, key: "a/b/c" }, { ...line!, count: line!.count + 1 }, { ...line!, by: "__proto__" }, { ...line!, value: "x".repeat(17_000) }]) {
			expect(() => b.sync.take(NOTES, { ...list, lines: [line!, bad] })).toThrow("none of it is taken");
		}
		expect(b.notes()).toEqual({});
	});

	test("four computers that met in any order agree", () => {
		// the same numbers every time
		let seed = 7;
		const pick = (below: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % below;
		const all = [computer(), computer(), computer(), computer()];
		for (let i = 0; i < 600; i++) {
			const one = all[pick(4)]!;
			const what = pick(10);
			if (what < 4) one.set(`n${pick(12)}`, i);
			else if (what < 6) one.set(`n${pick(12)}`, null);
			else meet(one, all[pick(4)]!);
		}
		for (const one of all) for (const other of all) meet(one, other);
		for (const one of all) expect(one.notes()).toEqual(all[0]!.notes());
		for (const one of all) for (const other of all) expect(meet(one, other)).toEqual([]);
	});

	test("a thousand panels each have all of theirs", () => {
		const [a, b] = [computer(), computer()];
		for (let i = 0; i < 1000; i++) a.set("one", i, `test.panel${i}`);
		expect(meet(a, b).length).toBe(1000);
		expect(b.sync.values("test.panel999")).toEqual({ notes: { one: 999 } });
		expect(meet(a, b)).toEqual([]);
	});
});
