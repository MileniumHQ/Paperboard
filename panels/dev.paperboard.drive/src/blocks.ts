// Drive's blocks for the Blocks panel: a flow lists, reads, writes, stars,
// copies, restores and rearranges what is in the drive, through the same Drive
// the page uses, links folders and ejects disks, and hears disks being plugged
// into and out of this computer, and files being added, changed and removed
// in any place Drive shows.
import fs from "node:fs";
import path from "node:path";
import { blockFile, blockFileStream, mediaTypeOf, type BackupsAtLocation, type BlockFile, type BlockSet } from "@mileniumhq/paperapi";
import { ancestorsOf, baseOf, OWN_PLACE, parentOf, type DriveEntry, type Place, type Version } from "./lib/contract";
import type { Drive } from "./lib/drive";
import type { Protection } from "./lib/protection";
import type { Bring, Transfers } from "./lib/transfers";
import { FOUND_MAX, search } from "./lib/search";
import type { FileChange, FileChangeKind } from "./lib/watch";
import { t } from "./lang";

const CATEGORY = "Drive";

/** The event each kind of file change fires. */
export const FILE_EVENTS = { added: "file-added", changed: "file-changed", removed: "file-removed" } as const satisfies Record<FileChangeKind, string>;

/** What a file's change in a place fires: the event, and its values. */
export function fileEvent(place: Place, { kind, path: rel }: FileChange): { event: (typeof FILE_EVENTS)[FileChangeKind]; payload: Record<string, string> } {
    const payload: Record<string, string> = { file: path.join(place.location, ...rel.split("/")), name: baseOf(rel), place: place.location };
    // one still in Drive's own files is a Drive Item the other blocks take
    if (place.kind === "own" && kind !== "removed") payload.item = rel;
    return { event: FILE_EVENTS[kind], payload };
}

/** What each value of a file event is called. */
function fileNames(kind: FileChangeKind): { path: string; name: string; place: string; item: string } {
    switch (kind) {
        case "added":
            return { path: t("blocks.fileAdded.path"), name: t("blocks.fileAdded.fileName"), place: t("blocks.fileAdded.place"), item: t("blocks.fileAdded.item") };
        case "changed":
            return { path: t("blocks.fileChanged.path"), name: t("blocks.fileChanged.fileName"), place: t("blocks.fileChanged.place"), item: t("blocks.fileChanged.item") };
        case "removed":
            return { path: t("blocks.fileRemoved.path"), name: t("blocks.fileRemoved.fileName"), place: t("blocks.fileRemoved.place"), item: t("blocks.fileRemoved.item") };
    }
}

/** What a file event fires with; a removed file is no longer a Drive Item. */
const fileValues = (kind: FileChangeKind) => {
    const names = fileNames(kind);
    return {
        file: { type: "text", name: names.path, description: kind === "removed" ? t("blocks.fileEvent.wasAt") : t("blocks.fileEvent.isAt") },
        name: { type: "text", name: names.name },
        place: { type: "place", name: names.place },
        ...(kind === "removed" ? {} : { item: { type: "item", name: names.item, optional: true, description: t("blocks.fileEvent.itemDescription") } }),
    };
};

/** What the service does for the blocks beyond the drive itself. */
export interface DriveBlockHooks {
    protect: (place: string, folder: string, everyHours: number, keep: number) => Promise<unknown>;
    /** something was renamed or moved: its backups and its star go along */
    moved: (from: { place: string; path: string }, to: { place: string; path: string }) => Promise<void>;
    /** puts files and folders in the trash, with their stars; their ids there */
    toTrash: (paths: string[]) => Promise<string[]>;
    /** puts items of the trash back, with their stars; where each is now */
    putBack: (ids: string[]) => Promise<string[]>;
    /** deletes items of the trash for good, and their stars */
    removeFromTrash: (ids: string[]) => Promise<void>;
    /** gives files and folders of the drive a star, or takes it away */
    star: (paths: string[], starred: boolean) => Promise<void>;
    /** the drive's files and folders with a star, the last one starred first */
    starred: () => Promise<string[]>;
    /** the paired computers, this one first */
    computers: () => Promise<{ id: string; name: string }[]>;
    /** where a copy from a computer's drive comes from: this one's when null */
    source: (computer: string | null) => Promise<Bring["from"]>;
    /** copies, restores and zips into the drive */
    transfers: Pick<Transfers, "bring" | "bringVersion" | "zip">;
    /** the backups at every location, or why a location can't be read */
    everywhere: () => Promise<BackupsAtLocation[]>;
    /** the names in a folder of a backup */
    namesIn: (version: Version, folder: string) => Promise<string[]>;
    /** the places Drive shows, the linked folders and disks among them */
    places: () => Place[];
    /** shows a folder of this computer in Drive */
    link: (folder: string) => Promise<unknown>;
    /** stops showing a linked folder, by its place's id; its files stay */
    unlink: (id: string) => Promise<void>;
    /** lets a disk go, by its place's id, so it can be pulled out */
    eject: (id: string) => Promise<void>;
    /** the drive's files opened or brought in lately, the last first */
    recents: () => Promise<string[]>;
}

/** What the blocks change goes through `changed`, so open windows list those folders again. */
export function driveBlocks(drive: Drive, protection: Protection, hooks: DriveBlockHooks, changed: (folders: string[]) => void): BlockSet {
    /** The backups of a backed-up folder and when each was made; a location that can't be read fails it, so an older backup never stands in. */
    const versionsOf = async (target: string) => {
        const everywhere = await hooks.everywhere();
        const unread = everywhere.filter(({ error }) => error !== null);
        if (unread.length > 0) throw new Error(unread.map(({ location, error }) => t("errors.locationUnreadable", { location: location.label, error: String(error) })).join(" "));
        return everywhere.flatMap(({ location, backups }) =>
            backups.filter((record) => record.target === target).map((record) => ({ version: { target, backupId: record.id, locationId: location.id }, at: Date.parse(record.createdAt) })),
        );
    };
    const protectedAt = (folder: string) => {
        const one = protection.all().find(({ place, path }) => place === OWN_PLACE && path === folder);
        if (!one) throw new Error(t("errors.notBackedUp", { name: folder === "" ? "Drive" : folder }));
        return one;
    };
    // a written file, and any folder the write made, shows in the folder above it
    const written = (entry: DriveEntry) => {
        const folders = new Set<string>();
        for (let p = parentOf(entry.path); ; p = parentOf(p)) {
            folders.add(p);
            if (p === "") break;
        }
        changed([...folders]);
        return entry.path;
    };
    const done = (entry: DriveEntry, ...also: string[]) => {
        changed([parentOf(entry.path), ...also]);
        return entry.path;
    };
    return {
        categories: [{ name: CATEGORY, icon: "hard_drive" }],
        types: [
            {
                id: "item",
                name: t("blocks.item.name"),
                icon: "draft",
                description: t("blocks.item.description"),
                base: "text",
                fields: {
                    name: { type: "text", name: t("blocks.inputs.name"), resolve: async (path: string) => (await drive.stat(path)).name },
                    folder: {
                        type: "boolean",
                        name: t("blocks.item.isFolder"),
                        resolve: async (path: string) => (await drive.stat(path)).kind === "folder",
                    },
                    size: {
                        type: "number",
                        name: t("blocks.item.size"),
                        description: t("blocks.item.sizeDescription"),
                        resolve: async (path: string) => (await drive.stat(path)).size,
                    },
                    modified: { type: "timestamp", name: t("blocks.item.modified"), resolve: async (path: string) => (await drive.stat(path)).modified },
                    parent: { type: "text", name: t("blocks.item.parent"), description: t("blocks.item.parentDescription"), resolve: (path: string) => parentOf(path) },
                },
            },
            {
                id: "place",
                name: t("blocks.place.name"),
                icon: "folder_special",
                description: t("blocks.place.description"),
                base: "text",
                choices: () => hooks.places().map(({ name, location }) => ({ label: name, value: location })),
                fields: {
                    name: {
                        type: "text",
                        name: t("blocks.inputs.name"),
                        resolve: (folder: string) => {
                            const one = hooks.places().find(({ location }) => location === folder);
                            if (!one) throw new Error(t("errors.notPlace", { name: folder }));
                            return one.name;
                        },
                    },
                },
            },
            {
                id: "computer",
                name: t("blocks.computer.name"),
                icon: "computer",
                description: t("blocks.computer.description"),
                base: "text",
                choices: async () => (await hooks.computers()).map(({ id, name }) => ({ label: name, value: id })),
                fields: {
                    name: {
                        type: "text",
                        name: t("blocks.inputs.name"),
                        resolve: async (id: string) => {
                            const one = (await hooks.computers()).find((computer) => computer.id === id);
                            if (!one) throw new Error(t("errors.notPaired"));
                            return one.name;
                        },
                    },
                },
            },
        ],
        values: [
            {
                id: "files-in-folder",
                name: t("blocks.filesInFolder.name"),
                category: CATEGORY,
                icon: "folder_open",
                description: t("blocks.filesInFolder.description"),
                text: t("blocks.filesInFolder.text"),
                inputs: { folder: { type: "text", name: t("blocks.inputs.folder"), optional: true } },
                type: "list<item>",
                read: async ({ folder }: { folder?: string }) => {
                    const entries = await drive.list(folder ?? "");
                    return entries
                        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "folder" ? -1 : 1))
                        .map((e) => e.path);
                },
            },
            {
                id: "find-files",
                name: t("blocks.findFiles.name"),
                category: CATEGORY,
                icon: "search",
                description: t("blocks.findFiles.description"),
                text: t("blocks.findFiles.text"),
                inputs: {
                    words: { type: "text", name: t("blocks.inputs.words") },
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                },
                type: "list<item>",
                read: async ({ words, folder }: { words: string; folder?: string }) => {
                    const found: string[] = [];
                    const more = await search(words, [{ place: OWN_PLACE, drive, folder: folder ?? "" }], (_place, entries) => found.push(...entries.map(({ path }) => path)), new AbortController().signal);
                    // part of the answer would pass for all of it
                    if (more) throw new Error(t("errors.foundTooMany", { max: FOUND_MAX }));
                    return found;
                },
            },
            {
                id: "backed-up-folders",
                name: t("blocks.backedUpFolders.name"),
                category: CATEGORY,
                icon: "shield",
                description: t("blocks.backedUpFolders.description"),
                text: t("blocks.backedUpFolders.text"),
                type: "list<text>",
                read: async () => protection.all().filter(({ place }) => place === OWN_PLACE).map(({ path }) => path),
            },
            {
                id: "starred-items",
                name: t("blocks.starredItems.name"),
                category: CATEGORY,
                icon: "star",
                description: t("blocks.starredItems.description"),
                text: t("blocks.starredItems.text"),
                type: "list<item>",
                read: () => hooks.starred(),
            },
            {
                id: "recent-files",
                name: t("blocks.recentFiles.name"),
                category: CATEGORY,
                icon: "schedule",
                description: t("blocks.recentFiles.description"),
                text: t("blocks.recentFiles.text"),
                type: "list<item>",
                read: () => hooks.recents(),
            },
            {
                id: "trash",
                name: t("blocks.trash.name"),
                category: CATEGORY,
                icon: "delete",
                description: t("blocks.trash.description"),
                text: t("blocks.trash.text"),
                type: "list<text>",
                read: async () => (await drive.trash.list()).map(({ path }) => path),
            },
            {
                id: "zip",
                name: t("blocks.zip.name"),
                category: CATEGORY,
                icon: "folder_zip",
                description: t("blocks.zip.description"),
                text: t("blocks.zip.text"),
                inputs: { item: { type: "item", name: t("blocks.inputs.item") } },
                type: "file",
                read: async ({ item }: { item: string }) => {
                    const [file] = await (await hooks.transfers.zip(OWN_PLACE, [item], true)).landed;
                    try {
                        return await blockFile(path.basename(file!), "application/zip", { path: file! });
                    } finally {
                        await fs.promises.rm(path.dirname(file!), { recursive: true, force: true });
                    }
                },
            },
            {
                id: "file",
                name: t("blocks.file.name"),
                category: CATEGORY,
                icon: "draft",
                description: t("blocks.file.description"),
                text: t("blocks.file.text"),
                inputs: { file: { type: "item", name: t("blocks.inputs.file") } },
                type: "file",
                read: async ({ file }: { file: string }) => blockFile(baseOf(file), mediaTypeOf(file), { path: await drive.fileAt(file) }),
            },
            {
                id: "text-of-file",
                name: t("blocks.textOfFile.name"),
                category: CATEGORY,
                icon: "article",
                description: t("blocks.textOfFile.description"),
                text: t("blocks.textOfFile.text"),
                inputs: { file: { type: "item", name: t("blocks.inputs.file") } },
                type: "text",
                read: ({ file }: { file: string }) => drive.readText(file),
            },
        ],
        events: [
            {
                id: "disk-plugged-in",
                name: t("blocks.diskPluggedIn.name"),
                category: CATEGORY,
                icon: "usb",
                description: t("blocks.diskPluggedIn.description"),
                text: t("blocks.diskPluggedIn.text"),
                values: {
                    name: { type: "text", name: t("blocks.diskPluggedIn.diskName") },
                    folder: { type: "text", name: t("blocks.diskPluggedIn.folder"), description: t("blocks.diskPluggedIn.folderDescription") },
                },
            },
            {
                id: "disk-unplugged",
                name: t("blocks.diskUnplugged.name"),
                category: CATEGORY,
                icon: "usb_off",
                description: t("blocks.diskUnplugged.description"),
                text: t("blocks.diskUnplugged.text"),
                values: {
                    name: { type: "text", name: t("blocks.diskUnplugged.diskName") },
                    folder: { type: "text", name: t("blocks.diskUnplugged.folder"), description: t("blocks.diskUnplugged.folderDescription") },
                },
            },
            {
                id: FILE_EVENTS.added,
                name: t("blocks.fileAdded.name"),
                category: CATEGORY,
                icon: "note_add",
                description: t("blocks.fileAdded.description"),
                text: t("blocks.fileAdded.text"),
                inputs: { place: { type: "place", name: t("blocks.inputs.place"), optional: true } },
                filters: { place: "place" },
                values: fileValues("added"),
            },
            {
                id: FILE_EVENTS.changed,
                name: t("blocks.fileChanged.name"),
                category: CATEGORY,
                icon: "edit_document",
                description: t("blocks.fileChanged.description"),
                text: t("blocks.fileChanged.text"),
                inputs: { place: { type: "place", name: t("blocks.inputs.place"), optional: true } },
                filters: { place: "place" },
                values: fileValues("changed"),
            },
            {
                id: FILE_EVENTS.removed,
                name: t("blocks.fileRemoved.name"),
                category: CATEGORY,
                icon: "scan_delete",
                description: t("blocks.fileRemoved.description"),
                text: t("blocks.fileRemoved.text"),
                inputs: { place: { type: "place", name: t("blocks.inputs.place"), optional: true } },
                filters: { place: "place" },
                values: fileValues("removed"),
            },
        ],
        commands: [
            {
                id: "create-folder",
                name: t("blocks.createFolder.name"),
                category: CATEGORY,
                icon: "create_new_folder",
                description: t("blocks.createFolder.description"),
                text: t("blocks.createFolder.text"),
                inputs: {
                    name: { type: "text", name: t("blocks.inputs.name") },
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                },
                output: "item",
                run: async ({ name, folder }: { name: string; folder?: string }) => done(await drive.createFolder(folder ?? "", name)),
            },
            {
                id: "copy",
                name: t("blocks.copy.name"),
                category: CATEGORY,
                icon: "content_copy",
                description: t("blocks.copy.description"),
                text: t("blocks.copy.text"),
                inputs: {
                    item: { type: "item", name: t("blocks.inputs.item") },
                    computer: { type: "computer", name: t("blocks.inputs.computer"), optional: true, description: t("blocks.copy.computerDescription") },
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                },
                output: "item",
                outputName: t("blocks.copy.outputName"),
                run: async ({ item, computer, folder }: { item: string; computer?: string; folder?: string }) => {
                    const from = await hooks.source(computer ?? null);
                    const started = await hooks.transfers.bring({ place: OWN_PLACE, folder: folder ?? "", effect: "copy", exists: "both", paths: [item], from }, true);
                    return (await started.landed)[0]!;
                },
            },
            {
                id: "restore",
                name: t("blocks.restore.name"),
                category: CATEGORY,
                icon: "history",
                description: t("blocks.restore.description"),
                text: t("blocks.restore.text"),
                inputs: {
                    item: { type: "item", name: t("blocks.inputs.item") },
                    time: { type: "timestamp", name: t("blocks.inputs.time"), optional: true },
                },
                output: "item",
                run: async ({ item, time: asked }: { item: string; time?: number }) => {
                    const time = asked || undefined;
                    // the backed-up folder nearest it
                    const folder = protection
                        .all()
                        .filter(({ place, path }) => place === OWN_PLACE && (path === "" || item === path || item.startsWith(`${path}/`)))
                        .sort((a, b) => b.path.length - a.path.length)[0];
                    if (!folder) throw new Error(t("errors.notInBackedUp", { name: item }));
                    const named = folder.path === "" ? "Drive" : baseOf(folder.path);
                    const newest = (await versionsOf(folder.id)).filter(({ at }) => time === undefined || at <= time).sort((a, b) => b.at - a.at)[0];
                    if (!newest) throw new Error(time === undefined ? t("errors.noBackupsYet", { name: named }) : t("errors.noBackupThen", { name: named }));
                    const inBackup = folder.path === "" ? item : item.slice(folder.path.length + 1);
                    const restore = async (into: string, paths: string[]) => (await hooks.transfers.bringVersion(OWN_PLACE, into, newest.version, paths, "replace", true)).landed;
                    if (inBackup !== "") return (await restore(parentOf(item), [inBackup]))[0]!;
                    // the backed-up folder itself: everything in it comes back
                    await restore(item, await hooks.namesIn(newest.version, ""));
                    return item;
                },
            },
            {
                id: "rename",
                name: t("blocks.rename.name"),
                category: CATEGORY,
                icon: "edit",
                description: t("blocks.rename.description"),
                text: t("blocks.rename.text"),
                inputs: {
                    item: { type: "item", name: t("blocks.inputs.item") },
                    name: { type: "text", name: t("blocks.inputs.newName") },
                },
                output: "item",
                run: async ({ item, name }: { item: string; name: string }) => {
                    const entry = await drive.rename(item, name);
                    await hooks.moved({ place: OWN_PLACE, path: item }, { place: OWN_PLACE, path: entry.path });
                    return done(entry);
                },
            },
            {
                id: "move",
                name: t("blocks.move.name"),
                category: CATEGORY,
                icon: "drive_file_move",
                description: t("blocks.move.description"),
                text: t("blocks.move.text"),
                inputs: {
                    item: { type: "item", name: t("blocks.inputs.item") },
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                },
                output: "item",
                run: async ({ item, folder }: { item: string; folder?: string }) => {
                    const [moved] = await drive.move([item], folder ?? "");
                    await hooks.moved({ place: OWN_PLACE, path: item }, { place: OWN_PLACE, path: moved.path });
                    return done(moved, parentOf(item));
                },
            },
            {
                id: "delete",
                name: t("blocks.delete.name"),
                category: CATEGORY,
                icon: "delete",
                description: t("blocks.delete.description"),
                text: t("blocks.delete.text"),
                inputs: { item: { type: "item", name: t("blocks.inputs.item") } },
                run: async ({ item }: { item: string }) => {
                    await hooks.toTrash([item]);
                    changed([parentOf(item)]);
                },
            },
            {
                id: "star",
                name: t("blocks.star.name"),
                category: CATEGORY,
                icon: "star",
                description: t("blocks.star.description"),
                text: t("blocks.star.text"),
                inputs: { item: { type: "item", name: t("blocks.inputs.item") } },
                run: async ({ item }: { item: string }) => {
                    await drive.stat(item);
                    await hooks.star([item], true);
                },
            },
            {
                id: "unstar",
                name: t("blocks.unstar.name"),
                category: CATEGORY,
                icon: "star",
                description: t("blocks.unstar.description"),
                text: t("blocks.unstar.text"),
                inputs: { item: { type: "item", name: t("blocks.inputs.item") } },
                run: ({ item }: { item: string }) => hooks.star([item], false),
            },
            {
                id: "put-back",
                name: t("blocks.putBack.name"),
                category: CATEGORY,
                icon: "restore_from_trash",
                description: t("blocks.putBack.description"),
                text: t("blocks.putBack.text"),
                inputs: { item: { type: "text", name: t("blocks.inputs.item") } },
                output: "item",
                run: async ({ item }: { item: string }) => {
                    const trashed = (await drive.trash.list()).find(({ path }) => path === item);
                    if (!trashed) throw new Error(t("errors.itemNotInTrash", { name: item }));
                    const [back] = await hooks.putBack([trashed.id]);
                    changed(ancestorsOf(back).map(parentOf));
                    return back;
                },
            },
            {
                id: "delete-immediately",
                name: t("blocks.deleteImmediately.name"),
                category: CATEGORY,
                icon: "delete_forever",
                description: t("blocks.deleteImmediately.description"),
                text: t("blocks.deleteImmediately.text"),
                dangerous: true,
                inputs: { item: { type: "text", name: t("blocks.inputs.item") } },
                run: async ({ item }: { item: string }) => {
                    const trashed = (await drive.trash.list()).find(({ path }) => path === item);
                    if (!trashed) throw new Error(t("errors.itemNotInTrash", { name: item }));
                    await hooks.removeFromTrash([trashed.id]);
                    changed([]);
                },
            },
            {
                id: "empty-trash",
                name: t("blocks.emptyTrash.name"),
                category: CATEGORY,
                icon: "delete_forever",
                description: t("blocks.emptyTrash.description"),
                text: t("blocks.emptyTrash.text"),
                dangerous: true,
                run: async () => {
                    await hooks.removeFromTrash((await drive.trash.list()).map(({ id }) => id));
                    changed([]);
                },
            },
            {
                id: "protect-folder",
                name: t("blocks.protectFolder.name"),
                category: CATEGORY,
                icon: "shield",
                description: t("blocks.protectFolder.description"),
                text: t("blocks.protectFolder.text"),
                inputs: {
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                    hours: { type: "number", name: t("blocks.inputs.hours"), default: 24 },
                    keep: { type: "number", name: t("blocks.inputs.keep"), default: 14 },
                },
                run: async ({ folder, hours, keep }: { folder?: string; hours: number; keep: number }) => {
                    await hooks.protect(OWN_PLACE, folder ?? "", hours, keep);
                },
            },
            {
                id: "unprotect-folder",
                name: t("blocks.unprotectFolder.name"),
                category: CATEGORY,
                icon: "remove_moderator",
                description: t("blocks.unprotectFolder.description"),
                text: t("blocks.unprotectFolder.text"),
                inputs: { folder: { type: "text", name: t("blocks.inputs.folder"), optional: true } },
                run: async ({ folder }: { folder?: string }) => protection.unprotect(protectedAt(folder ?? "").id),
            },
            {
                id: "change-backup-schedule",
                name: t("blocks.changeBackupSchedule.name"),
                category: CATEGORY,
                icon: "schedule",
                description: t("blocks.changeBackupSchedule.description"),
                text: t("blocks.changeBackupSchedule.text"),
                inputs: {
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                    hours: { type: "number", name: t("blocks.inputs.hours"), default: 24 },
                    keep: { type: "number", name: t("blocks.inputs.keep"), default: 14 },
                },
                run: ({ folder, hours, keep }: { folder?: string; hours: number; keep: number }) => protection.change(protectedAt(folder ?? "").id, { everyHours: hours, keep }),
            },
            {
                id: "back-up-now",
                name: t("blocks.backUpNow.name"),
                category: CATEGORY,
                icon: "backup",
                description: t("blocks.backUpNow.description"),
                text: t("blocks.backUpNow.text"),
                inputs: { folder: { type: "text", name: t("blocks.inputs.folder"), optional: true } },
                run: async ({ folder }: { folder?: string }, run) => protection.backUp(protectedAt(folder ?? "").id, run.signal),
            },
            {
                id: "link-folder",
                name: t("blocks.linkFolder.name"),
                category: CATEGORY,
                icon: "add_link",
                description: t("blocks.linkFolder.description"),
                text: t("blocks.linkFolder.text"),
                inputs: { folder: { type: "text", name: t("blocks.inputs.folder") } },
                run: async ({ folder }: { folder: string }) => void (await hooks.link(folder)),
            },
            {
                id: "unlink-folder",
                name: t("blocks.unlinkFolder.name"),
                category: CATEGORY,
                icon: "link_off",
                description: t("blocks.unlinkFolder.description"),
                text: t("blocks.unlinkFolder.text"),
                inputs: { folder: { type: "text", name: t("blocks.inputs.folder") } },
                run: async ({ folder }: { folder: string }) => {
                    // quiet: a linked folder that isn't there now is known by its path alone
                    const real = await fs.promises.realpath(folder).catch(() => folder);
                    const linked = hooks.places().find((place) => place.kind === "folder" && (place.location === folder || place.location === real));
                    if (!linked) throw new Error(t("errors.folderNotLinked", { name: folder }));
                    await hooks.unlink(linked.id);
                },
            },
            {
                id: "eject-disk",
                name: t("blocks.ejectDisk.name"),
                category: CATEGORY,
                icon: "eject",
                description: t("blocks.ejectDisk.description"),
                text: t("blocks.ejectDisk.text"),
                inputs: { folder: { type: "text", name: t("blocks.inputs.folder") } },
                run: async ({ folder }: { folder: string }) => {
                    const disk = hooks.places().find((place) => place.kind === "disk" && place.location === folder);
                    if (!disk) throw new Error(t("errors.noDiskAt", { folder }));
                    await hooks.eject(disk.id);
                },
            },
            {
                id: "write-text-file",
                name: t("blocks.writeTextFile.name"),
                category: CATEGORY,
                icon: "edit_document",
                description: t("blocks.writeTextFile.description"),
                text: t("blocks.writeTextFile.text"),
                inputs: {
                    text: { type: "text", name: t("blocks.inputs.text") },
                    file: { type: "text", name: t("blocks.inputs.file") },
                },
                output: "item",
                run: async ({ text, file }: { text: string; file: string }) => written(await drive.writeFile(file, text)),
            },
            {
                id: "save-file",
                name: t("blocks.saveFile.name"),
                category: CATEGORY,
                icon: "save",
                description: t("blocks.saveFile.description"),
                text: t("blocks.saveFile.text"),
                inputs: {
                    file: { type: "file", name: t("blocks.inputs.file") },
                    path: { type: "text", name: t("blocks.inputs.path"), optional: true, description: t("blocks.saveFile.pathDescription") },
                },
                output: "item",
                run: async ({ file, path }: { file: BlockFile; path?: string }) => written(await drive.writeStream(path ?? file.name, () => blockFileStream(file), file.size)),
            },
        ],
    };
}
