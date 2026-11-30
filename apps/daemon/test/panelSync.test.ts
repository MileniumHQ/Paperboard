// What panels share: a list for each, and how two computers' lists become one.
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { PanelSync } from "../src/peers/panelSync";
import { tempDir } from "testkit/fs";

const NOTES = "test.notes";

function computer(by: string) {
	const dir = path.join(tempDir(), "sync");
	const sync = new PanelSync(dir);
	return { dir, sync, set: (name: string, value: unknown, panelId = NOTES) => sync.set(panelId, "notes", name, value, by), notes: () => sync.values(NOTES).notes ?? {} };
}
type Computer = ReturnType<typeof computer>;

/** as Peers does: the panels that differ are handed over, and answered */
function meet(from: Computer, to: Computer): string[] {
	const differ = to.sync.differing(from.sync.fingerprints());
	for (const panelId of differ) {
		to.sync.take(panelId, from.sync.lines(panelId));
		from.sync.take(panelId, to.sync.lines(panelId));
	}
	return differ;
}

describe("what panels share", () => {
	// Inventory: Data loss — what a panel shares reaches the others, the newest stands, and what was taken out stays out.
	test("is the same once two computers met, whatever each changed apart", () => {
		const [a, b] = [computer("a"), computer("b")];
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
		const a = computer("a");
		a.set("one", 1);
		a.set("one", 1, "test.other");
		expect(fs.readdirSync(a.dir).sort()).toEqual([`${NOTES}.json`, "test.other.json"]);
		const again = new PanelSync(a.dir);
		expect(again.values(NOTES)).toEqual({ notes: { one: 1 } });
		expect(again.fingerprints()).toEqual(a.sync.fingerprints());
		a.sync.forget(NOTES);
		expect(a.notes()).toEqual({});
		expect(fs.readdirSync(a.dir)).toEqual(["test.other.json"]);
	});

	test("a computer that was off doesn't bring back what was deleted", () => {
		const [a, b, off] = [computer("a"), computer("b"), computer("off")];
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
		const a = computer("a");
		a.sync.set(NOTES, "__proto__", "polluted", true, "a");
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(a.sync.values(NOTES)).toHaveProperty(["__proto__", "polluted"], true);
		expect(() => a.set("a/b", 1)).toThrow("no slash");
		expect(() => a.sync.set("../local/secrets", "f", "n", 1, "a")).toThrow("Invalid panel id");
		expect(() => a.sync.take("../local/secrets", [])).toThrow("Invalid panel id");
		expect(a.sync.differing({ "../local/secrets": "x" })).toEqual([NOTES]);
	});

	test("a panel has room of its own, and what it deleted takes none of it", () => {
		const a = computer("a");
		expect(() => a.set("big", "x".repeat(17_000))).toThrow("16 KB");
		expect(() => a.set("none", undefined)).toThrow("missing");
		for (let i = 0; i < 200; i++) a.set(`n${i}`, i);
		expect(() => a.set("one more", 1)).toThrow("at most 200");
		// one it has can still change, and another panel has its own room
		a.set("n1", "changed");
		a.set("n1", 1, "test.other");
		expect(a.notes().n1).toBe("changed");
		a.set("n2", null);
		for (let i = 0; i < 510; i++) {
			a.set(`t${i}`, i);
			a.set(`t${i}`, null);
		}
		expect(a.sync.lines(NOTES).filter((line) => line.gone).length).toBe(500);
		expect(Object.keys(a.notes()).length).toBe(199);
	});

	test("a thousand panels each have all of theirs", () => {
		const [a, b] = [computer("a"), computer("b")];
		for (let i = 0; i < 1000; i++) a.set("one", i, `test.panel${i}`);
		expect(meet(a, b).length).toBe(1000);
		expect(b.sync.values("test.panel999")).toEqual({ notes: { one: 999 } });
		expect(meet(a, b)).toEqual([]);
	});
});
