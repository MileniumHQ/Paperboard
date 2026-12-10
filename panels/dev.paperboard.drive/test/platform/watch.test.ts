// Drive hears files being added, changed and removed in every place it shows:
// its own folder, linked folders and disks, through the system's own watch
// (inotify, FSEvents, ReadDirectoryChangesW), so CI runs these on every
// release target. What isn't finished (an upload's part, a download, an
// editor's temporary file) and Drive's trash are never heard, and a watch
// is let go when its place leaves and when Drive stops.
import { describe, expect, onTestFinished, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileEvent } from "../../src/blocks";
import { OWN_PLACE, type Place } from "../../src/lib/contract";
import { diskId, Places, type DiskSource } from "../../src/lib/places";
import { FolderWatch, unwatched, type FileChange } from "../../src/lib/watch";

/** quick enough for a test, slow enough that a save's steps are read as one */
const TIMING = { quietMs: 60, longestMs: 2_000, retryMs: 100 };
/** how long a change is waited for before the test fails */
const HEARD_MS = 4_000;

interface Heard extends FileChange {
    place: string;
}

/** Drive's places, with a flow listening for files unless told otherwise. */
async function openPlaces({ listening = true } = {}) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "drive-watch-")));
    fs.mkdirSync(path.join(dir, "data"));
    const plugged: { mount: string; name: string }[] = [];
    const disksChanged = new Set<() => void>();
    const disks: DiskSource = {
        list: async () => plugged.map((d) => ({ id: d.name, kind: "storage" as const, ...d })),
        eject: async (id) => {
            plugged.splice(plugged.findIndex((d) => d.name === id), 1);
        },
        onChanged: (listener) => {
            disksChanged.add(listener);
            return () => disksChanged.delete(listener);
        },
    };
    const heard: Heard[] = [];
    const waiting = new Set<() => void>();
    const problems: { key: string; error: unknown }[] = [];
    const places = new Places({
        root: path.join(dir, "data/Drive"),
        paperboardDir: path.join(dir, "data"),
        saved: path.join(dir, "data/places.json"),
        disks,
        onChange: () => {},
        onUnplugged: () => {},
        onProblem: (key, _title, error) => problems.push({ key, error }),
        onFiles: (place, changes) => {
            heard.push(...changes.map((change) => ({ place, ...change })));
            for (const hear of [...waiting]) hear();
        },
        watchTiming: TIMING,
    });
    await places.open();
    places.watchFiles(listening);
    await places.watching();
    onTestFinished(async () => {
        await places.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    /** Waits until these have been heard, and gives what was heard since the last wait. */
    let from = 0;
    const until = (...wanted: Heard[]) =>
        new Promise<Heard[]>((resolve, reject) => {
            const has = (one: Heard) => heard.slice(from).some((h) => h.place === one.place && h.kind === one.kind && h.path === one.path);
            const check = () => {
                if (!wanted.every(has)) return;
                clearTimeout(timer);
                waiting.delete(check);
                const since = heard.slice(from);
                from = heard.length;
                resolve(since);
            };
            const timer = setTimeout(() => {
                waiting.delete(check);
                reject(new Error(`not heard: ${JSON.stringify(wanted.filter((one) => !has(one)))}; heard ${JSON.stringify(heard.slice(from))}`));
            }, HEARD_MS);
            waiting.add(check);
            check();
        });
    const own = path.join(dir, "data/Drive");
    const write = (full: string, content = "") => {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    };
    const folder = (rel: string) => {
        const full = path.join(dir, rel);
        fs.mkdirSync(full, { recursive: true });
        return full;
    };
    const plug = async (name: string) => {
        plugged.push({ name, mount: folder(`media/${name}`) });
        await places.refresh();
    };
    return { dir, own, places, heard, until, write, folder, plug, problems };
}

/** Watches fs.watch: every watch opened, and whether it was closed. */
function countWatches() {
    const real = fs.watch;
    const opened: { root: string; closed: boolean }[] = [];
    (fs as { watch: unknown }).watch = (root: string, ...rest: unknown[]) => {
        const watcher = (real as (...args: unknown[]) => fs.FSWatcher)(root, ...rest);
        const one = { root, closed: false };
        opened.push(one);
        const close = watcher.close.bind(watcher);
        watcher.close = () => {
            one.closed = true;
            close();
        };
        return watcher;
    };
    onTestFinished(() => void ((fs as { watch: unknown }).watch = real));
    return { open: () => opened.filter((one) => !one.closed).map(({ root }) => root) };
}

const added = (place: string, p: string): Heard => ({ place, kind: "added", path: p });
const changed = (place: string, p: string): Heard => ({ place, kind: "changed", path: p });
const removed = (place: string, p: string): Heard => ({ place, kind: "removed", path: p });

describe("Drive hears files change", () => {
    test("in its own folder: a file added, saved again, and deleted", async () => {
        const { own, write, until, heard } = await openPlaces();
        write(path.join(own, "Notes/today.md"), "# Today");
        expect(await until(added(OWN_PLACE, "Notes/today.md"))).toEqual([added(OWN_PLACE, "Notes/today.md")]);
        write(path.join(own, "Notes/today.md"), "# Today, longer");
        expect(await until(changed(OWN_PLACE, "Notes/today.md"))).toEqual([changed(OWN_PLACE, "Notes/today.md")]);
        fs.rmSync(path.join(own, "Notes/today.md"));
        expect(await until(removed(OWN_PLACE, "Notes/today.md"))).toEqual([removed(OWN_PLACE, "Notes/today.md")]);
        // folders aren't files: making one says nothing
        expect(heard.every(({ path: p }) => p === "Notes/today.md")).toBe(true);
    });

    test("a save that writes a copy and renames it over the file is one change, and its temporary file is never heard", async () => {
        const { own, write, until } = await openPlaces();
        write(path.join(own, "report.txt"), "one");
        await until(added(OWN_PLACE, "report.txt"));
        write(path.join(own, "report.txt.tmp"), "two, longer");
        fs.renameSync(path.join(own, "report.txt.tmp"), path.join(own, "report.txt"));
        expect(await until(changed(OWN_PLACE, "report.txt"))).toEqual([changed(OWN_PLACE, "report.txt")]);
    });

    test("an upload is heard once it's whole, under its name, never as its part", async () => {
        const { own, places, until } = await openPlaces();
        const { id } = await places.own.uploadBegin("", "photo.jpg", 6);
        await places.own.uploadPut(id, 0, Buffer.from("abc"));
        await places.own.uploadPut(id, 3, Buffer.from("def"));
        await places.own.uploadFinish(id);
        expect(await until(added(OWN_PLACE, "photo.jpg"))).toEqual([added(OWN_PLACE, "photo.jpg")]);
        expect(fs.readFileSync(path.join(own, "photo.jpg"), "utf8")).toBe("abcdef");
    });

    test("a folder moved in adds each file in it, and one put in the trash removes each, its trash never heard", async () => {
        const { dir, own, places, write, until, heard } = await openPlaces();
        write(path.join(dir, "Trip/beach.jpg"), "jpg");
        write(path.join(dir, "Trip/Day 2/dunes.jpg"), "jpg");
        fs.renameSync(path.join(dir, "Trip"), path.join(own, "Trip"));
        expect((await until(added(OWN_PLACE, "Trip/beach.jpg"), added(OWN_PLACE, "Trip/Day 2/dunes.jpg"))).length).toBe(2);
        await places.own.toTrash(["Trip"]);
        expect((await until(removed(OWN_PLACE, "Trip/beach.jpg"), removed(OWN_PLACE, "Trip/Day 2/dunes.jpg"))).length).toBe(2);
        expect(heard.some(({ path: p }) => p.startsWith(".paperboard-"))).toBe(false);
    });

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

    test("in a linked folder, but not in Paperboard's data folder inside it, and no more once it's unlinked", async () => {
        const { dir, places, write, folder, until, heard } = await openPlaces();
        const home = folder("home");
        write(path.join(home, "old.mp3"), "mp3");
        const linked = await places.link(dir);
        await places.watching();
        // what was there before isn't added: only what comes after
        write(path.join(home, "song.mp3"), "mp3");
        // Paperboard's data folder is in it, and Drive's own folder in that: heard as Drive, never as the linked folder
        write(path.join(dir, "data/notes.txt"), "x");
        await until(added(linked.id, "home/song.mp3"));
        write(path.join(home, "song 2.mp3"), "mp3");
        await until(added(linked.id, "home/song 2.mp3"));
        expect(heard.filter(({ place }) => place === linked.id).map(({ path: p }) => p)).toEqual(["home/song.mp3", "home/song 2.mp3"]);
        await places.unlink(linked.id);
        write(path.join(home, "song 3.mp3"), "mp3");
        // the folder Drive still watches hears its own change; the unlinked one has had as long and says nothing
        write(path.join(dir, "data/Drive/after.txt"), "x");
        await until(added(OWN_PLACE, "after.txt"));
        await Bun.sleep(TIMING.quietMs * 3); // quiet: time an unlinked watch would have had to be heard
        expect(heard.some(({ path: p }) => p === "home/song 3.mp3")).toBe(false);
    });

    test("on a disk, whose watch is let go before it's ejected", async () => {
        const watches = countWatches();
        const { dir, places, plug, write, until } = await openPlaces();
        await plug("Camera");
        const disk = diskId({ id: "Camera" });
        await places.watching();
        write(path.join(dir, "media/Camera/DCIM/1.jpg"), "jpg");
        await until(added(disk, "DCIM/1.jpg"));
        expect(watches.open()).toContain(path.join(dir, "media/Camera"));
        await places.eject(disk);
        expect(watches.open()).not.toContain(path.join(dir, "media/Camera"));
    });

    test("Drive stopping lets go of every watch", async () => {
        const watches = countWatches();
        const { places, plug, folder } = await openPlaces();
        await places.link(folder("Music"));
        await plug("Camera");
        await places.watching();
        expect(watches.open().length).toBe(3);
        await places.close();
        expect(watches.open()).toEqual([]);
    });

    test("nothing is watched until a flow listens for files, and every watch is let go once none does", async () => {
        const watches = countWatches();
        const { dir, own, places, plug, folder, write, until, heard } = await openPlaces({ listening: false });
        await places.link(folder("Music"));
        await plug("Camera");
        await places.watching();
        write(path.join(own, "Before.txt"));
        await Bun.sleep(TIMING.quietMs * 5); // quiet: time for a change no one listens for to be heard, which it must not
        expect(watches.open()).toEqual([]);
        expect(heard).toEqual([]);
        places.watchFiles(true);
        await places.watching();
        expect(watches.open().length).toBe(3);
        write(path.join(dir, "media/Camera/1.jpg"), "jpg");
        // what was there before is there, not added
        expect(await until(added(diskId({ id: "Camera" }), "1.jpg"))).toEqual([added(diskId({ id: "Camera" }), "1.jpg")]);
        places.watchFiles(false);
        await places.watching();
        expect(watches.open()).toEqual([]);
    });

    test("a watch the system refuses is a problem until it starts again", async () => {
        const real = fs.watch;
        let refuse = 0;
        (fs as { watch: unknown }).watch = (...args: unknown[]) => {
            if (refuse-- > 0) throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
            return (real as (...args: unknown[]) => fs.FSWatcher)(...args);
        };
        onTestFinished(() => void ((fs as { watch: unknown }).watch = real));
        const { places, write, folder, until, problems } = await openPlaces();
        const music = folder("Music");
        write(path.join(music, "old.mp3"), "mp3");
        refuse = 1;
        const linked = await places.link(music);
        await places.watching();
        expect(problems).toEqual([{ key: `watch:${linked.id}`, error: expect.objectContaining({ code: "ENOSPC" }) }]);
        // it starts again a while later, reading what is there then as the start, and the problem clears
        while (problems.length < 2) await Bun.sleep(10); // quiet: a step of the wait for the retry
        expect(problems.at(-1)).toEqual({ key: `watch:${linked.id}`, error: null });
        await places.watching();
        write(path.join(music, "new.mp3"), "mp3");
        expect(await until(added(linked.id, "new.mp3"))).toEqual([added(linked.id, "new.mp3")]);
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
