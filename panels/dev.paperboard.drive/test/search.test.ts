// Searching by name, and the recent files.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { Drive } from "../src/lib/drive";
import { Recents } from "../src/lib/recents";
import { FOUND_MAX, search } from "../src/lib/search";
import { openDrive } from "./helpers/drive";

async function find(query: string, ...places: Parameters<typeof search>[1]) {
    const found: string[] = [];
    const more = await search(query, places, (place, entries) => found.push(...entries.map((e) => `${place}:${e.path}`)), new AbortController().signal);
    return { found, more };
}

describe("a search", () => {
    test("finds every word, in any case, the nearest to the top first", async () => {
        const { drive, root, put } = await openDrive();
        put("Trips/2026/Beach photo.JPG");
        put("beach.txt");
        put("Trips/Beach/other.txt");
        put("photo of a beach.png");
        await drive.toTrash(["beach.txt"]);
        fs.symlinkSync(root, path.join(root, "loop"));
        expect((await find("beach", { place: "a", drive, folder: "" })).found).toEqual(["a:photo of a beach.png", "a:Trips/Beach", "a:Trips/2026/Beach photo.JPG"]);
        expect((await find("Photo BEACH", { place: "a", drive, folder: "Trips" })).found).toEqual(["a:Trips/2026/Beach photo.JPG"]);
        expect((await find("  ", { place: "a", drive, folder: "" })).found).toEqual([]);
    });

    test("a place inside another is looked through once", async () => {
        const { drive, root, put } = await openDrive();
        put("Linked/beach.txt");
        const inner = new Drive(path.join(root, "Linked"));
        await inner.open();
        expect((await find("beach", { place: "a", drive, folder: "" }, { place: "b", drive: inner, folder: "" })).found).toEqual(["b:beach.txt"]);
    });

    test("stops at the most it tells, and says there was more", async () => {
        const { drive, root } = await openDrive();
        for (let i = 0; i <= FOUND_MAX; i++) fs.writeFileSync(path.join(root, `n${i}`), "");
        const { found, more } = await find("n", { place: "a", drive, folder: "" });
        expect(found.length).toBe(FOUND_MAX);
        expect(more).toBe(true);
    });

    test("one that's stopped finds no more", async () => {
        const { drive, put } = await openDrive();
        put("a/b/beach.txt");
        const stop = new AbortController();
        stop.abort();
        const found: unknown[] = [];
        expect(await search("beach", [{ place: "a", drive, folder: "" }], (_p, entries) => found.push(entries), stop.signal)).toBe(false);
        expect(found).toEqual([]);
    });
});

describe("the recent files", () => {
    test("are the last ones first, once each, and only those that are there", async () => {
        const { drive, root, outside, put } = await openDrive();
        put("a.txt");
        put("b.txt");
        put("Dir/c.txt");
        const file = path.join(outside, "recents.json");
        const recents = new Recents(file);
        await recents.open();
        await recents.add("drive", ["a.txt"], 1);
        await recents.add("drive", ["b.txt", "Dir"], 2);
        await recents.add("drive", ["a.txt"], 3);
        await recents.add("gone", ["x.txt"], 4);
        const again = new Recents(file);
        await again.open();
        const open = async (place: string) => (place === "drive" ? drive : null);
        expect((await again.list(open)).map(({ entry, at }) => [entry.path, at])).toEqual([["a.txt", 3], ["b.txt", 2]]);
        fs.rmSync(path.join(root, "a.txt"));
        expect((await again.list(open)).map(({ entry }) => entry.path)).toEqual(["b.txt"]);
    });

    test("keep a hundred, and one opened again doesn't cost one", async () => {
        const { outside } = await openDrive();
        const file = path.join(outside, "recents.json");
        const recents = new Recents(file);
        await recents.open();
        await recents.add("drive", Array.from({ length: 101 }, (_, i) => `${i}.txt`));
        await recents.add("drive", ["5.txt"]);
        const kept = JSON.parse(fs.readFileSync(file, "utf8")) as { path: string }[];
        expect(kept).toHaveLength(100);
        expect(kept[0]!.path).toBe("5.txt");
    });
});
