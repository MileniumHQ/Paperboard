// Protected folders: backed up when they're due, kept as many as chosen,
// and never forgotten or removed by what happens around them.
import { describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BackupRecord } from "@mileniumhq/paperapi";
import { Protection, ROUTINE_LABEL } from "../src/lib/protection";
import { TRASH_NAME } from "../src/lib/trash";

const HOUR = 60 * 60_000;

async function setUp() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-protect-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "Drive");
    fs.mkdirSync(path.join(root, "Photos"), { recursive: true });
    fs.writeFileSync(path.join(root, "Photos", "beach.jpg"), "beach");
    let now = 1_000_000_000_000;
    let here = true;
    let disk: { id: string; name: string } | null = null;
    let failing: string | null = null;
    const records: BackupRecord[] = [];
    const problems = new Map<string, string>();
    const make = () => {
        const protection = new Protection({
            saved: path.join(dir, "protected.json"),
            where: () => (here ? { root, disk } : null),
            nameOf: () => "Drive",
            onChange: () => {},
            onProblem: (id, _title, error) => void (error === null ? problems.delete(id) : problems.set(id, String((error as Error).message))),
            backups: {
                create: async (target, label) => {
                    if (failing) throw new Error(failing);
                    protection.contents(target);
                    const record = { id: String(records.length), target, label, createdAt: new Date(now).toISOString() } as BackupRecord;
                    records.push(record);
                    return record;
                },
                list: async (target) => records.filter((record) => record.target === target),
                delete: async (_target, id) => void records.splice(records.findIndex((record) => record.id === id), 1),
            },
            now: () => now,
        });
        onTestFinished(() => protection.close());
        return protection;
    };
    const protection = make();
    await protection.open();
    return {
        root,
        protection,
        again: async () => {
            const next = make();
            await next.open();
            return next;
        },
        records,
        problems,
        pass: (ms: number) => void (now += ms),
        unplug: (gone: boolean) => void (here = !gone),
        swap: (to: { id: string; name: string } | null) => void (disk = to),
        fail: (why: string | null) => void (failing = why),
    };
}

describe("a protected folder", () => {
    test("is backed up at once, then each time it's due, and a new service goes on", async () => {
        const { protection, records, pass, again } = await setUp();
        await protection.protect("drive", "Photos", 6, 7);
        await protection.runDue();
        expect(records.length).toBe(1);
        pass(5 * HOUR);
        await protection.runDue();
        expect(records.length).toBe(1);
        pass(HOUR);
        const next = await again();
        await next.runDue();
        expect(records.length).toBe(2);
        await expect(next.protect("drive", "Photos", 6, 7)).rejects.toThrow("already");
        await expect(next.protect("drive", "Other", 5, 7)).rejects.toThrow("every");
    });

    test("a changed schedule counts from the last backup", async () => {
        const { protection, records, pass } = await setUp();
        const { id } = await protection.protect("drive", "Photos", 6, 7);
        await protection.runDue();
        await protection.change(id, { everyHours: 168 });
        pass(100 * HOUR);
        await protection.runDue();
        expect(records.length).toBe(1);
        await protection.change(id, { everyHours: 24 });
        await protection.runDue();
        expect(records.length).toBe(2);
    });

    test("keeps as many scheduled backups as chosen, and every one someone made", async () => {
        const { protection, records, pass } = await setUp();
        const { id } = await protection.protect("drive", "Photos", 1, 2);
        await protection.backUp(id);
        for (let i = 0; i < 5; i++) {
            pass(HOUR);
            await protection.runDue();
        }
        expect(records.map(({ label }) => label)).toEqual([null, ROUTINE_LABEL, ROUTINE_LABEL]);
    });

    test("waits for a disk that isn't here, without a problem", async () => {
        const { protection, records, problems, unplug } = await setUp();
        await protection.protect("disk", "Photos", 1, 2);
        unplug(true);
        await protection.runDue();
        expect(records.length).toBe(0);
        expect(problems.size).toBe(0);
        unplug(false);
        await protection.runDue();
        expect(records.length).toBe(1);
    });

    test("is let go with its place, and the rest goes on", async () => {
        const { protection, problems, fail, pass, again } = await setUp();
        const gone = await protection.protect("folder-1", "Photos", 1, 2);
        const stays = await protection.protect("drive", "Photos", 1, 2);
        fail("no room");
        await protection.runDue();
        expect([...problems.keys()].sort()).toEqual([gone.id, stays.id].sort());
        await protection.unprotectPlace("folder-1");
        expect([...problems.keys()]).toEqual([stays.id]);
        expect((await again()).all().map(({ id }) => id)).toEqual([stays.id]);
        pass(HOUR);
        await protection.runDue();
        expect([...problems.keys()]).toEqual([stays.id]);
    });

    test("another disk at the same address, even one with the same name, or an empty folder where a disk was, is not backed up over it", async () => {
        const { protection, records, problems, pass, swap, root } = await setUp();
        swap({ id: "disk:one", name: "Untitled" });
        const { id } = await protection.protect("disk", "Photos", 1, 1);
        await protection.runDue();
        swap({ id: "disk:two", name: "Untitled" });
        pass(2 * HOUR);
        await protection.runDue();
        await expect(protection.backUp(id)).rejects.toThrow("isn't here right now");
        swap({ id: "disk:one", name: "Untitled" });
        fs.rmSync(path.join(root, "Photos", "beach.jpg"));
        await protection.runDue();
        expect(problems.get(id)).toContain("is empty");
        expect(records.length).toBe(1);
    });

    test("a clock that was wrong when one ran doesn't stop the next ones", async () => {
        const { protection, records, pass } = await setUp();
        pass(10_000 * HOUR);
        await protection.protect("drive", "Photos", 1, 7);
        await protection.runDue();
        pass(-10_000 * HOUR);
        await protection.runDue();
        expect(records.length).toBe(2);
    });

    test("says a backup failed until one works, and tries again soon", async () => {
        const { protection, records, problems, pass, fail } = await setUp();
        const { id } = await protection.protect("drive", "Photos", 24, 2);
        fail("The bucket is full");
        await protection.runDue();
        expect(problems.get(id)).toBe("The bucket is full");
        expect(protection.find(id).last?.error).toBe("The bucket is full");
        fail(null);
        pass(16 * 60_000);
        await protection.runDue();
        expect(records.length).toBe(1);
        expect(problems.size).toBe(0);
    });

    test("goes where it's renamed and moved, and what's inside it too", async () => {
        const { protection } = await setUp();
        const outer = await protection.protect("drive", "Photos", 1, 2);
        const inner = await protection.protect("drive", "Photos/2026", 1, 2);
        const beside = await protection.protect("drive", "Photos 2", 1, 2);
        await protection.moved({ place: "drive", path: "Photos" }, { place: "disk", path: "Old/Pictures" });
        expect(protection.find(outer.id)).toMatchObject({ place: "disk", path: "Old/Pictures" });
        expect(protection.find(inner.id)).toMatchObject({ place: "disk", path: "Old/Pictures/2026" });
        expect(protection.find(beside.id)).toMatchObject({ place: "drive", path: "Photos 2" });
    });

    test("holds the folder without the trash, and nothing once it's let go or gone", async () => {
        const { protection, root, records } = await setUp();
        const { id } = await protection.protect("drive", "Photos", 1, 2);
        expect(protection.contents(id)).toEqual({ paths: [""], root: path.join(root, "Photos"), skip: [TRASH_NAME], name: "Photos" });
        fs.rmSync(path.join(root, "Photos"), { recursive: true });
        expect(() => protection.contents(id)).toThrow("isn't there anymore");
        await expect(protection.backUp(id)).rejects.toThrow("isn't there anymore");
        await protection.unprotect(id);
        expect(() => protection.contents(id)).toThrow("isn't backed up anymore");
        expect(records.length).toBe(0);
    });
});
