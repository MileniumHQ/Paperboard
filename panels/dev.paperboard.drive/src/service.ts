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
import { DRIVE_FOLDER, driveContract, OWN_PLACE, PANEL_ID, parentOf, type BackupRef } from "./lib/contract";
import { Places } from "./lib/places";
import { Transfers, type RemoteDrive } from "./lib/transfers";

type Ctx = ContractContext<typeof driveContract>;

/** Which folders are linked into Drive. */
const PLACES_FILE = "places.json";
/** Backups packed for a page to save: each is there this long. */
const PACKED_FOLDER = "packed";
const PACKED_MS = 60 * 60_000;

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
            onArrived: ({ id, place }, paths, linksLeft) => ctx.emit("arrived", { id, place, paths, linksLeft }),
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
        await blocksApi.panel(PANEL_ID).register(driveBlocks(opened.own, (folders) => changed(OWN_PLACE, folders)));
        console.log(`[${PANEL_ID}] service ready.`);
    },
});
