// The places Drive shows: its own folder, the disks plugged in (from devices
// the test holds, as Paperboard's devices API gives them), and folders linked
// from this computer, kept across restarts and shown as missing while they're gone.
import { describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Place } from "../src/lib/contract";
import { diskId, Places, type DiskSource } from "../src/lib/places";

interface Plugged {
    mount: string;
    name: string;
    /** the volume's own id, when two disks have the same name */
    id?: string;
}

/** Devices as the devices API lists them, read from what the test says is plugged in; change() is a device plugged in or pulled out. */
function devices(read: () => Promise<Plugged[]>): DiskSource & { change(): void; ejected: string[] } {
    const listeners = new Set<() => void>();
    const ejected: string[] = [];
    return {
        list: async () => (await read()).map(({ id, ...d }) => ({ id: id ?? `storage-${d.name.replace(/\W/g, "")}`, kind: "storage" as const, ...d })),
        eject: async (id) => void ejected.push(id),
        onChanged: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        change: () => listeners.forEach((listener) => listener()),
        ejected,
    };
}
const none = () => devices(async () => []);

/** `data` is Paperboard's data folder in `dir`: Settings may have moved it from "data" */
async function openPlaces(dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-places-")), plugged: Plugged[] = [], data = "data") {
    fs.mkdirSync(path.join(dir, data), { recursive: true });
    const disks = devices(async () => [...plugged]);
    const pushes: Place[][] = [];
    const waiting = new Set<(list: Place[]) => void>();
    /** the first list pushed from now on that this is true of */
    const until = (wanted: (list: Place[]) => boolean) =>
        new Promise<Place[]>((resolve) => {
            const hear = (list: Place[]) => {
                if (!wanted(list)) return;
                waiting.delete(hear);
                resolve(list);
            };
            waiting.add(hear);
        });
    const unplugged: { id: string; name: string; ejected: boolean }[] = [];
    const came: { name: string; mount: string }[] = [];
    const places = new Places({
        root: path.join(dir, "data/Drive"),
        paperboardDir: path.join(dir, data),
        saved: path.join(dir, "data/places.json"),
        disks,
        onChange: (list) => {
            pushes.push(list);
            for (const hear of [...waiting]) hear(list);
        },
        onPlugged: ({ name, mount }) => came.push({ name, mount }),
        onUnplugged: ({ id, name }, ejected) => unplugged.push({ id, name, ejected }),
        onProblem: () => {},
    });
    await places.open();
    onTestFinished(async () => {
        await places.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const folder = (rel: string) => {
        const full = path.join(dir, rel);
        fs.mkdirSync(full, { recursive: true });
        return fs.realpathSync(full);
    };
    return { dir, places, pushes, plugged, unplugged, came, folder, disks, until };
}

const ids = (list: Place[]) => list.map((p) => `${p.kind}:${p.name}`);

describe("places", () => {
    test("Drive's own folder is always first, with the space left on its disk", async () => {
        const { places, pushes } = await openPlaces();
        const [own] = places.list();
        expect(own).toMatchObject({ id: "drive", kind: "own", name: "Drive", available: true });
        expect(own.free).toBeGreaterThan(0);
        expect(own.total).toBeGreaterThanOrEqual(own.free!);
        expect(pushes).toHaveLength(1);
    });

    test("a linked folder shows its files where they are, and stays linked across a restart", async () => {
        const { dir, places, folder } = await openPlaces();
        const pictures = folder("home/Pictures");
        fs.writeFileSync(path.join(pictures, "cat.jpg"), "meow");
        const place = await places.link(pictures);
        expect(place).toMatchObject({ kind: "folder", name: "Pictures", location: pictures, available: true });
        expect((await (await places.drive(place.id)).list("")).map((e) => e.name)).toEqual(["cat.jpg"]);
        await places.close();

        const again = new Places({
            root: path.join(dir, "data/Drive"),
            paperboardDir: path.join(dir, "data"),
            saved: path.join(dir, "data/places.json"),
            disks: none(),
            onChange: () => {},
            onUnplugged: () => {},
            onProblem: () => {},
        });
        await again.open();
        expect(again.list().find((p) => p.id === place.id)).toMatchObject({ name: "Pictures", location: pictures });
        await again.close();
    });

    test("unlinking lets the folder go and leaves its files", async () => {
        const { places, folder } = await openPlaces();
        const docs = folder("home/Documents");
        fs.writeFileSync(path.join(docs, "taxes.pdf"), "x");
        const place = await places.link(docs);
        await places.unlink(place.id);
        expect(ids(places.list())).toEqual(["own:Drive"]);
        expect(fs.readdirSync(docs)).toEqual(["taxes.pdf"]);
        await expect(places.drive(place.id)).rejects.toThrow("isn't in Drive anymore");
        await expect(places.unlink(place.id)).rejects.toThrow("isn't linked");
    });

    test("refuses what isn't a folder to link, one linked already, and Drive's own files", async () => {
        const { dir, places, folder } = await openPlaces();
        const music = folder("home/Music");
        fs.writeFileSync(path.join(dir, "home/song.mp3"), "x");
        await places.link(music);
        await expect(places.link(music)).rejects.toThrow("already linked");
        await expect(places.link("home/Music")).rejects.toThrow("Pick a folder");
        await expect(places.link(path.join(dir, "home/song.mp3"))).rejects.toThrow("isn't a folder");
        await expect(places.link(path.join(dir, "home/Nope"))).rejects.toThrow("isn't there");
        await expect(places.link(path.join(dir, "data/Drive"))).rejects.toThrow("Drive's own files");
    });

    test("a folder that holds Paperboard's data links, and shows the data folder without letting anything into it or taking it along", async () => {
        const { dir, places, folder } = await openPlaces();
        // Paperboard's data folder is dir/data here, where Settings may move it; .paperboard is where it is by default
        for (const data of [".paperboard", "data"]) fs.writeFileSync(path.join(folder(data), "secrets.json"), "{}");
        fs.writeFileSync(path.join(folder("home/Notes"), "a.txt"), "a");
        fs.writeFileSync(path.join(folder("home/Old/.paperboard"), "secrets.json"), "{}");
        await expect(places.link(folder("data/inside"))).rejects.toThrow("is in Paperboard's data folder");
        const linked = await places.drive((await places.link(dir)).id);

        const shown = (await linked.list("")).filter((entry) => entry.paperboardData).map((entry) => entry.name).sort();
        expect(shown).toEqual([".paperboard", "data"]);
        for (const data of [".paperboard", "data"]) {
            for (const refused of [
                () => linked.list(data),
                () => linked.readText(`${data}/secrets.json`),
                () => linked.rename(data, "mine"),
                () => linked.toTrash([data]),
                () => linked.delete([data]),
                () => linked.move([data], "home"),
                () => linked.createFolder(data, "new"),
                () => linked.uploadBegin(data, "a.txt", 1),
            ]) {
                await expect((async () => refused())()).rejects.toThrow("Paperboard's data folder");
            }
        }
        await expect(linked.createFolder("home", ".paperboard")).rejects.toThrow("Paperboard's data folder");
        // a folder that holds it isn't deleted, trashed or copied with it
        await expect(linked.delete(["home/Old"])).rejects.toThrow("holds Paperboard's data folder");
        await expect(linked.toTrash(["home/Old"])).rejects.toThrow("holds Paperboard's data folder");
        expect((await linked.parts("")).filter((part) => !part.paperboardData).map((part) => part.name)).toEqual(["home"]);
        expect(fs.readdirSync(path.join(dir, ".paperboard"))).toEqual(["secrets.json"]);
    });

    test("what holds Paperboard's data folder where Settings moved it can't be renamed or moved, inside or out of its place", async () => {
        const { dir, places, folder } = await openPlaces(undefined, [], "home/Documents/Paperboard");
        fs.writeFileSync(path.join(folder("home/Documents/Paperboard"), "secrets.json"), "{}");
        folder("home/Other");
        const home = await places.link(folder("home"));
        const linked = await places.drive(home.id);
        await expect(linked.rename("Documents", "Docs")).rejects.toThrow("“Documents” holds Paperboard's data folder.");
        await expect(linked.move(["Documents"], "Other")).rejects.toThrow("“Documents” holds Paperboard's data folder.");
        await expect(linked.movable("Documents")).rejects.toThrow("“Documents” holds Paperboard's data folder.");
        await linked.movable("Other");
        expect(fs.readdirSync(path.join(dir, "home/Documents/Paperboard"))).toEqual(["secrets.json"]);
    });

    test("picking a folder says why one can't be linked before Link is pressed", async () => {
        const { dir, places, folder, plugged } = await openPlaces();
        const music = folder("home/Music");
        expect((await places.browse(music)).cannotLink).toBeUndefined();
        await places.link(music);
        expect((await places.browse(music)).cannotLink).toContain("already linked");
        // and of each folder in one, for choosing it without opening it
        folder("home/Videos");
        const inHome = (await places.browse(path.dirname(music))).folders;
        expect(inHome.map(({ name, cannotLink }) => [name, cannotLink])).toEqual([
            ["Music", "“Music” is already linked."],
            ["Videos", undefined],
        ]);
        expect((await places.browse(dir)).cannotLink).toBeUndefined();
        expect((await places.browse(path.join(dir, "data/Drive"))).cannotLink).toContain("is in Drive's own files");
        const usb = folder("media/USB");
        plugged.push({ mount: usb, name: "USB" });
        await places.refresh();
        expect((await places.browse(usb)).cannotLink).toContain("is a disk");
    });

    test("links and unlinks at once (two windows) each land, in memory and across a restart", async () => {
        const { dir, places, folder } = await openPlaces();
        const [a, b, c] = ["A", "B", "C"].map((n) => folder(`home/${n}`));
        const first = await places.link(a);
        const [, second] = await Promise.all([places.unlink(first.id), places.link(b), places.link(c)]);
        // the same folder twice at once is linked once
        const twice = await Promise.allSettled([places.link(a), places.link(a)]);
        expect(twice.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
        const names = (list: Place[]) => list.filter((p) => p.kind === "folder").map((p) => p.name);
        expect(names(places.list())).toEqual(["B", "C", "A"]);
        expect(second.name).toBe("B");
        await places.close();
        const again = new Places({
            root: path.join(dir, "data/Drive"),
            paperboardDir: path.join(dir, "data"),
            saved: path.join(dir, "data/places.json"),
            disks: none(),
            onChange: () => {},
            onUnplugged: () => {},
            onProblem: () => {},
        });
        await again.open();
        expect(names(again.list())).toEqual(["B", "C", "A"]);
        await again.close();
    });

    test("linked folders show as there from the first word to the windows, even while disks can't be read", async () => {
        const { dir, places, folder } = await openPlaces();
        const music = await places.link(folder("home/Music"));
        await places.close();
        const pushes: Place[][] = [];
        const again = new Places({
            root: path.join(dir, "data/Drive"),
            paperboardDir: path.join(dir, "data"),
            saved: path.join(dir, "data/places.json"),
            disks: devices(async () => {
                throw new Error("mountinfo is gone");
            }),
            onChange: (list) => pushes.push(list),
            onUnplugged: () => {},
            onProblem: () => {},
        });
        await again.open();
        onTestFinished(() => again.close());
        expect(pushes.length).toBeGreaterThan(0);
        for (const list of pushes) expect(list.find((p) => p.id === music.id)).toMatchObject({ available: true });
    });

    test("two calls at once open a place's drive once", async () => {
        const { places, folder } = await openPlaces();
        const place = await places.link(folder("home/Videos"));
        const [a, b] = await Promise.all([places.drive(place.id), places.drive(place.id)]);
        expect(a).toBe(b);
    });

    test("a linked folder that goes away stays linked, says it's missing, and comes back", async () => {
        const { places, folder } = await openPlaces();
        const projects = folder("home/Projects");
        const place = await places.link(projects);
        fs.rmSync(projects, { recursive: true });
        await expect(places.drive(place.id)).rejects.toThrow("“Projects” isn't there right now");
        expect(places.list().find((p) => p.id === place.id)).toMatchObject({ available: false });
        // back: the next look finds it, without anyone opening it
        folder("home/Projects");
        await places.refresh();
        expect(places.list().find((p) => p.id === place.id)?.available).toBe(true);
        fs.rmSync(projects, { recursive: true });
        await places.refresh();
        expect(places.list().find((p) => p.id === place.id)?.available).toBe(false);
    });

    test("disks show while they're plugged in, and folders on them come and go with them", async () => {
        const { places, plugged, unplugged, folder, pushes } = await openPlaces();
        const usb = folder("media/Samsung T7");
        const photos = folder("media/Samsung T7/Photos");
        plugged.push({ mount: usb, name: "Samsung T7" });
        await places.refresh();
        expect(ids(places.list())).toEqual(["own:Drive", "disk:Samsung T7"]);
        const disk = places.list()[1];
        expect(disk).toMatchObject({ id: diskId({ id: "storage-SamsungT7" }), location: usb, available: true });
        await expect(places.link(usb)).rejects.toThrow("is a disk");
        const linked = await places.link(photos);
        expect(places.list().find((p) => p.id === linked.id)?.disk).toBe(disk.id);

        // pulled out: the disk leaves, its files with it, and the folder on it is missing
        const pulled = `${usb} (pulled out)`;
        fs.renameSync(usb, pulled);
        plugged.length = 0;
        await places.refresh();
        expect(ids(places.list())).toEqual(["own:Drive", "folder:Photos"]);
        expect(places.list()[1]).toMatchObject({ available: false });
        await expect(places.drive(disk.id)).rejects.toThrow("isn't in Drive anymore");
        // nobody asked it to go, so every window is told
        expect(unplugged).toEqual([{ id: disk.id, name: "Samsung T7", ejected: false }]);

        // back in: both are there again
        fs.renameSync(pulled, usb);
        plugged.push({ mount: usb, name: "Samsung T7" });
        await places.refresh();
        expect(places.list().map((p) => p.available)).toEqual([true, true, true]);

        // a read that finds nothing new tells no one
        const before = pushes.length;
        await places.refresh();
        expect(pushes.length).toBe(before);
    });

    // Inventory: Data loss — a protected folder is backed up only from the disk it was on.
    test("a folder on a disk is placed on that disk, not on another with the same name at the same address", async () => {
        const { places, plugged, folder } = await openPlaces();
        const stick = folder("Volumes/Untitled");
        folder("Volumes/Untitled/Photos");
        plugged.push({ mount: stick, name: "Untitled", id: "storage-one" });
        await places.refresh();
        const linked = await places.link(path.join(stick, "Photos"));
        const first = { id: diskId({ id: "storage-one" }), name: "Untitled" };
        expect(places.whereIs(linked.id)).toEqual({ root: path.join(stick, "Photos"), disk: first });
        expect(places.whereIs(first.id)).toEqual({ root: stick, disk: first });

        plugged.length = 0;
        plugged.push({ mount: stick, name: "Untitled", id: "storage-two" });
        await places.refresh();
        expect(places.whereIs(linked.id)?.disk).toEqual({ id: diskId({ id: "storage-two" }), name: "Untitled" });
        expect(places.whereIs("nothing")).toBeNull();
    });

    test("a disk plugged in shows once the devices API says so, and one ejected is said to be ejected", async () => {
        const { places, plugged, unplugged, came, folder, disks, until } = await openPlaces();
        const usb = folder("media/Samsung T7");
        plugged.push({ mount: usb, name: "Samsung T7" });
        const shown = until((list) => ids(list).includes("disk:Samsung T7"));
        disks.change();
        await shown;
        const disk = places.list().find((p) => p.kind === "disk")!;
        expect(came).toEqual([{ name: "Samsung T7", mount: usb }]);

        plugged.length = 0;
        await places.eject(disk.id);
        expect(disks.ejected).toEqual(["storage-SamsungT7"]);
        expect(ids(places.list())).toEqual(["own:Drive"]);
        expect(unplugged).toEqual([{ id: disk.id, name: "Samsung T7", ejected: true }]);
    });

    test("the disks already plugged in when Drive starts aren't said to be plugged in, even after a first read failed", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-places-"));
        const usb = path.join(dir, "media/USB");
        fs.mkdirSync(usb, { recursive: true });
        let readable = false;
        const disks = devices(async () => {
            if (!readable) throw new Error("mountinfo is gone");
            return [{ mount: usb, name: "USB" }];
        });
        const came: string[] = [];
        const places = new Places({
            root: path.join(dir, "data/Drive"),
            paperboardDir: path.join(dir, "data"),
            saved: path.join(dir, "data/places.json"),
            disks,
            onChange: () => {},
            onPlugged: ({ name }) => came.push(name),
            onUnplugged: () => {},
            onProblem: () => {},
        });
        await places.open();
        onTestFinished(async () => {
            await places.close();
            fs.rmSync(dir, { recursive: true, force: true });
        });
        readable = true;
        await places.refresh();
        expect(ids(places.list())).toEqual(["own:Drive", "disk:USB"]);
        expect(came).toEqual([]);
    });

    test("a disk mounted somewhere else is opened there, and isn't said to be unplugged", async () => {
        const { places, plugged, unplugged, came, folder } = await openPlaces();
        const first = folder("media/E");
        fs.writeFileSync(path.join(first, "a.txt"), "a");
        plugged.push({ mount: first, name: "Samsung T7" });
        await places.refresh();
        const disk = places.list().find((p) => p.kind === "disk")!;
        expect((await (await places.drive(disk.id)).list("")).map((e) => e.name)).toEqual(["a.txt"]);

        // the same volume, now at another letter: same id, its files where they are now
        const second = folder("media/F");
        fs.writeFileSync(path.join(second, "b.txt"), "b");
        plugged[0] = { mount: second, name: "Samsung T7" };
        await places.refresh();
        expect(places.list().find((p) => p.id === disk.id)).toMatchObject({ location: second });
        expect((await (await places.drive(disk.id)).list("")).map((e) => e.name)).toEqual(["b.txt"]);
        expect(unplugged).toEqual([]);
        expect(came).toEqual([{ name: "Samsung T7", mount: first }]);
    });

    test("picking a folder lists the folders in one, hidden ones and files left out", async () => {
        const { dir, places, folder } = await openPlaces();
        const home = folder("home");
        folder("home/Desktop");
        folder("home/.cache");
        fs.writeFileSync(path.join(home, "notes.txt"), "x");
        fs.symlinkSync(path.join(home, "Desktop"), path.join(home, "Shortcut"));
        fs.symlinkSync(path.join(home, "gone"), path.join(home, "Broken"));
        const listed = await places.browse(home);
        expect(listed).toMatchObject({ path: home, name: "home" });
        expect(listed.parents.at(-1)).toEqual({ name: path.basename(dir), path: path.dirname(home) });
        expect(listed.folders.map((f) => f.name)).toEqual(["Desktop", "Shortcut"]);
        expect((await places.browse("")).path).toBe(os.homedir());
        await expect(places.browse("relative")).rejects.toThrow("not a folder on this computer");
        await expect(places.browse(path.join(home, "Nope"))).rejects.toThrow("isn't there");
    });

    test("disks that can't be read are a problem until they can be again, from the first look on", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-places-"));
        // each report the looks make, as they make it
        const reports: { key: string; error: string | null }[] = [];
        let heard: (report: { key: string; error: string | null }) => void = (report) => reports.push(report);
        const next = () => new Promise<{ key: string; error: string | null }>((resolve) => (heard = resolve));
        let broken = true;
        const pushes: string[][] = [];
        const places = new Places({
            root: path.join(dir, "data/Drive"),
            paperboardDir: path.join(dir, "data"),
            saved: path.join(dir, "data/places.json"),
            disks: devices(async () => {
                if (broken) throw new Error("mountinfo is gone");
                return [];
            }),
            onChange: (list) => pushes.push(list.map((p) => p.id)),
            onUnplugged: () => {},
            onProblem: (key, _title, error) => heard({ key, error: error === null ? null : String(error) }),
        });
        // the first look fails too, and Drive still opens with its own folder
        await places.open();
        onTestFinished(async () => {
            await places.close();
            fs.rmSync(dir, { recursive: true, force: true });
        });
        expect(reports).toEqual([{ key: "look", error: "Error: mountinfo is gone" }]);
        // every window still sees Drive's own folder
        expect(pushes).toEqual([["drive"]]);
        broken = false;
        expect(await next()).toEqual({ key: "look", error: null });
    });
});
