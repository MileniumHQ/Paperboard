// Drive's background service: it owns the places Drive shows (its own
// folder in the panel's data, the disks plugged in, the folders linked from
// this computer), and does everything the page and the blocks ask of them.
// The places live in the service's state, which every window mirrors; a disk
// pulled out without Eject is said once, as an event, to every window. Each
// change to files says which folders of which place it touched, so every
// open window lists them again. Uploads a stop cut short leave their parts
// behind, which a later list of their folder removes (Drive.list). Copies and
// moves between places, of this computer or another, run here too, and so go
// on when the window that began them closes (transfers.ts). Files added,
// changed and removed in any place are told to the flows that listen.
import fs from "node:fs";
import path from "node:path";
import * as os from "node:os";
import { paperboardDirIn, readFileIfThere } from "@mileniumhq/paperapi/dataDir";
import { backupApi, blocksApi, computersApi, createDeviceApi, definePanelService, errorMessage, fileApi, newClientId, onComputer, packageApi, problemsApi, type CallHandlers, type ContractContext } from "@mileniumhq/paperapi";
import { driveBlocks, fileEvent, FILE_EVENTS } from "./blocks";
import { Albums } from "./lib/albums";
import { DRIVE_FOLDER, driveContract, ancestorsOf, OWN_PLACE, PANEL_ID, parentOf, PHOTOS_AT_ONCE, type BackupRef, type Version } from "./lib/contract";
import { pathParts, readPiece, within, type Drive } from "./lib/drive";
import { describeCities } from "./lib/cities";
import { isPhotoName, readPhotoInfo } from "./lib/photoInfo";
import { Photos } from "./lib/photos";
import { SCREEN_EDGE, Tiles, type Pictures } from "./lib/pictures";
import { Places } from "./lib/places";
import { Protection } from "./lib/protection";
import { Recents } from "./lib/recents";
import { search } from "./lib/search";
import { Stars } from "./lib/starred";
import { following, type Following } from "./lib/following";
import { People } from "./lib/people";
import { Recognition } from "./lib/recognition";
import { Records } from "./lib/records";
import { DIMENSIONS } from "./lib/searchModel";
import { CannotTrash, PartlyDone, type Trash } from "./lib/trash";
import { Thread } from "./lib/thread";
import { Transfers, type RemoteDrive } from "./lib/transfers";
import type { FileChangeKind } from "./lib/watch";
import { t } from "./lang";

type Ctx = ContractContext<typeof driveContract>;

/** Which folders are linked into Drive. */
const PLACES_FILE = "places.json";
/** Which files were opened, or came in, lately. */
const RECENTS_FILE = "recents.json";
/** Which files and folders have a star. */
const STARRED_FILE = "starred.json";
/** Which photos are in the places, and the small pictures drawn of them. */
const PHOTOS_FILE = "photos.json";
const TILES_FOLDER = "photo-tiles";
/** Whether what's in photos is recognized, and what they were described as. */
const RECOGNITION_FILE = "recognition.json";
const DESCRIPTIONS_FOLDER = "photo-descriptions";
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
let albums: Albums | null = null;
let photos: Photos | null = null;
let pictures: Pictures | null = null;
let tiles: Tiles | null = null;
let people: People | null = null;
let recognition: Recognition | null = null;
let follows: Following | null = null;
/** the searches under way, by the id they were begun with */
const searches = new Map<string, AbortController>();
let data = "";

function ready(): Places {
    if (!places) throw new Error(t("errors.starting"));
    return places;
}

const drive = (place: string) => ready().drive(place);

function changed(place: string, folders: string[]) {
    // and the folder each is in, where it says how many items it holds
    context?.emit("changed", { place, folders: [...new Set(folders.flatMap((folder) => [folder, parentOf(folder)]))] });
    places?.changed(place);
    photos?.changed(place, folders).catch((err) => console.error("[drive] the photos in a folder couldn't be looked at again:", err)); // quiet: the next look at Photos finds them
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
        if (!stars!.unreadable) problemsApi.report(PANEL_ID, { key: "stars", title: t("problems.starFollow"), message: errorMessage(err) });
    }
}
async function albumsChanged(change: Promise<boolean>) {
    if (await change) context?.emit("albumsChanged", {});
}
/** The same, for the photos in albums. */
async function followAlbums(change: Promise<boolean>) {
    try {
        await albumsChanged(change);
        problemsApi.clear(PANEL_ID, "album");
    } catch (err) {
        if (!albums!.unreadable) problemsApi.report(PANEL_ID, { key: "album", title: t("problems.albumFollow"), message: errorMessage(err) });
    }
}
async function peopleChanged(change: Promise<boolean>) {
    if (await change) context?.emit("peopleChanged", {});
}
/** The same, for the faces that aren't someone's. */
async function followPeople(change: Promise<boolean>) {
    try {
        await peopleChanged(change);
        problemsApi.clear(PANEL_ID, "person");
    } catch (err) {
        if (!people!.unreadable) problemsApi.report(PANEL_ID, { key: "person", title: t("problems.peopleFollow"), message: errorMessage(err) });
    }
}
/** A photo's file as it is now, checked, and how its pixels are turned. */
async function photoAt(place: string, file: string) {
    if (!isPhotoName(file)) throw new Error(t("errors.notPhoto", { name: file }));
    const on = await drive(place);
    const [full, { size, modified }] = await Promise.all([on.locate(file), on.stat(file)]);
    const known = photos!.known(place, file);
    const { orientation } = known && known.size === size && known.modified === modified ? known : ((await readPhotoInfo(full)) ?? { orientation: 1 });
    return { full, orientation, of: { path: file, size, modified } };
}
/** Something was renamed or moved: its star, its albums and its backups go along. */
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
    if (folder !== "" && (await on.stat(folder)).kind !== "folder") throw new Error(t("errors.notFolder", { name: folder }));
    if (!(await backupApi.status(PANEL_ID)).location) throw new Error(t("errors.noLocation"));
    return protection!.protect(place, folder, everyHours, keep);
}

/** Drive's blocks are registered: before then there's no flow to tell */
let blocksReady = false;
/** what is told to Blocks, in turn: a file removed is heard before one added in its place */
let toBlocks: Promise<void> = Promise.resolve();
/** A flow hears a disk come or go, or a file change; one it couldn't be told of is a problem until the next is told. */
function tellBlocks(event: "disk-plugged-in" | "disk-unplugged" | (typeof FILE_EVENTS)[FileChangeKind], payload: Record<string, string>) {
    if (!blocksReady) return;
    toBlocks = toBlocks.then(() =>
        blocksApi.panel(PANEL_ID).fire(event, payload).then(
            () => problemsApi.clear(PANEL_ID, "blocks"),
            (err: unknown) => problemsApi.report(PANEL_ID, { key: "blocks", title: t("problems.blocks"), message: errorMessage(err) }),
        ),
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
            trashProblem(place, t("problems.trashSweep"), err);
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
    await photos!.forget(id);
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
        const started = await transfers!.bring({ place, folder, effect, exists, paths: from.paths, from: other });
        return { taken: started.taken, id: "id" in started ? started.id : null };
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
    photos: async ({ from }) => (await photos!.list()).slice(from, from + PHOTOS_AT_ONCE),
    photosLook: async () => {
        await photos!.look();
        recognition!.update();
    },
    photoTile: async ({ place, path: file }) => {
        const { full, orientation, of } = await photoAt(place, file);
        return { data: Buffer.from(await tiles!.get(place, of, full, orientation)).toString("base64") };
    },
    photoScreen: async ({ place, path: file }) => {
        const { full, orientation } = await photoAt(place, file);
        return { data: Buffer.from(await pictures!.ask({ file: full, shape: "whole", edge: SCREEN_EDGE, orientation })).toString("base64") };
    },
    cities: async ({ ids, language }) => describeCities(ids, language),
    recognitionSet: ({ on, changed: at }) => recognition!.set(on, at),
    photosDescribed: ({ words }) => recognition!.find(words),
    photoTopics: () => recognition!.topics(),
    people: () => people!.list(),
    personSet: ({ person }) => peopleChanged(people!.set(person)),
    faceNot: ({ person, ...face }) => peopleChanged(people!.not(face, person)),
    faceTile: async ({ place, path: file, face }) => {
        const { full, orientation, of } = await photoAt(place, file);
        return { data: Buffer.from(await tiles!.get(place, of, full, orientation, { face, box: await people!.boxOf(place, of, face) })).toString("base64") };
    },
    albums: () => albums!.list(),
    albumAdd: ({ album, place, paths }) => albumsChanged(albums!.add(album, place, paths)),
    albumRemove: ({ album, place, paths }) => albumsChanged(albums!.remove(album, place, paths)),
    albumSet: ({ album }) => albumsChanged(albums!.set(album)),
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
                    trashProblem(place, t("problems.trashRead"), err);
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
        await follows!.deleted(place, paths);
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
        if (target === null || !protection) throw new Error(t("errors.wholeBackup"));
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
            else problemsApi.report(PANEL_ID, { key: "starred", title: t("problems.starred"), message: error.message });
        });
        // quiet: said as a problem; Starred and starring say why until the file can be read
        await stars.open().catch(() => {});
        albums = new Albums(data, (error) => {
            if (error === null) problemsApi.clear(PANEL_ID, "albums");
            else problemsApi.report(PANEL_ID, { key: "albums", title: t("problems.albums"), message: error.message });
        });
        // quiet: said as a problem, as the stars are
        await albums.open().catch(() => {});
        // built beside this file; a stage or a test runs them from source
        const script = (name: string) => new URL(`./${name}${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url);
        people = new People({
            dir: data,
            thread: new Thread(script("groupWorker")),
            photos: () => photos!.list(),
            since: () => recognition!.changed,
            onUnread: (error) => {
                if (error === null) problemsApi.clear(PANEL_ID, "people");
                else problemsApi.report(PANEL_ID, { key: "people", title: t("problems.people"), message: error.message });
            },
        });
        // quiet: said as a problem, as the stars are
        await people.open().catch(() => {});
        follows = following([
            { marks: stars, follow: followStars },
            { marks: albums.photos, follow: followAlbums },
            { marks: people.nots, follow: followPeople },
        ]);
        pictures = new Thread(script("pictureWorker"));
        tiles = new Tiles(path.join(data, TILES_FOLDER), pictures);
        photos = new Photos({
            file: path.join(data, PHOTOS_FILE),
            here,
            onChange: () => {
                ctx.emit("photosChanged", {});
                people!.stale();
                recognition!.update();
            },
            onLooked: async (place, found) => {
                await (found.length === 0 ? tiles!.forget(place) : tiles!.sweep(place, found));
                await recognition!.keep(place, found);
            },
        });
        await photos.open();
        recognition = new Recognition({
            file: path.join(data, RECOGNITION_FILE),
            descriptions: new Records(path.join(data, DESCRIPTIONS_FOLDER), DIMENSIONS),
            people,
            thread: new Thread(script("recognizeWorker")),
            packages: packageApi,
            photos: () => photos!.list(),
            open: ({ place, path: file }) => photoAt(place, file),
            onChange: (state) => ctx.setState({ recognition: state }),
            onFound: () => ctx.emit("peopleChanged", {}),
            onLeftover: (error) => {
                if (error === null) problemsApi.clear(PANEL_ID, "recognition");
                else problemsApi.report(PANEL_ID, { key: "recognition", title: t("problems.recognitionLeftover"), message: error.message });
            },
        });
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
            onFiles: (id, changes) => {
                // a place that left meanwhile has nothing more to tell
                const place = opened.list().find((one) => one.id === id);
                if (!place) return;
                for (const change of changes) {
                    const { event, payload } = fileEvent(place, change);
                    tellBlocks(event, payload);
                }
            },
        });
        await opened.open();
        places = opened;
        await recognition.open();
        protection = new Protection({
            saved: path.join(data, PROTECTED_FILE),
            where: (id) => opened.whereIs(id),
            nameOf: (id) => opened.list().find((one) => one.id === id)?.name ?? t("common.folder"),
            onChange: (list) => ctx.setState({ protected: list }),
            onProblem: (id, title, error) => {
                if (error === null) problemsApi.clear(PANEL_ID, `backup:${id}`);
                else problemsApi.report(PANEL_ID, { key: `backup:${id}`, title, message: errorMessage(error) });
            },
            backups: {
                create: (target, label, signal) => backupApi.create(PANEL_ID, { target, ...(label === null ? {} : { label }), signal }),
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
                    source: async (computer) => (computer === null || (await isThisComputer(computer)) ? { drive: opened.own, place: OWN_PLACE } : { remote: remoteDrive(computer, OWN_PLACE) }),
                    transfers: transfers!,
                    everywhere: () => backupApi.everywhere(PANEL_ID),
                    namesIn: async ({ target, backupId, locationId }, folder) => (await backupApi.contents(PANEL_ID, backupId, folder, { target, locationId })).entries.map(({ name }) => name),
                    places: () => opened.list(),
                    link: (folder) => opened.link(folder),
                    unlink,
                    eject: (id) => opened.eject(id),
                    recents: async () => (await recents!.list(async (place) => (place === OWN_PLACE ? opened.own : null))).map(({ entry }) => entry.path),
                },
                (folders) => changed(OWN_PLACE, folders),
            ),
        );
        blocksReady = true;
        // the places are watched only while a switched-on flow starts from a file event
        const listened = new Set<string>();
        for (const event of Object.values(FILE_EVENTS)) {
            blocksApi.panel(PANEL_ID).onListening(
                event,
                (listening) => {
                    if (listening) listened.add(event);
                    else listened.delete(event);
                    problemsApi.clear(PANEL_ID, "listening");
                    opened.watchFiles(listened.size > 0);
                },
                (err) => problemsApi.report(PANEL_ID, { key: "listening", title: t("problems.listening"),
 message: errorMessage(err) }),
            );
        }
        console.log(`[${PANEL_ID}] service ready.`);
    },
});
