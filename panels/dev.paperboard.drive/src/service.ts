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
import { backupApi, blocksApi, computersApi, definePanelService, errorMessage, fileApi, newClientId, onComputer, problemsApi, type CallHandlers, type ContractContext } from "@mileniumhq/paperapi";
import { driveBlocks } from "./blocks";
import { DRIVE_FOLDER, driveContract, ancestorsOf, OWN_PLACE, PANEL_ID, parentOf, type BackupRef } from "./lib/contract";
import { Places } from "./lib/places";
import { CannotTrash, type Trash } from "./lib/trash";
import { Transfers, type RemoteDrive } from "./lib/transfers";

type Ctx = ContractContext<typeof driveContract>;

/** Which folders are linked into Drive. */
const PLACES_FILE = "places.json";
/** Backups packed for a page to save: each is there this long. */
const PACKED_FOLDER = "packed";
const PACKED_MS = 60 * 60_000;
/** How often the trash is looked through for what is old. */
const SWEEP_MS = 60 * 60_000;

let places: Places | null = null;
let context: Ctx | null = null;
let transfers: Transfers | null = null;
let data = "";

function ready(): Places {
    if (!places) throw new Error("Drive is still starting.");
    return places;
}

const drive = (place: string) => ready().drive(place);

function changed(place: string, folders: string[]) {
    context?.emit("changed", { place, folders: [...new Set(folders)] });
    places?.changed(place);
}

/** The trash of every place that's here. */
async function trashes(): Promise<{ place: string; trash: Trash }[]> {
    const here = ready().list().filter(({ available }) => available);
    const opened = await Promise.all(
        here.map(async ({ id }) => {
            // quiet: a place that has just left has no trash to show
            const found = await drive(id).catch(() => null);
            return found && { place: id, trash: found.trash };
        }),
    );
    return opened.filter((found) => found !== null);
}

function trashChanged() {
    context?.emit("trashChanged", undefined);
    // the folders in it are added up afterwards, so no list waits for that
    void (async () => {
        for (const { trash } of await trashes()) if (await trash.measure()) context?.emit("trashChanged", undefined);
    })().catch((err) => console.error("[drive] the trash couldn't be added up:", err)); // quiet: it shows without its sizes
}

/** What has been in the trash for its 30 days goes. */
async function sweepTrash() {
    try {
        for (const { trash } of await trashes()) if (await trash.sweep()) trashChanged();
        problemsApi.clear(PANEL_ID, "trash");
    } catch (err) {
        problemsApi.report(PANEL_ID, { key: "trash", title: "Drive can't clear what is old from the trash", message: errorMessage(err) });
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

/** Makes a backup one archive in a folder of this computer; what it is called there. */
async function copyBackup(backup: BackupRef, into: string, onBytes?: (done: number, total: number) => void): Promise<string[]> {
    const { panelId, target, backupId, locationId, name } = backup;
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

const calls: CallHandlers<typeof driveContract> = {
    link: ({ folder }) => ready().link(folder),
    unlink: ({ id }) => ready().unlink(id),
    eject: ({ id }) => ready().eject(id),
    browse: ({ folder }) => ready().browse(folder),
    list: async ({ place, folder }) => (await drive(place)).list(folder),
    stat: async ({ place, path }) => (await drive(place)).stat(path),
    createFolder: async ({ place, folder, name }) => {
        const entry = await (await drive(place)).createFolder(folder, name);
        changed(place, [folder]);
        return entry;
    },
    rename: async ({ place, path, name }) => {
        const entry = await (await drive(place)).rename(path, name);
        changed(place, [parentOf(path)]);
        return entry;
    },
    bring: async ({ place, folder, from, effect, exists }) => {
        const other = (await isThisComputer(from.computer)) ? { drive: await drive(from.place), place: from.place } : { remote: remoteDrive(from.computer, from.place) };
        return transfers!.bring({ place, folder, effect, exists, paths: from.paths, from: other });
    },
    bringBackups: ({ place, folder, backups }) => transfers!.bringBackups(place, folder, backups),
    packBackup: async ({ backup }) => {
        const folder = path.join(data, PACKED_FOLDER, newClientId("backup"));
        await fs.promises.mkdir(folder, { recursive: true });
        try {
            const [name] = await copyBackup(backup, folder);
            const gone = setTimeout(() => {
                // quiet: what can't be removed now goes when Drive next starts
                fs.promises.rm(folder, { recursive: true, force: true }).catch((err) => console.error("[drive] a packed backup couldn't be removed:", err));
            }, PACKED_MS);
            gone.unref?.();
            return { path: path.relative(data, path.join(folder, name!)).split(path.sep).join("/") };
        } catch (err) {
            await fs.promises.rm(folder, { recursive: true, force: true });
            throw err;
        }
    },
    stopTransfer: ({ id }) => transfers!.stop(id),
    parts: async ({ place, folder }) => (await drive(place)).parts(folder),
    part: async ({ place, path: item }) => (await drive(place)).part(item),
    trash: async ({ place, paths }) => {
        try {
            const ids = await (await drive(place)).toTrash(paths);
            changed(place, paths.map(parentOf));
            trashChanged();
            return { ids, cannot: null };
        } catch (err) {
            // quiet: the page asks whether to delete them for good instead
            if (err instanceof CannotTrash) return { ids: [], cannot: err.message };
            throw err;
        }
    },
    trashed: async () => {
        const lists = await Promise.all((await trashes()).map(async ({ place, trash }) => (await trash.list()).map((item) => ({ place, ...item }))));
        return lists.flat().sort((a, b) => b.deleted - a.deleted);
    },
    putBack: async ({ place, ids }) => {
        const paths = await (await drive(place)).putBack(ids);
        changed(place, paths.flatMap((item) => ["", ...ancestorsOf(parentOf(item))]));
        trashChanged();
        return { paths };
    },
    trashRemove: async ({ place, ids }) => {
        try {
            await (await drive(place)).trash.remove(ids);
        } finally {
            trashChanged();
            places?.changed(place);
        }
    },
    delete: async ({ place, paths }) => {
        await (await drive(place)).delete(paths);
        changed(place, paths.map(parentOf));
    },
    uploadBegin: async ({ place, folder, name, size }) => (await drive(place)).uploadBegin(folder, name, size),
    uploadPut: async ({ place, id, offset, data }) => (await drive(place)).uploadPut(id, offset, Buffer.from(data, "base64")),
    uploadFinish: async ({ place, id }) => {
        const entry = await (await drive(place)).uploadFinish(id);
        changed(place, [parentOf(entry.path)]);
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
    async onInit(ctx) {
        context = ctx;
        // a problem the last run left (Drive reports only its looks) is said again only if it's still one
        problemsApi.clear(PANEL_ID);
        data = await fileApi.getPath("", PANEL_ID);
        // what a stop left packed
        await fs.promises.rm(path.join(data, PACKED_FOLDER), { recursive: true, force: true });
        transfers = new Transfers({
            drive,
            onChange: (list) => ctx.setState({ transfers: list }),
            onArrived: ({ id, place }, paths) => ctx.emit("arrived", { id, place, paths }),
            changed,
            copyBackup,
        });
        const opened = new Places({
            root: path.join(data, DRIVE_FOLDER),
            saved: path.join(data, PLACES_FILE),
            onChange: (list) => ctx.setState({ places: list }),
            onUnplugged: (disk) => ctx.emit("unplugged", disk),
            onProblem: (key, title, error) => {
                if (error === null) problemsApi.clear(PANEL_ID, key);
                else problemsApi.report(PANEL_ID, { key, title, message: errorMessage(error) });
            },
        });
        await opened.open();
        places = opened;
        trashChanged();
        await sweepTrash();
        setInterval(() => void sweepTrash(), SWEEP_MS).unref?.();
        await blocksApi.panel(PANEL_ID).register(driveBlocks(opened.own, (folders, trash) => {
            changed(OWN_PLACE, folders);
            if (trash) trashChanged();
        }));
        console.log(`[${PANEL_ID}] service ready.`);
    },
});
