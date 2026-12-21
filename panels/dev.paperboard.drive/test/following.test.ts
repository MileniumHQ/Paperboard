// Stars follow what Drive did to their files, as the service and its blocks
// wire them: what went to the trash with a folder it was in, what came back
// before a put back failed partway, and what the 30-day sweep deleted.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { following } from "../src/lib/following";
import { Stars } from "../src/lib/starred";
import { KEPT_MS } from "../src/lib/trash";
import { openDrive } from "./helpers/drive";

async function setup() {
    const t = await openDrive();
    const stars = new Stars(path.join(t.outside, "starred.json"));
    await stars.open();
    const listed = async () => (await stars.list(async (place) => (place === "drive" ? t.drive : null))).map(({ entry }) => entry.path);
    return { ...t, stars, listed, follows: following([{ marks: stars, follow: async (change) => void (await change) }]) };
}

describe("Stars following Drive", () => {
    test("go to the trash with the folder they're in, chosen with it, and come back with it", async () => {
        const { stars, put, drive, listed, follows } = await setup();
        put("Photos/beach.jpg");
        put("notes.md");
        await stars.set("drive", ["Photos/beach.jpg", "notes.md"], true);
        // ids come for the outermost of what's chosen only
        const ids = await follows.toTrash("drive", drive, ["Photos/beach.jpg", "Photos", "notes.md"]);
        expect(ids).toHaveLength(2);
        expect(await listed()).toEqual([]);
        await follows.putBack("drive", drive, ids);
        expect(await listed()).toEqual(["Photos/beach.jpg", "notes.md"]);
    });

    test("a put back that fails partway keeps the stars of what came back", async () => {
        const { stars, put, drive, listed, follows } = await setup();
        put("a.txt");
        put("b.txt");
        await stars.set("drive", ["a.txt", "b.txt"], true);
        const [a, b] = await follows.toTrash("drive", drive, ["a.txt", "b.txt"]);
        // another window put b back meanwhile, without its star
        await drive.putBack([b!]);
        await expect(follows.putBack("drive", drive, [a!, b!])).rejects.toThrow("isn't in the trash");
        expect(await listed()).toEqual(["a.txt"]);
    });

    test("the 30-day sweep takes the stars of what it deletes", async () => {
        const { stars, put, drive, listed, follows, outside } = await setup();
        put("old.txt", "old");
        await stars.set("drive", ["old.txt"], true);
        await follows.toTrash("drive", drive, ["old.txt"]);
        await follows.sweep("drive", drive.trash, Date.now() + KEPT_MS + 60_000);
        expect(await drive.trash.list()).toEqual([]);
        // a new one of the same name has no star, and none is kept for the old one
        put("old.txt", "new");
        expect(await listed()).toEqual([]);
        expect(JSON.parse(fs.readFileSync(path.join(outside, "starred.json"), "utf8"))).toEqual([]);
    });
});
