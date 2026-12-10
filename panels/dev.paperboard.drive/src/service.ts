// Drive's background service: it owns the places Drive shows (its own
// folder in the panel's data, the disks plugged in, the folders linked from
// this computer), and does everything the page and the blocks ask of them.
// The places live in the service's state, which every window mirrors; a disk
// pulled out without Eject is said once, as an event, to every window. Each
// change to files says which folders of which place it touched, so every
// open window lists them again. Uploads a stop cut short leave their parts
// behind, which a later list of their folder removes (Drive.list). Copies and
// moves between places, of this computer or another, run here too, and so go
// on when the window that began them closes (transfers.ts).
import fs from "node:fs";
import path from "node:path";
import * as os from "node:os";
import { paperboardDirIn, readFileIfThere } from "@mileniumhq/paperapi/dataDir";
import { backupApi, blockFile, blocksApi, computersApi, createDeviceApi, definePanelService, errorMessage, fileApi, newClientId, onComputer, problemsApi, type CallHandlers, type ContractContext } from "@mileniumhq/paperapi";
import { driveBlocks } from "./blocks";
import { DRIVE_FOLDER, driveContract, ancestorsOf, OWN_PLACE, PANEL_ID, parentOf, type BackupRef, type Version } from "./lib/contract";
import { pathParts, readPiece, within, type Drive } from "./lib/drive";
import { Places } from "./lib/places";
import { Protection } from "./lib/protection";
import { Recents } from "./lib/recents";
import { search } from "./lib/search";
import { Stars } from "./lib/starred";
import { following, type Following } from "./lib/following";
import { CannotTrash, PartlyDone, type Trash } from "./lib/trash";
import { Transfers, type RemoteDrive } from "./lib/transfers";

type Ctx = ContractContext<typeof driveContract>;

/** Which folders are linked into Drive. */
const PLACES_FILE = "places.json";
/** Which files were opened, or came in, lately. */
const RECENTS_FILE = "recents.json";
/** Which files and folders have a star. */
const STARRED_FILE = "starred.json";
/** Which folders are backed up, and how often. */
const PROTECTED_FILE = "protected.json";
/** What is packed for a page to save: each is there this long. */
const PACKED_FOLDER = "packed";
const PACKED_MS = 60 * 60_000;
/** How often the trash is looked through for what is old. */
const SWEEP_MS = 60 * 60_000;

let places: Places | null = null;
let context: Ctx | null = null;
let transfers: Transfers | null = null;
let protection: Protection | null = null;
let recents: Recents | null = null;
let stars: Stars | null = null;
let follows: Following | null = null;
/** the searches under way, by the id they were begun with */
const searches = new Map<string, AbortController>();
let data = "";

function ready(): Places {
    if (!places) throw new Error("Drive is still starting.");
    return places;
}

const drive = (place: string) => ready().drive(place);

function changed(place: string, folders: string[]) {
    // and the folder each is in, where it says how many items it holds
    context?.emit("changed", { place, folders: [...new Set(folders.flatMap((folder) => [folder, parentOf(folder)]))] });
    places?.changed(place);
}

/** A folder for something packed, which is removed once it has been there for a while. */
async function packInto(): Promise<{ dir: string; drop(): Promise<void> }> {
    const dir = path.join(data, PACKED_FOLDER, newClientId("packed"));
    await fs.promises.mkdir(dir, { recursive: true });
    const drop = () => fs.promises.rm(dir, { recursive: true, force: true });
    const look = async () => {
        // one still being packed stays until it has been there that long
        const names = await fs.promises.readdir(dir).catch(() => []); // quiet: it's gone already
        const written = await Promise.all(names.map((name) => fs.promises.stat(path.join(dir, name)).then(({ mtimeMs }) => mtimeMs, () => 0))); // quiet: as above
        const left = Math.max(0, ...written) + PACKED_MS - Date.now();
        if (left <= 0) await drop();
        else wait(left);
    };
    const wait = (ms: number) =>
        setTimeout(() => {
            // quiet: what can't be removed now goes when Drive next starts
            look().catch((err) => console.error("[drive] what was packed couldn't be removed:", err));
        }, ms).unref?.();
    wait(PACKED_MS);
    return { dir, drop };
}

const inData = (file: string) => path.relative(data, file).split(path.sep).join("/");

/** Every place that's here. */
async function here(): Promise<{ place: string; drive: Drive }[]> {
    const opened = await Promise.all(
        ready().list().filter(({ available }) => available).map(async ({ id }) => {
            // quiet: a place that has just left isn't here
            const found = await drive(id).catch(() => null);
            return found && { place: id, drive: found };
        }),
    );
    return opened.filter((found) => found !== null);
}

/** The trash of every place that's here. */
const trashes = async (): Promise<{ place: string; trash: Trash }[]> => (await here()).map(({ place, drive: found }) => ({ place, trash: found.trash }));

/** Files were opened, or came in. */
async function touched(place: string, paths: readonly string[]) {
    await recents!.add(place, paths);
    context?.emit("recentsChanged", {});
}
/** The same, when nothing waits to hear it failed. */
const note = (place: string, paths: readonly string[]) =>
    void touched(place, paths).catch((err) => console.error("[drive] the recent files couldn't be kept:", err)); // quiet: only Recents misses them

/** Stars changed because someone asked: every window hears it, and the asker hears a failure. */
async function starsChanged(change: Promise<boolean>) {
    if (await change) context?.emit("starredChanged", {});
}
/** Stars follow what they're on, which has already changed: a star that can't follow is a problem to see, not a failure of that change. */
async function followStars(change: Promise<boolean>) {
    try {
        await starsChanged(change);
        problemsApi.clear(PANEL_ID, "stars");
    } catch (err) {
        // while the file can't be read, that problem says why, and clears with it
        if (!stars!.unreadable) problemsApi.report(PANEL_ID, { key: "stars", title: "Drive couldn't keep a star with its file", message: errorMessage(err) });
    }
}
/** Something was renamed or moved: its star and its backups go along. */
async function moved(from: { place: string; path: string }, to: { place: string; path: string }) {
    await follows!.moved(from, to);
    await protection!.moved(from, to);
}

let telling = false;
/** A place's trash changed: told once for all that changed together. */
function trashChanged() {
    if (telling) return;
    telling = true;
    setTimeout(() => {
        telling = false;
        tellTrash();
    });
}
function tellTrash() {
    context?.emit("trashChanged", {});
    // the folders in it are added up afterwards, so no list waits for that
    void (async () => {
        for (const { trash } of await trashes()) if (await trash.measure()) context?.emit("trashChanged", {});
    })().catch((err) => console.error("[drive] the trash couldn't be added up:", err)); // quiet: it shows without its sizes
}

async function protect(place: string, folder: string, everyHours: number, keep: number) {
    // it's there, and a folder
    const on = await drive(place);
    if (folder !== "" && (await on.stat(folder)).kind !== "folder") throw new Error(`“${folder}” isn't a folder.`);
    if (!(await backupApi.status(PANEL_ID)).location) throw new Error("Choose where backups go first.");
    return protection!.protect(place, folder, everyHours, keep);
}

/** Drive's blocks are registered: before then there's no flow to tell */
let blocksReady = false;
/** A flow hears a disk come or go; one it couldn't be told of is a problem until the next is told. */
function tellBlocks(event: "disk-plugged-in" | "disk-unplugged", payload: { name: string; folder: string }) {
    if (!blocksReady) return;
    blocksApi.panel(PANEL_ID).fire(event, payload).then(
        () => problemsApi.clear(PANEL_ID, "blocks"),
        (err: unknown) => problemsApi.report(PANEL_ID, { key: "blocks", title: "Blocks didn't hear a disk come or go", message: errorMessage(err) }),
    );
}

/** the places whose trash has a problem the panel shows */
const trashProblems = new Set<string>();
function trashProblem(place: string, title: string, err: unknown) {
    trashProblems.add(place);
    problemsApi.report(PANEL_ID, { key: `trash:${place}`, title, message: errorMessage(err) });
}
function clearTrashProblem(place: string) {
    trashProblems.delete(place);
    problemsApi.clear(PANEL_ID, `trash:${place}`);
}

/** What has been in the trash for its 30 days goes. */
async function sweepTrash() {
    for (const { place, trash } of await trashes()) {
        try {
            await follows!.sweep(place, trash);
            clearTrashProblem(place);
        } catch (err) {
            trashProblem(place, "Drive can't clear what is old from the trash", err);
        }
    }
}

/** A place of another computer's Drive. */
function remoteDrive(computer: string, place: string): RemoteDrive {
    const { calls } = onComputer(computer).service(driveContract);
    return {
        part: (path) => calls.part({ place, path }),
        parts: (folder) => calls.parts({ place, folder }),
        read: (path, offset) => calls.read({ place, path, offset }),
        delete: (paths) => calls.delete({ place, paths }),
    };
}

const isThisComputer = async (id: string) => (await computersApi.list()).some((computer) => computer.isThis && computer.id === id);

/** Paperboard copies from one target's backups one at a time: what is asked meanwhile waits here. */
const copying = new Map<string, Promise<unknown>>();
function oneAtATime<T>(panelId: string, target: string | null, copy: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([panelId, target]);
    const next = (copying.get(key) ?? Promise.resolve()).then(copy, copy);
    copying.set(key, next);
    const done = () => {
        if (copying.get(key) === next) copying.delete(key);
    };
    next.then(done, done);
    return next;
}

/** Makes a backup one archive in a folder of this computer; what it is called there. */
const copyBackup = (backup: BackupRef, into: string, onBytes?: (done: number, total: number) => void) => oneAtATime(backup.panelId, backup.target, () => copyOne(backup, into, onBytes));
async function copyOne({ panelId, target, backupId, locationId, name }: BackupRef, into: string, onBytes?: (done: number, total: number) => void): Promise<string[]> {
    const of = target === null ? {} : { target };
    const off = onBytes
        ? backupApi.onProgress(panelId, ({ target: moved, progress }) => {
              if (moved === target && progress?.kind === "copy" && progress.step === "downloading" && progress.done !== null && progress.total !== null) onBytes(progress.done, progress.total);
          })
        : undefined;
    try {
        return await backupApi.copy(panelId, backupId, { into, as: "archive", name }, { ...of, locationId });
    } finally {
        off?.();
    }
}

/** Copies files of a backup of a protected folder into a folder of this computer; what each is called there. */
async function copyVersion({ target, backupId, locationId }: Version, paths: string[], into: string, onBytes?: (done: number, total: number) => void): Promise<string[]> {
    const off = onBytes
        ? backupApi.onProgress(PANEL_ID, ({ target: moved, progress }) => {
              if (moved === target && progress?.kind === "copy" && progress.step === "downloading" && progress.done !== null && progress.total !== null) onBytes(progress.done, progress.total);
          })
        : undefined;
    try {
        return await backupApi.copy(PANEL_ID, backupId, { into, paths }, { target, locationId });
    } finally {
        off?.();
    }
}

/** Stops showing a linked folder, and backing it up. */
async function unlink(id: string): Promise<void> {
    await ready().unlink(id);
    await protection!.unprotectPlace(id);
}

const calls: CallHandlers<typeof driveContract> = {
    link: ({ folder }) => ready().link(folder),
    unlink: ({ id }) => unlink(id),
    eject: ({ id }) => ready().eject(id),
    browse: ({ folder }) => ready().browse(folder),
    list: async ({ place, folder }) => (await drive(place)).list(folder),
    listIfThere: async ({ place, folder }) => (await drive(place)).listIfThere(folder),
    stat: async ({ place, path }) => (await drive(place)).stat(path),
    createFolder: async ({ place, folder, name }) => {
        const entry = await (await drive(place)).createFolder(folder, name);
        changed(place, [folder]);
        return entry;
    },
    rename: async ({ place, path, name }) => {
        const entry = await (await drive(place)).rename(path, name);
        changed(place, [parentOf(path)]);
        await moved({ place, path }, { place, path: entry.path });
        return entry;
    },
    bring: async ({ place, folder, from, effect, exists }) => {
        const other = (await isThisComputer(from.computer)) ? { drive: await drive(from.place), place: from.place } : { remote: remoteDrive(from.computer, from.place) };
        const { taken, id } = await transfers!.bring({ place, folder, effect, exists, paths: from.paths, from: other });
        return { taken, id };
    },
    bringBackups: ({ place, folder, backups }) => transfers!.bringBackups(place, folder, backups),
    packBackup: async ({ backup }) => {
        const { dir, drop } = await packInto();
        try {
            const [name] = await copyBackup(backup, dir);
            return { path: inData(path.join(dir, name!)) };
        } catch (err) {
            await drop();
            throw err;
        }
    },
    search: async ({ id, query, within }) => {
        const stop = new AbortController();
        searches.set(id, stop);
        try {
            const opened = within ? [{ ...within, drive: await drive(within.place) }] : (await here()).map(({ place, drive: found }) => ({ place, drive: found, folder: "" }));
            return { more: await search(query, opened, (place, entries) => context?.emit("found", { id, place, entries }), stop.signal) };
        } finally {
            searches.delete(id);
        }
    },
    searchStop: ({ id }) => searches.get(id)?.abort(),
    // quiet: a place that isn't here has no recent files to show
    recents: () => recents!.list((place) => drive(place).catch(() => null)),
    opened: ({ place, path: file }) => touched(place, [file]),
    // quiet: a place that isn't here has no starred files to show
    starred: () => stars!.list((place) => drive(place).catch(() => null)),
    star: ({ place, paths, starred }) => starsChanged(stars!.set(place, paths, starred)),
    zip: async ({ place, paths }) => ({ id: (await transfers!.zip(place, paths)).id }),
    makeFolders: async ({ place, folder, paths }) => {
        const made = await (await drive(place)).makeTree(folder, paths);
        changed(place, [folder]);
        return { paths: made };
    },
    protect: ({ place, path: folder, everyHours, keep }) => protect(place, folder, everyHours, keep),
    protectChange: ({ id, ...change }) => protection!.change(id, change),
    unprotect: ({ id }) => protection!.unprotect(id),
    backUp: ({ id }) => protection!.backUp(id),
    bringVersion: async ({ place, folder, version, paths, exists }) => ({ id: (await transfers!.bringVersion(place, folder, version, paths, exists)).id }),
    oldFile: ({ version, path: file }) => oneAtATime(PANEL_ID, version.target, async () => {
        const { dir, drop } = await packInto();
        try {
            const [name] = await copyVersion(version, [file], dir);
            return { path: inData(path.join(dir, name!)) };
        } catch (err) {
            await drop();
            throw err;
        }
    }),
    readPacked: async ({ path: file, offset }) => {
        const packed = path.join(data, PACKED_FOLDER);
        const full = path.join(data, ...pathParts(file));
        if (!within(full, packed) || !within(await fs.promises.realpath(full), await fs.promises.realpath(packed))) throw new Error("That isn't something Drive packed.");
        const piece = await readPiece(full, offset);
        return { data: piece.data.toString("base64"), size: piece.size };
    },
    stopTransfer: ({ id }) => transfers!.stop(id),
    parts: async ({ place, folder }) => (await drive(place)).parts(folder),
    part: async ({ place, path: item }) => (await drive(place)).part(item),
    trash: async ({ place, paths }) => {
        try {
            const ids = await follows!.toTrash(place, await drive(place), paths);
            changed(place, paths.map(parentOf));
            return { ids, cannot: null };
        } catch (err) {
            // quiet: the page asks whether to delete them for good instead
            if (err instanceof CannotTrash) return { ids: [], cannot: err.message };
            throw err;
        }
    },
    trashed: async () => {
        const lists = await Promise.all(
            (await trashes()).map(async ({ place, trash }) => {
                try {
                    return (await trash.list()).map((item) => ({ place, ...item }));
                } catch (err) {
                    // one that can't be read keeps none of the others from showing
                    trashProblem(place, "Drive can't read a disk's trash", err);
                    return [];
                }
            }),
        );
        return lists.flat().sort((a, b) => b.deleted - a.deleted);
    },
    putBack: async ({ place, ids }) => {
        const shown = (paths: readonly string[]) => changed(place, paths.flatMap((item) => ancestorsOf(item).map(parentOf)));
        try {
            const paths = await follows!.putBack(place, await drive(place), ids);
            shown(paths);
            return { paths };
        } catch (err) {
            // what came back before it failed is there to see
            if (err instanceof PartlyDone) shown(err.done);
            throw err;
        }
    },
    trashRemove: async ({ place, ids }) => {
        try {
            await follows!.removeFromTrash(place, (await drive(place)).trash, ids);
        } finally {
            places?.changed(place);
        }
    },
    delete: async ({ place, paths }) => {
        await (await drive(place)).delete(paths);
        changed(place, paths.map(parentOf));
        await followStars(stars!.deleted(place, paths));
    },
    uploadBegin: async ({ place, folder, name, size }) => (await drive(place)).uploadBegin(folder, name, size),
    uploadPut: async ({ place, id, offset, data }) => (await drive(place)).uploadPut(id, offset, Buffer.from(data, "base64")),
    uploadFinish: async ({ place, id }) => {
        const entry = await (await drive(place)).uploadFinish(id);
        changed(place, [parentOf(entry.path)]);
        note(place, [entry.path]);
        return entry;
    },
    uploadCancel: async ({ place, id }) => (await drive(place)).uploadCancel(id),
    read: async ({ place, path: file, offset }) => {
        const piece = await (await drive(place)).read(file, offset);
        return { data: piece.data.toString("base64"), size: piece.size, modified: piece.modified };
    },
};

export default definePanelService({
    contract: driveContract,
    calls,
    // an upload's page that went sends nothing more, and one on another computer can't say so as it goes
    async onPagesChanged(_ctx, open) {
        if (open === 0) await places?.endUploads();
    },
    beforeBackup(_ctx, { target }) {
        if (target === null || !protection) throw new Error("Drive backs up the folders you choose.");
        return protection.contents(target);
    },
    async onInit(ctx) {
        context = ctx;
        // a problem the last run left (Drive reports only its looks) is said again only if it's still one
        problemsApi.clear(PANEL_ID);
        data = await fileApi.getPath("", PANEL_ID);
        // what a stop left packed
        await fs.promises.rm(path.join(data, PACKED_FOLDER), { recursive: true, force: true });
        recents = new Recents(path.join(data, RECENTS_FILE));
        // quiet: without it Recents begins empty
        await recents.open().catch((err) => console.error("[drive] the recent files couldn't be read:", err));
        stars = new Stars(path.join(data, STARRED_FILE), (error) => {
            if (error === null) problemsApi.clear(PANEL_ID, "starred");
            else problemsApi.report(PANEL_ID, { key: "starred", title: "Drive can't read your starred files", message: error.message });
        });
        // quiet: said as a problem; Starred and starring say why until the file can be read
        await stars.open().catch(() => {});
        follows = following(stars, followStars);
        transfers = new Transfers({
            drive,
            onChange: (list) => ctx.setState({ transfers: list }),
            onArrived: ({ id, place }, paths, linksLeft) => {
                ctx.emit("arrived", { id, place, paths, linksLeft });
                note(place, paths);
            },
            changed,
            packInto,
            copyVersion: (version, ...copy) => oneAtATime(PANEL_ID, version.target, () => copyVersion(version, ...copy)),
            // quiet: its next backup says it isn't there
            onMoved: (from, to) => void moved(from, to).catch((err) => console.error("[drive] a protected folder's move couldn't be kept:", err)),
            onPacked: (id, file) => ctx.emit("packed", { id, path: inData(file), name: path.basename(file) }),
            copyBackup,
        });
        const opened = new Places({
            root: path.join(data, DRIVE_FOLDER),
            paperboardDir: paperboardDirIn(os.homedir(), path.join, readFileIfThere(fs)),
            saved: path.join(data, PLACES_FILE),
            disks: createDeviceApi(),
            onChange: (list) => {
                ctx.setState({ places: list });
                // one that left, unlinked or unplugged, takes the problem of its trash along
                for (const id of trashProblems) if (!list.some((place) => place.id === id && place.available)) clearTrashProblem(id);
            },
            onTrash: trashChanged,
            onPlugged: (disk) => tellBlocks("disk-plugged-in", { name: disk.name, folder: disk.mount }),
            onUnplugged: (disk, ejected) => {
                // the windows warn of one pulled out without Eject
                if (!ejected) ctx.emit("unplugged", { id: disk.id, name: disk.name });
                tellBlocks("disk-unplugged", { name: disk.name, folder: disk.mount });
            },
            onProblem: (key, title, error) => {
                if (error === null) problemsApi.clear(PANEL_ID, key);
                else problemsApi.report(PANEL_ID, { key, title, message: errorMessage(error) });
            },
        });
        await opened.open();
        places = opened;
        protection = new Protection({
            saved: path.join(data, PROTECTED_FILE),
            where: (id) => opened.whereIs(id),
            nameOf: (id) => opened.list().find((one) => one.id === id)?.name ?? "Folder",
            onChange: (list) => ctx.setState({ protected: list }),
            onProblem: (id, title, error) => {
                if (error === null) problemsApi.clear(PANEL_ID, `backup:${id}`);
                else problemsApi.report(PANEL_ID, { key: `backup:${id}`, title, message: errorMessage(error) });
            },
            backups: {
                create: (target, label) => backupApi.create(PANEL_ID, { target, ...(label === null ? {} : { label }) }),
                list: (target) => backupApi.list(PANEL_ID, { target }),
                delete: (target, id) => backupApi.delete(PANEL_ID, id, { target }),
            },
        });
        await protection.open();
        trashChanged();
        await sweepTrash();
        setInterval(() => void sweepTrash(), SWEEP_MS).unref?.();
        await blocksApi.panel(PANEL_ID).register(
            driveBlocks(
                opened.own,
                protection,
                {
                    protect,
                    moved,
                    toTrash: (paths) => follows!.toTrash(OWN_PLACE, opened.own, paths),
                    putBack: (ids) => follows!.putBack(OWN_PLACE, opened.own, ids),
                    removeFromTrash: (ids) => follows!.removeFromTrash(OWN_PLACE, opened.own.trash, ids),
                    star: (paths, starred) => starsChanged(stars!.set(OWN_PLACE, paths, starred)),
                    starred: async () => (await stars!.list(async (place) => (place === OWN_PLACE ? opened.own : null))).map(({ entry }) => entry.path),
                    computers: () => computersApi.list(),
                    copy: async (item, folder, computer) => {
                        const from = computer === null || (await isThisComputer(computer)) ? { drive: opened.own, place: OWN_PLACE } : { remote: remoteDrive(computer, OWN_PLACE) };
                        const { landed } = await transfers!.bring({ place: OWN_PLACE, folder, effect: "copy", exists: "both", paths: [item], from });
                        return (await landed!)[0]!;
                    },
                    versions: async (target) =>
                        (await backupApi.everywhere(PANEL_ID)).flatMap(({ location, backups }) =>
                            backups.filter((record) => record.target === target).map((record) => ({ version: { target, backupId: record.id, locationId: location.id }, at: Date.parse(record.createdAt) })),
                        ),
                    namesIn: async ({ target, backupId, locationId }, folder) => (await backupApi.contents(PANEL_ID, backupId, folder, { target, locationId })).entries.map(({ name }) => name),
                    bringVersion: async (folder, version, paths) => (await transfers!.bringVersion(OWN_PLACE, folder, version, paths, "replace")).landed,
                    zip: async (item) => {
                        const [file] = await (await transfers!.zip(OWN_PLACE, [item])).landed;
                        try {
                            return await blockFile(path.basename(file!), "application/zip", { path: file! });
                        } finally {
                            await fs.promises.rm(path.dirname(file!), { recursive: true, force: true });
                        }
                    },
                    link: async (folder) => void (await opened.link(folder)),
                    unlink: async (folder) => {
                        // quiet: a linked folder that isn't there now is known by its path alone
                        const real = await fs.promises.realpath(folder).catch(() => folder);
                        const linked = opened.list().find((place) => place.kind === "folder" && (place.location === folder || place.location === real));
                        if (!linked) throw new Error(`“${folder}” isn't linked.`);
                        await unlink(linked.id);
                    },
                    eject: async (folder) => {
                        const disk = opened.list().find((place) => place.kind === "disk" && place.location === folder);
                        if (!disk) throw new Error(`No disk is plugged in at “${folder}”.`);
                        await opened.eject(disk.id);
                    },
                    recents: async () => (await recents!.list(async (place) => (place === OWN_PLACE ? opened.own : null))).map(({ entry }) => entry.path),
                },
                (folders) => changed(OWN_PLACE, folders),
            ),
        );
        blocksReady = true;
        console.log(`[${PANEL_ID}] service ready.`);
    },
});
