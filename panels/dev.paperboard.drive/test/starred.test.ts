// The stars Drive keeps: they last across restarts, follow what they're on
// when it's renamed, moved, trashed and put back, go when it is deleted for
// good, and are never saved over when their file can't be read.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { Stars } from "../src/lib/starred";
import { openDrive } from "./helpers/drive";

async function stars() {
    const t = await openDrive();
    const file = path.join(t.outside, "starred.json");
    const unread: (string | null)[] = [];
    const kept = new Stars(file, (error) => unread.push(error && error.message));
    await kept.open();
    const listed = async (on = kept) => (await on.list(async (place) => (place === "drive" ? t.drive : null))).map(({ place, entry }) => `${place}:${entry.path}`);
    return { ...t, file, kept, listed, unread };
}

describe("Drive's stars", () => {
    test("are kept across a restart, the last one starred first", async () => {
        const { kept, put, file, listed } = await stars();
        put("a.txt");
        put("Photos/b.jpg");
        expect(await kept.set("drive", ["a.txt"], true)).toBe(true);
        expect(await kept.set("drive", ["Photos"], true)).toBe(true);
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

    test("go into the trash with their file, so a new file of the same name has none, and come back where it lands", async () => {
        const { kept, put, drive, file, listed } = await stars();
        put("report.pdf", "old");
        put("Photos/beach.jpg");
        await kept.set("drive", ["report.pdf", "Photos/beach.jpg"], true);
        const [report, photos] = await drive.toTrash(["report.pdf", "Photos"]);
        await kept.trashed("drive", [
            { path: "report.pdf", id: report! },
            { path: "Photos", id: photos! },
        ]);
        put("report.pdf", "new");
        expect(await listed()).toEqual([]);
        // it comes back beside the newcomer, with its star; the newcomer has none
        const [back] = await drive.putBack([report!]);
        expect(back).toBe("report 2.pdf");
        await kept.putBack("drive", [{ id: report!, path: back! }]);
        expect(await listed()).toEqual(["drive:report 2.pdf"]);
        // deleted for good from the trash, it takes its stars along
        await drive.trash.remove([photos!]);
        expect(await kept.removed("drive", [photos!])).toBe(true);
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([{ place: "drive", path: "report 2.pdf" }]);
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

    test("one moved onto another starred one is listed once", async () => {
        const { kept, put, listed } = await stars();
        put("dest/a.txt");
        await kept.set("drive", ["a.txt", "dest/a.txt"], true);
        await kept.moved({ place: "drive", path: "a.txt" }, { place: "drive", path: "dest/a.txt" });
        expect(await listed()).toEqual(["drive:dest/a.txt"]);
    });

    test("a file that can't be read is never saved over, and is used again once it's mended", async () => {
        const { file, put, unread } = await stars();
        put("a.txt");
        fs.writeFileSync(file, "{ not json");
        const kept = new Stars(file, (error) => unread.push(error && "unread"));
        await expect(kept.open()).rejects.toThrow("can't be read");
        await expect(kept.set("drive", ["a.txt"], true)).rejects.toThrow("can't read");
        await expect(kept.list(async () => null)).rejects.toThrow("can't read");
        expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
        fs.writeFileSync(file, JSON.stringify([{ place: "drive", path: "b.txt" }]));
        expect(await kept.set("drive", ["a.txt"], true)).toBe(true);
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([
            { place: "drive", path: "a.txt" },
            { place: "drive", path: "b.txt" },
        ]);
        expect(unread.at(-1)).toBeNull();
    });

    test("a star whose save failed isn't taken as kept: asking again saves it", async () => {
        const { outside, put } = await stars();
        put("a.txt");
        const file = path.join(outside, "later.json");
        const kept = new Stars(file);
        await kept.open();
        // a folder where the file goes: the write can't land
        fs.mkdirSync(file);
        await expect(kept.set("drive", ["a.txt"], true)).rejects.toThrow();
        fs.rmdirSync(file);
        expect(await kept.set("drive", ["a.txt"], true)).toBe(true);
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([{ place: "drive", path: "a.txt" }]);
    });
});
