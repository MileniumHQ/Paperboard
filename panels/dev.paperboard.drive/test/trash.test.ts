// The trash: what's deleted waits whole, goes back where it was without
// replacing anything, and leaves for good only when it's told to or is old.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { CannotTrash, KEPT_MS, TRASH_NAME } from "../src/lib/trash";
import { openDrive } from "./helpers/drive";

const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("the trash", () => {
    test("what's deleted leaves its folder, and goes back with all it held", async () => {
        const { drive, root, put } = await openDrive();
        put("Trip/day/one.txt", "one");
        put("a.txt", "a");
        const ids = await drive.toTrash(["Trip", "a.txt"]);
        expect(await drive.list("")).toEqual([]);
        expect(await drive.parts("")).toEqual([]);
        const list = await drive.trash.list();
        expect(list.map(({ path: was, kind }) => [was, kind]).sort()).toEqual([["Trip", "folder"], ["a.txt", "file"]]);
        expect(await drive.trash.measure()).toBe(true);
        expect((await drive.trash.list()).find(({ path: was }) => was === "Trip")!.size).toBe(3);
        expect(await drive.putBack(ids)).toEqual(["Trip", "a.txt"]);
        expect(read(root, "Trip/day/one.txt")).toBe("one");
        // nothing of its own is left behind
        expect(fs.readdirSync(root).sort()).toEqual(["Trip", "a.txt"]);
        await expect(drive.putBack([ids[0]!])).rejects.toThrow("isn't in the trash");
    });

    test("in Spanish, what's deleted goes back the same, and what isn't there anymore says so in Spanish", async () => {
        setLanguage("es-419");
        try {
            const { drive, root, put } = await openDrive();
            put("Viaje/uno.txt", "uno");
            const ids = await drive.toTrash(["Viaje"]);
            expect(await drive.list("")).toEqual([]);
            expect(await drive.putBack(ids)).toEqual(["Viaje"]);
            expect(read(root, "Viaje/uno.txt")).toBe("uno");
            await expect(drive.putBack(ids)).rejects.toThrow("ya no está en la papelera");
        } finally {
            setLanguage("en");
        }
    });

    test("what's chosen inside a chosen folder goes with it", async () => {
        const { drive, put } = await openDrive();
        put("Trip/one.txt", "one");
        expect(await drive.toTrash(["Trip/one.txt", "Trip"])).toHaveLength(1);
        expect((await drive.trash.list()).map((item) => item.path)).toEqual(["Trip"]);
    });

    test("something put back never replaces what has its name, and finds its folder made again", async () => {
        const { drive, root, put } = await openDrive();
        put("Docs/a.txt", "old");
        const [id] = await drive.toTrash(["Docs/a.txt"]);
        put("Docs/a.txt", "new");
        expect(await drive.putBack([id!])).toEqual(["Docs/a 2.txt"]);
        expect(read(root, "Docs/a.txt")).toBe("new");
        expect(read(root, "Docs/a 2.txt")).toBe("old");
        const [again] = await drive.toTrash(["Docs/a.txt"]);
        fs.rmSync(path.join(root, "Docs"), { recursive: true });
        expect(await drive.putBack([again!])).toEqual(["Docs/a.txt"]);
        expect(read(root, "Docs/a.txt")).toBe("new");
    });

    test("all of what's deleted goes, or none of it", async () => {
        const { drive, root, put } = await openDrive();
        put("a.txt", "a");
        put("b.txt", "b");
        const move = fs.renameSync;
        fs.renameSync = (from, to) => {
            if (String(from).endsWith("b.txt")) throw Object.assign(new Error("another disk"), { code: "EXDEV" });
            move(from, to);
        };
        try {
            await expect(drive.toTrash(["a.txt", "b.txt"])).rejects.toBeInstanceOf(CannotTrash);
        } finally {
            fs.renameSync = move;
        }
        expect(read(root, "a.txt")).toBe("a");
        expect(read(root, "b.txt")).toBe("b");
        expect(await drive.trash.list()).toEqual([]);
    });

    test("what is replaced waits there too", async () => {
        const { drive, root, put } = await openDrive();
        put("a.txt", "old");
        const arrival = await drive.receive("");
        fs.writeFileSync(path.join(arrival.dir, "a.txt"), "new");
        await arrival.land(path.join(arrival.dir, "a.txt"), "a.txt", "replace");
        await arrival.end();
        expect(read(root, "a.txt")).toBe("new");
        const [was] = await drive.trash.list();
        expect(was!.path).toBe("a.txt");
        expect(fs.readFileSync(drive.trash.find(was!.id).full, "utf8")).toBe("old");
    });

    test("goes after 30 days, and no sooner", async () => {
        const { drive, root, put } = await openDrive();
        put("a.txt", "a");
        await drive.toTrash(["a.txt"]);
        expect(await drive.trash.old(Date.now() + KEPT_MS - 60_000)).toEqual([]);
        expect((await drive.trash.list()).length).toBe(1);
        await drive.trash.remove(await drive.trash.old(Date.now() + KEPT_MS + 60_000));
        expect(fs.readdirSync(root)).toEqual([]);
    });

    test("its folder can't be reached as a file of the drive, and a note that names a way out is refused", async () => {
        const { drive, root, outside, put } = await openDrive();
        put("a.txt", "a");
        const [id] = await drive.toTrash(["a.txt"]);
        await expect(drive.list(TRASH_NAME)).rejects.toThrow("isn't a path in the drive");
        await expect(drive.createFolder("", TRASH_NAME)).rejects.toThrow("can't be a name");
        await expect(drive.trash.remove(["../../outside"])).rejects.toThrow("isn't in the trash");
        fs.writeFileSync(path.join(root, TRASH_NAME, id!, "info.json"), JSON.stringify({ path: "../outside/a.txt", deleted: Date.now() }));
        await expect(drive.putBack([id!])).rejects.toThrow("isn't a path in the drive");
        expect(fs.readdirSync(outside)).toEqual([]);
        // without its note it is still there, and goes back to the top
        fs.rmSync(path.join(root, TRASH_NAME, id!, "info.json"));
        expect(await drive.putBack([id!])).toEqual(["a.txt"]);
    });

    test("what is replaced stays beside what replaced it when it can't go there, and what came in together isn't replaced", async () => {
        const { drive, root, put } = await openDrive();
        put("a.txt", "old");
        fs.writeFileSync(path.join(root, TRASH_NAME), "in the way");
        const arrival = await drive.receive("");
        for (const [from, text] of [["1", "first"], ["2", "second"]] as const) {
            fs.writeFileSync(path.join(arrival.dir, from), text);
            await arrival.land(path.join(arrival.dir, from), "a.txt", "replace");
        }
        await arrival.end();
        expect([read(root, "a.txt"), read(root, "a 2.txt"), read(root, "a 3.txt")]).toEqual(["first", "old", "second"]);
    });

    test("a folder with a trash of its own isn't deleted", async () => {
        const { drive, root, put } = await openDrive();
        put(`Docs/In/${TRASH_NAME}/x/item/lost.txt`, "lost");
        put("b.txt", "b");
        await expect(drive.delete(["b.txt", "Docs"])).rejects.toThrow("a trash of its own");
        await expect(drive.toTrash(["b.txt", "Docs"])).rejects.toThrow("a trash of its own");
        // nor is it replaced, which would put it in the trash
        const arrival = await drive.receive("");
        fs.writeFileSync(path.join(arrival.dir, "Docs"), "new");
        await expect(arrival.land(path.join(arrival.dir, "Docs"), "Docs", "replace")).rejects.toThrow("a trash of its own");
        await arrival.end();
        expect(await drive.trash.list()).toEqual([]);
        expect(read(root, "b.txt")).toBe("b");
        expect(read(root, `Docs/In/${TRASH_NAME}/x/item/lost.txt`)).toBe("lost");
    });

    test("a folder something is on its way into isn't moved there meanwhile", async () => {
        const { drive, root, put } = await openDrive();
        put("Docs/In/a.txt", "a");
        const arrival = await drive.receive("Docs/In");
        fs.writeFileSync(path.join(arrival.dir, "b.txt"), "b");
        await expect(drive.toTrash(["Docs"])).rejects.toThrow("still on its way");
        await arrival.land(path.join(arrival.dir, "b.txt"), "b.txt", "both");
        await arrival.end();
        expect(read(root, "Docs/In/b.txt")).toBe("b");
        expect(await drive.toTrash(["Docs"])).toHaveLength(1);
    });

    test("a link to nothing is replaced like a file", async () => {
        const { drive, root } = await openDrive();
        fs.symlinkSync(path.join(root, "nowhere"), path.join(root, "a.txt"));
        const arrival = await drive.receive("");
        fs.writeFileSync(path.join(arrival.dir, "a.txt"), "new");
        await arrival.land(path.join(arrival.dir, "a.txt"), "a.txt", "replace");
        await arrival.end();
        expect(read(root, "a.txt")).toBe("new");
        expect((await drive.trash.list()).map((item) => item.path)).toEqual(["a.txt"]);
    });

    test("a link in it is not followed either", async () => {
        const { drive, root, outside } = await openDrive();
        fs.writeFileSync(path.join(outside, "mine.txt"), "mine");
        const id = "0123456789abcdef";
        fs.mkdirSync(path.join(root, TRASH_NAME, id), { recursive: true });
        fs.symlinkSync(outside, path.join(root, TRASH_NAME, id, "item"));
        expect(await drive.trash.list()).toEqual([]);
        await expect(drive.putBack([id])).rejects.toThrow("isn't in the trash");
        expect(fs.readdirSync(outside)).toEqual(["mine.txt"]);
    });

    test("a link in the trash's place is not followed", async () => {
        const { drive, root, outside, put } = await openDrive();
        put("a.txt", "a");
        fs.symlinkSync(outside, path.join(root, TRASH_NAME));
        await expect(drive.toTrash(["a.txt"])).rejects.toBeInstanceOf(CannotTrash);
        expect(fs.readdirSync(outside)).toEqual([]);
        expect(read(root, "a.txt")).toBe("a");
    });
});
