// How Drive's watch reads what the system's watch points at, with a stand-in
// for the system's: a file named without its new folder, a change made before
// the watch started hearing, the names never heard, and the event each
// change fires. The system's own watch is tested in platform/watch.test.ts.
import { describe, expect, onTestFinished, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileEvent } from "../src/blocks";
import { OWN_PLACE, type Place } from "../src/lib/contract";
import { FolderWatch, unwatched, type FileChange } from "../src/lib/watch";

const TIMING = { quietMs: 60, longestMs: 2_000, retryMs: 100 };
const HEARD_MS = 4_000;

describe("Drive's watch", () => {
    test("a file the system names in a new folder, without naming the folder, is heard", async () => {
        // FSEvents can merge a new folder's events into its file's: only "DCIM/1.jpg" is named
        const real = fs.watch;
        let tell: (event: string, name: string) => void = () => {};
        (fs as { watch: unknown }).watch = (_root: string, _options: unknown, listener: typeof tell) => {
            tell = listener;
            return Object.assign(new EventEmitter(), { close: () => {} });
        };
        onTestFinished(() => void ((fs as { watch: unknown }).watch = real));
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "drive-watch-")));
        onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
        const heard: FileChange[] = [];
        const watch = new FolderWatch({ root, skip: null, onChanges: (changes) => heard.push(...changes), onProblem: (err) => { throw err; }, timing: TIMING });
        onTestFinished(() => watch.close());
        await watch.start();
        fs.mkdirSync(path.join(root, "DCIM/2026"), { recursive: true });
        fs.writeFileSync(path.join(root, "DCIM/2026/1.jpg"), "jpg");
        tell("rename", ["DCIM", "2026", "1.jpg"].join(path.sep));
        while (heard.length === 0) await Bun.sleep(10); // quiet: a step of the wait for the read after the quiet time
        await watch.ready();
        expect(heard).toEqual([{ kind: "added", path: "DCIM/2026/1.jpg" }]);
    });

    test("what changed before the system's watch started hearing is heard once it has had a while to start", async () => {
        // FSEvents starts its stream on its own thread: a file written at once can go unnamed
        const real = fs.watch;
        (fs as { watch: unknown }).watch = () => Object.assign(new EventEmitter(), { close: () => {} });
        onTestFinished(() => void ((fs as { watch: unknown }).watch = real));
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "drive-watch-")));
        onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
        fs.writeFileSync(path.join(root, "old.txt"), "old");
        const heard: FileChange[] = [];
        const watch = new FolderWatch({ root, skip: null, onChanges: (changes) => heard.push(...changes), onProblem: (err) => { throw err; }, timing: TIMING });
        onTestFinished(() => watch.close());
        await watch.start();
        fs.writeFileSync(path.join(root, "new.txt"), "new");
        const until = Date.now() + TIMING.longestMs + HEARD_MS;
        while (heard.length === 0 && Date.now() < until) await Bun.sleep(20); // quiet: a step of the wait for the read once the watch started
        await watch.ready();
        expect(heard).toEqual([{ kind: "added", path: "new.txt" }]);
    });

    test("what isn't finished is never heard: downloads, an editor's swap and lock files", () => {
        for (const name of ["movie.mkv.part", "movie.mkv.crdownload", ".notes.md.swp", "~$Budget.xlsx", ".~lock.Budget.ods#", "notes.md~", ".paperboard-trash"]) expect(unwatched(name)).toBe(true);
        for (const name of ["movie.mkv", "notes.md", "partial results.txt", "temp.md"]) expect(unwatched(name)).toBe(false);
    });

    test("a change fires the event of its kind with where the file is, and a Drive Item only in Drive's own files", () => {
        const own: Place = { id: OWN_PLACE, kind: "own", name: "Drive", location: path.join("/data", "Drive"), available: true };
        const disk: Place = { id: "disk:cam", kind: "disk", name: "Camera", location: path.join("/media", "Camera"), available: true };
        expect(fileEvent(own, { kind: "added", path: "Photos/beach.jpg" })).toEqual({
            event: "file-added",
            payload: { file: path.join("/data", "Drive", "Photos", "beach.jpg"), name: "beach.jpg", place: own.location, item: "Photos/beach.jpg" },
        });
        expect(fileEvent(own, { kind: "removed", path: "beach.jpg" })).toEqual({ event: "file-removed", payload: { file: path.join("/data", "Drive", "beach.jpg"), name: "beach.jpg", place: own.location } });
        expect(fileEvent(disk, { kind: "changed", path: "DCIM/1.jpg" })).toEqual({ event: "file-changed", payload: { file: path.join("/media", "Camera", "DCIM", "1.jpg"), name: "1.jpg", place: disk.location } });
    });
});
