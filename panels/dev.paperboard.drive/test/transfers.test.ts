// Copies and moves between places: whole or not at all, never over something
// without being told to, and never losing an original that wasn't copied.
import { describe, expect, onTestFinished, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { Drive, PART_PREFIX, UPLOAD_IDLE_MS } from "../src/lib/drive";
import type { RemoteDrive } from "../src/lib/transfers";
import { openDrive } from "./helpers/drive";
import { setUpTransfers } from "./helpers/transfers";

const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const names = (root: string) => fs.readdirSync(root).sort();
const age = (file: string, ms: number) => fs.utimesSync(file, new Date(Date.now() - ms), new Date(Date.now() - ms));

describe("copies and moves", () => {
    for (const where of ["here", "on another computer"] as const) {
        test(`a folder is copied whole, with its times, from a place ${where}`, async () => {
            const { a, b, bring, remote, arrived } = await setUpTransfers();
            a.put("Trip/day/one.txt", "one");
            a.put("Trip/empty.bin", "");
            fs.mkdirSync(path.join(a.root, "Trip/none"));
            age(path.join(a.root, "Trip/day/one.txt"), 86_400_000);
            await bring({ paths: ["Trip"], ...(where === "here" ? {} : { from: { remote } }) });
            expect(arrived).toEqual([["Trip"]]);
            expect(read(b.root, "Trip/day/one.txt")).toBe("one");
            expect(names(path.join(b.root, "Trip"))).toEqual(["day", "empty.bin", "none"]);
            expect(Math.abs(fs.statSync(path.join(b.root, "Trip/day/one.txt")).mtimeMs - fs.statSync(path.join(a.root, "Trip/day/one.txt")).mtimeMs)).toBeLessThan(10);
            expect(read(a.root, "Trip/day/one.txt")).toBe("one");
            expect(b.parts()).toEqual([]);
        });

        test(`a move from a place ${where} takes the originals with it`, async () => {
            const { a, b, bring, remote, arrived } = await setUpTransfers();
            a.put("Trip/one.txt", "one");
            a.put("two.txt", "two");
            await bring({ paths: ["Trip", "two.txt"], effect: "move", ...(where === "here" ? {} : { from: { remote } }) });
            expect(arrived).toEqual([["Trip", "two.txt"]]);
            expect(read(b.root, "Trip/one.txt")).toBe("one");
            expect(names(a.root)).toEqual([]);
            expect(b.parts()).toEqual([]);
        });
    }

    test("Paperboard's data folder is left out of a copy, and a move of what holds it is refused before anything is copied", async () => {
        const { a, b, bring, over, transfers, shown } = await setUpTransfers();
        a.put("Old/notes.txt", "notes");
        a.put("Old/Data/secrets.json", "{}");
        // a copy of one, from an old home folder, goes like anything else
        a.put("Old/.paperboard/secrets.json", "{}");
        // the computer that has it: Paperboard's data is in Old/Data there
        const there = new Drive(a.root, undefined, path.join(a.root, "Old/Data"));
        await there.open();
        onTestFinished(() => there.close());
        const remote: RemoteDrive = {
            part: (rel) => there.part(rel),
            parts: (folder) => there.parts(folder),
            read: async (rel, offset) => {
                const piece = await there.read(rel, offset);
                return { ...piece, data: piece.data.toString("base64") };
            },
            delete: (paths) => there.delete(paths),
        };
        await bring({ paths: ["Old"], from: { remote } });
        expect(names(path.join(b.root, "Old"))).toEqual([".paperboard", "notes.txt"]);
        fs.rmSync(path.join(b.root, "Old"), { recursive: true });
        const done = over();
        await transfers.bring({ place: "b", folder: "", effect: "move", paths: ["Old"], from: { remote } });
        await done;
        expect(shown().at(-1)?.error).toContain("“Old” holds Paperboard's data folder.");
        expect(names(b.root).filter((name) => name !== ".paperboard-trash")).toEqual([]);
        expect(names(path.join(a.root, "Old"))).toEqual([".paperboard", "Data", "notes.txt"]);
    });

    test("a taken name is asked about before anything starts; both are kept, or it is replaced", async () => {
        const { a, b, bring } = await setUpTransfers();
        a.put("Trip/new.txt", "new");
        b.put("Trip/old.txt", "old");
        expect(await bring({ paths: ["Trip"] })).toEqual({ taken: ["Trip"], id: null, landed: null });
        expect(names(b.root)).toEqual(["Trip"]);
        await bring({ paths: ["Trip"], exists: "both" });
        expect(names(b.root)).toEqual(["Trip", "Trip 2"]);
        expect(names(path.join(b.root, "Trip 2"))).toEqual(["new.txt"]);
        await bring({ paths: ["Trip"], exists: "replace" });
        expect(names(path.join(b.root, "Trip"))).toEqual(["new.txt"]);
        expect(b.parts()).toEqual([]);
    });

    test("what was asked about is replaced: not a name that is taken while it copies, and once", async () => {
        const { a, b, bring } = await setUpTransfers();
        a.put("one/x.txt", "first");
        a.put("two/x.txt", "second");
        a.put("y.txt", "new");
        b.put("x.txt", "old");
        const mkdir = fs.promises.mkdir;
        const late = spyOn(fs.promises, "mkdir").mockImplementation((async (...args: Parameters<typeof mkdir>) => {
            if (!fs.existsSync(path.join(b.root, "y.txt"))) b.put("y.txt", "someone else's");
            return mkdir(...args);
        }) as typeof mkdir);
        onTestFinished(() => late.mockRestore());
        await bring({ paths: ["one/x.txt", "two/x.txt", "y.txt"], exists: "replace" });
        expect(names(b.root).filter((name) => name !== ".paperboard-trash")).toEqual(["x 2.txt", "x.txt", "y 2.txt", "y.txt"]);
        expect([read(b.root, "x.txt"), read(b.root, "x 2.txt"), read(b.root, "y.txt"), read(b.root, "y 2.txt")]).toEqual(["first", "second", "someone else's", "new"]);
    });

    test("two places can show one folder: what is in it is beside itself there", async () => {
        const { a, transfers, bring } = await setUpTransfers();
        a.put("docs/note.txt", "x");
        const docs = new Drive(path.join(a.root, "docs"));
        await docs.open();
        await expect(transfers.bring({ place: "a", folder: "docs", effect: "move", paths: ["note.txt"], from: { drive: docs, place: "docs" } })).rejects.toThrow("already there");
        await bring({ place: "a", folder: "docs", paths: ["note.txt"], exists: "replace", from: { drive: docs, place: "docs" } });
        expect(names(path.join(a.root, "docs"))).toEqual(["note 2.txt", "note.txt"]);
    });

    test("backups are copied one after another, whole or not at all", async () => {
        let running = 0;
        let broken = false;
        const { b, transfers, over, arrived, shown } = await setUpTransfers(async ({ name }, into, onBytes) => {
            if (running++ > 0) throw new Error("A backup's files are being copied for this target");
            await new Promise((resolve) => setImmediate(resolve));
            onBytes(10, 10);
            fs.writeFileSync(path.join(into, `${name}.tar.gz`), name);
            running--;
            if (broken && name === "two") throw new Error("It can't be read");
            return [`${name}.tar.gz`];
        });
        const backups = ["one", "two"].map((name) => ({ panelId: "p", target: "server", backupId: name, locationId: "local", name, size: 10 }));
        let done = over();
        await transfers.bringBackups("b", "", backups);
        await done;
        expect(arrived).toEqual([["one.tar.gz", "two.tar.gz"]]);
        expect(names(b.root)).toEqual(["one.tar.gz", "two.tar.gz"]);
        await expect(transfers.bringBackups("b", "", [{ ...backups[0]!, size: Number.MAX_SAFE_INTEGER }])).rejects.toThrow("There isn't room");
        broken = true;
        done = over();
        await transfers.bringBackups("b", "", backups);
        await done;
        expect(shown()[0]?.error).toBe("It can't be read");
        expect(names(b.root)).toEqual(["one.tar.gz", "two.tar.gz"]);
    });

    test("a copy beside its original is another one, never a question or a replacement", async () => {
        const { a, bring } = await setUpTransfers();
        a.put("note.txt", "x");
        expect((await bring({ place: "a", paths: ["note.txt"], exists: "replace" })).taken).toEqual([]);
        expect(names(a.root)).toEqual(["note 2.txt", "note.txt"]);
    });

    test("nothing goes into itself, or replaces the folder it is in", async () => {
        const { a, transfers, over, shown, bring } = await setUpTransfers();
        a.put("Trip/in/one.txt", "one");
        a.put("Trip/in/Trip/deep.txt", "deep");
        let done = over();
        await transfers.bring({ place: "a", folder: "Trip/in", effect: "copy", paths: ["Trip"], from: { drive: a.drive, place: "a" }, exists: "both" });
        await done;
        expect(shown()[0].error).toContain("can't go inside itself");
        transfers.stop(shown()[0].id);
        expect(shown()).toEqual([]);
        done = over();
        await transfers.bring({ place: "a", folder: "", effect: "move", paths: ["Trip/in/Trip"], from: { drive: a.drive, place: "a" }, exists: "replace" });
        await done;
        expect(shown()[0].error).toContain("the folder it would replace");
        expect(read(a.root, "Trip/in/Trip/deep.txt")).toBe("deep");
        await expect(bring({ place: "a", paths: ["Trip"], effect: "move" })).rejects.toThrow("already there");
    });

    test("a copy that fails leaves nothing behind, and a move that fails keeps the originals", async () => {
        const { a, b, remote, over, transfers, shown } = await setUpTransfers();
        a.put("Trip/one.txt", "one");
        a.put("Trip/two.txt", "two");
        const failing: RemoteDrive = {
            ...remote,
            read: (rel, offset) => {
                if (rel.endsWith("two.txt")) throw new Error("the cable was pulled");
                return remote.read(rel, offset);
            },
        };
        const done = over();
        await transfers.bring({ place: "b", folder: "", effect: "move", paths: ["Trip"], from: { remote: failing } });
        await done;
        expect(shown()[0].error).toContain("the cable was pulled");
        expect(names(b.root)).toEqual([]);
        expect(names(path.join(a.root, "Trip"))).toEqual(["one.txt", "two.txt"]);
    });

    test("an original that changed while it was moved is kept, and said", async () => {
        const { a, b, remote, over, transfers, shown } = await setUpTransfers();
        a.put("Trip/one.txt", "one");
        const adding: RemoteDrive = {
            ...remote,
            read: async (rel, offset) => {
                const piece = await remote.read(rel, offset);
                a.put("Trip/late.txt", "late");
                return piece;
            },
        };
        const done = over();
        await transfers.bring({ place: "b", folder: "", effect: "move", paths: ["Trip"], from: { remote: adding } });
        await done;
        expect(shown()[0].error).toContain("the originals weren't removed");
        expect(read(b.root, "Trip/one.txt")).toBe("one");
        expect(names(path.join(a.root, "Trip"))).toEqual(["late.txt", "one.txt"]);
    });

    test("one that is stopped leaves nothing behind", async () => {
        const { a, b, remote, transfers, shown } = await setUpTransfers();
        a.put("Trip/one.txt", "one");
        let id = "";
        const slow: RemoteDrive = {
            ...remote,
            read: async (rel, offset) => {
                transfers.stop(id);
                return remote.read(rel, offset);
            },
        };
        a.put("Trip/two.txt", "two");
        ({ id } = (await transfers.bring({ place: "b", folder: "", effect: "copy", paths: ["Trip"], from: { remote: slow } })) as { id: string });
        while (names(b.root).length > 0 || transfers.list().length > 0 || b.drive.uploading() > 0) await new Promise((r) => setImmediate(r));
        expect(shown()).toEqual([]);
        expect(names(b.root)).toEqual([]);
    });

    test("what a stop left half copied is swept later, and what it had set aside goes back under its name", async () => {
        const { b } = await setUpTransfers();
        const left = `${PART_PREFIX}${"ab".repeat(12)}.part`;
        b.put(`${left}/0/new.txt`, "half");
        b.put(`${left}/replaced/1/Trip/old.txt`, "old");
        expect(await b.drive.list("")).toEqual([]);
        expect(fs.existsSync(path.join(b.root, left))).toBe(true);
        age(path.join(b.root, left), UPLOAD_IDLE_MS + 1000);
        await b.drive.list("");
        expect(names(b.root)).toEqual(["Trip"]);
        expect(read(b.root, "Trip/old.txt")).toBe("old");
    });

    test("what lands is told in the order it was asked for, however it got there", async () => {
        const { a, b, bring, arrived } = await setUpTransfers();
        a.put("one.txt", "1");
        a.put("two.txt", "2");
        b.put("one.txt", "there");
        const move = fs.renameSync;
        // the first is on another disk, so it's copied after the second has moved
        fs.renameSync = (from, to) => {
            if (String(from) === path.join(a.root, "one.txt")) throw Object.assign(new Error("another disk"), { code: "EXDEV" });
            move(from, to);
        };
        try {
            await bring({ paths: ["one.txt", "two.txt"], effect: "move", exists: "both" });
        } finally {
            fs.renameSync = move;
        }
        expect(arrived).toEqual([["one 2.txt", "two.txt"]]);
        expect(names(a.root)).toEqual([]);
    });

    test("several things become one zip, and one that is stopped leaves nothing", async () => {
        const { a, transfers, over, packed } = await setUpTransfers();
        a.put("Trip/one.txt", "one");
        a.put("Other/one.txt", "two");
        a.put("Other/Trip/three.txt", "three");
        const done = over();
        await transfers.zip("a", ["Trip", "Other/one.txt", "Other/Trip", "Trip/one.txt"]);
        await done;
        expect(path.basename(packed[0]!)).toBe("Archive.zip");
        const bytes = fs.readFileSync(packed[0]!);
        for (const name of ["Trip/one.txt", "one.txt", "Trip 2/three.txt"]) expect(bytes.includes(name)).toBe(true);
        expect(bytes.includes("Other/")).toBe(false);
        a.put("big.bin", Buffer.alloc(64 * 1024 * 1024));
        const { id } = await transfers.zip("a", ["big.bin"]);
        transfers.stop(id);
        while (transfers.list().length > 0 || fs.readdirSync(a.outside).length > 1) await Bun.sleep(10); // quiet: a step of the wait above
        expect(packed.length).toBe(1);
    });

    test("folders from the device take free names at the top, and keep the ones below", async () => {
        const { drive, root, put } = await openDrive();
        put("Photos/mine.txt", "mine");
        expect(await drive.makeTree("", ["Photos", "Photos/Day", "Photos/Day/Night"])).toEqual(["Photos 2", "Photos 2/Day", "Photos 2/Day/Night"]);
        expect(names(path.join(root, "Photos"))).toEqual(["mine.txt"]);
        await expect(drive.makeTree("", ["../out"])).rejects.toThrow("isn't a path in the drive");
    });

    test("what's restored over a file leaves that file in the trash, and beside it when asked to", async () => {
        const { a, transfers, over } = await setUpTransfers();
        a.put("Docs/note.txt", "now");
        const version = { target: "t", backupId: "b", locationId: "local" };
        let done = over();
        await transfers.bringVersion("a", "Docs", version, ["note.txt"], "replace");
        await done;
        expect(read(a.root, "Docs/note.txt")).toBe("note.txt as it was");
        const [was] = await a.drive.trash.list();
        expect(was!.path).toBe("Docs/note.txt");
        done = over();
        await transfers.bringVersion("a", "Docs", version, ["note.txt"], "both");
        await done;
        expect(names(path.join(a.root, "Docs"))).toEqual(["note 2.txt", "note.txt"]);
        // into a folder that was deleted since
        done = over();
        await transfers.bringVersion("a", "Old/Deep", version, ["Old/Deep/note.txt"], "replace");
        await done;
        expect(names(path.join(a.root, "Old/Deep"))).toEqual(["note.txt"]);
    });

    test("a move on one disk is told, so what is known of a folder goes along", async () => {
        const { a, bring, moved } = await setUpTransfers();
        a.put("Trip/one.txt", "one");
        await bring({ paths: ["Trip"], effect: "move" });
        expect(moved).toEqual(["a:Trip > b:Trip"]);
    });

    test("repeated failures for the same transfer coalesce into one row, and a succeeding retry clears it", async () => {
        const { a, remote, transfers, over, shown } = await setUpTransfers();
        a.put("hello.txt", "hi");
        let fail = true;
        const flaky: RemoteDrive = {
            ...remote,
            part: async (rel) => {
                if (fail) throw new Error("unreachable");
                return remote.part(rel);
            },
        };
        for (let i = 0; i < 3; i++) {
            const done = over();
            await transfers.bring({ place: "b", folder: "", effect: "copy", paths: ["hello.txt"], from: { remote: flaky } });
            await done;
        }
        expect(shown()).toHaveLength(1);
        expect(shown()[0]).toMatchObject({ name: "hello.txt", effect: "copy", error: "unreachable" });

        // a retry that succeeds clears the earlier failed row
        fail = false;
        const done = over();
        await transfers.bring({ place: "b", folder: "", effect: "copy", paths: ["hello.txt"], from: { remote: flaky } });
        await done;
        expect(shown()).toEqual([]);
    });
});
