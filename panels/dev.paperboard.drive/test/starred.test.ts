// The stars Drive keeps: they last across restarts, follow what they're on
// when it's renamed or moved, and go when it is deleted for good.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { Stars } from "../src/lib/starred";
import { openDrive } from "./helpers/drive";

async function stars() {
    const t = await openDrive();
    const file = path.join(t.outside, "starred.json");
    const kept = new Stars(file);
    await kept.open();
    const listed = async (on = kept) => (await on.list(async (place) => (place === "drive" ? t.drive : null))).map(({ place, entry }) => `${place}:${entry.path}`);
    return { ...t, file, kept, listed };
}

describe("Drive's stars", () => {
    test("are kept across a restart, the last one starred first", async () => {
        const { kept, put, file, listed } = await stars();
        put("a.txt");
        put("Photos/b.jpg");
        expect(await kept.set("drive", ["a.txt"], true)).toBe(true);
        expect(await kept.set("drive", ["Photos"], true)).toBe(true);
        // starring again changes nothing to tell
        expect(await kept.set("drive", ["Photos"], true)).toBe(false);
        const again = new Stars(file);
        await again.open();
        expect(await listed(again)).toEqual(["drive:Photos", "drive:a.txt"]);
        expect(await kept.set("drive", ["a.txt"], false)).toBe(true);
        expect(await listed()).toEqual(["drive:Photos"]);
    });

    test("follow a folder that moves, with the stars of what it holds", async () => {
        const { kept, put, drive, listed } = await stars();
        put("Photos/2024/beach.jpg");
        await kept.set("drive", ["Photos", "Photos/2024/beach.jpg"], true);
        await drive.rename("Photos", "Pictures");
        expect(await kept.moved({ place: "drive", path: "Photos" }, { place: "drive", path: "Pictures" })).toBe(true);
        expect(await listed()).toEqual(["drive:Pictures", "drive:Pictures/2024/beach.jpg"]);
        // a name that only begins the same isn't inside it
        await kept.set("drive", ["Pictures"], false);
        put("Pictures-old/x.txt");
        await kept.set("drive", ["Pictures-old/x.txt"], true);
        await kept.moved({ place: "drive", path: "Pictures" }, { place: "other", path: "Moved" });
        expect(await listed()).toEqual(["drive:Pictures-old/x.txt"]);
    });

    test("go when what they're on is deleted for good, and wait while its place is away", async () => {
        const { kept, put, file, listed } = await stars();
        put("Photos/beach.jpg");
        put("keep.txt");
        await kept.set("drive", ["Photos/beach.jpg", "keep.txt"], true);
        await kept.set("disk", ["elsewhere.txt"], true);
        expect(await kept.deleted("drive", ["Photos"])).toBe(true);
        // the disk is out: its star isn't shown, and isn't lost
        expect(await listed()).toEqual(["drive:keep.txt"]);
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toContainEqual({ place: "disk", path: "elsewhere.txt" });
    });

    test("a file that can't be read is said, not taken as no stars", async () => {
        const { file } = await stars();
        fs.writeFileSync(file, "{ not json");
        await expect(new Stars(file).open()).rejects.toThrow();
        fs.writeFileSync(file, JSON.stringify([{ place: 1 }]));
        await expect(new Stars(file).open()).rejects.toThrow("can't be read");
    });
});
