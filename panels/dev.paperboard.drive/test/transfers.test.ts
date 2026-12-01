// Copies and moves between places: whole or not at all, never over something
// without being told to, and never losing an original that wasn't copied.
import { describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { DriveTransfer } from "../src/lib/contract";
import { PART_PREFIX, UPLOAD_IDLE_MS } from "../src/lib/drive";
import { Transfers, type RemoteDrive } from "../src/lib/transfers";
import { openDrive, type TestDrive } from "./helpers/drive";

async function setUp() {
    const a = await openDrive();
    const b = await openDrive();
    const drives: Record<string, TestDrive> = { a, b };
    let shown: DriveTransfer[] = [];
    const arrived: string[][] = [];
    const changed: string[] = [];
    const packed: string[] = [];
    const moved: string[] = [];
    let ended: (() => void)[] = [];
    const transfers = new Transfers({
        drive: async (place) => drives[place].drive,
        onChange: (list) => {
            shown = list;
            if (list.some((t) => t.error !== undefined)) for (const done of ended.splice(0)) done();
        },
        onArrived: (_t, paths) => {
            arrived.push(paths);
            for (const done of ended.splice(0)) done();
        },
        changed: (place, folders) => changed.push(...folders.map((f) => `${place}:${f}`)),
        packInto: async () => {
            const dir = fs.mkdtempSync(path.join(a.outside, "packed-"));
            return { dir, drop: async () => fs.rmSync(dir, { recursive: true, force: true }) };
        },
        onPacked: (_id, file) => {
            packed.push(file);
            for (const done of ended.splice(0)) done();
        },
        copyBackup: async () => [],
        copyVersion: async (_version, paths, into) => paths.map((rel) => {
            const name = path.basename(rel);
            fs.writeFileSync(path.join(into, name), `${rel} as it was`);
            return name;
        }),
        onMoved: (from, to) => moved.push(`${from.place}:${from.path} > ${to.place}:${to.path}`),
    });
    onTestFinished(() => transfers.close());
    const over = () => new Promise<void>((resolve) => ended.push(resolve));
    const bring = async (options: Partial<Parameters<Transfers["bring"]>[0]> & { paths: string[] }) => {
        const done = over();
        const answer = await transfers.bring({ place: "b", folder: "", effect: "copy", from: { drive: a.drive, place: "a" }, ...options });
        if (answer.id) await done;
        return answer;
    };
    // another computer's Drive, as its service answers
    const remote: RemoteDrive = {
        part: (rel) => a.drive.part(rel),
        parts: (folder) => a.drive.parts(folder),
        read: async (rel, offset) => {
            const piece = await a.drive.read(rel, offset);
            return { ...piece, data: piece.data.toString("base64") };
        },
        delete: (paths) => a.drive.delete(paths),
    };
    return { a, b, bring, remote, transfers, over, arrived, changed, packed, moved, shown: () => shown };
}

const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const names = (root: string) => fs.readdirSync(root).sort();
const age = (file: string, ms: number) => fs.utimesSync(file, new Date(Date.now() - ms), new Date(Date.now() - ms));

describe("copies and moves", () => {
    for (const where of ["here", "on another computer"] as const) {
        test(`a folder is copied whole, with its times and links, from a place ${where}`, async () => {
            const { a, b, bring, remote, arrived } = await setUp();
            a.put("Trip/day/one.txt", "one");
            a.put("Trip/empty.bin", "");
            fs.mkdirSync(path.join(a.root, "Trip/none"));
            fs.symlinkSync("day/one.txt", path.join(a.root, "Trip/first"));
            age(path.join(a.root, "Trip/day/one.txt"), 86_400_000);
            await bring({ paths: ["Trip"], ...(where === "here" ? {} : { from: { remote } }) });
            expect(arrived).toEqual([["Trip"]]);
            expect(read(b.root, "Trip/day/one.txt")).toBe("one");
            expect(names(path.join(b.root, "Trip"))).toEqual(["day", "empty.bin", "first", "none"]);
            expect(fs.readlinkSync(path.join(b.root, "Trip/first"))).toBe("day/one.txt");
            expect(Math.abs(fs.statSync(path.join(b.root, "Trip/day/one.txt")).mtimeMs - fs.statSync(path.join(a.root, "Trip/day/one.txt")).mtimeMs)).toBeLessThan(10);
            expect(read(a.root, "Trip/day/one.txt")).toBe("one");
            expect(b.parts()).toEqual([]);
        });

        test(`a move from a place ${where} takes the originals with it`, async () => {
            const { a, b, bring, remote, arrived } = await setUp();
            a.put("Trip/one.txt", "one");
            a.put("two.txt", "two");
            await bring({ paths: ["Trip", "two.txt"], effect: "move", ...(where === "here" ? {} : { from: { remote } }) });
            expect(arrived).toEqual([["Trip", "two.txt"]]);
            expect(read(b.root, "Trip/one.txt")).toBe("one");
            expect(names(a.root)).toEqual([]);
            expect(b.parts()).toEqual([]);
        });
    }

    test("a taken name is asked about before anything starts; both are kept, or it is replaced", async () => {
        const { a, b, bring } = await setUp();
        a.put("Trip/new.txt", "new");
        b.put("Trip/old.txt", "old");
        expect(await bring({ paths: ["Trip"] })).toEqual({ taken: ["Trip"], id: null });
        expect(names(b.root)).toEqual(["Trip"]);
        await bring({ paths: ["Trip"], exists: "both" });
        expect(names(b.root)).toEqual(["Trip", "Trip 2"]);
        expect(names(path.join(b.root, "Trip 2"))).toEqual(["new.txt"]);
        await bring({ paths: ["Trip"], exists: "replace" });
        expect(names(path.join(b.root, "Trip"))).toEqual(["new.txt"]);
        expect(b.parts()).toEqual([]);
    });

    test("a copy beside its original is another one, never a question or a replacement", async () => {
        const { a, bring } = await setUp();
        a.put("note.txt", "x");
        expect((await bring({ place: "a", paths: ["note.txt"], exists: "replace" })).taken).toEqual([]);
        expect(names(a.root)).toEqual(["note 2.txt", "note.txt"]);
    });

    test("nothing goes into itself, or replaces the folder it is in", async () => {
        const { a, transfers, over, shown, bring } = await setUp();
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
        const { a, b, remote, over, transfers, shown } = await setUp();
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
        const { a, b, remote, over, transfers, shown } = await setUp();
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
        const { a, b, remote, transfers, shown } = await setUp();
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
        const { b } = await setUp();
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
        const { a, b, bring, arrived } = await setUp();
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
        const { a, transfers, over, packed } = await setUp();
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
        const { a, transfers, over } = await setUp();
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
        const { a, bring, moved } = await setUp();
        a.put("Trip/one.txt", "one");
        await bring({ paths: ["Trip"], effect: "move" });
        expect(moved).toEqual(["a:Trip > b:Trip"]);
    });
});
