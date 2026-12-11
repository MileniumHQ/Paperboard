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

const FILE_LABEL: Record<FileChangeKind, string> = { added: "Added", changed: "Changed", removed: "Removed" };

/** What a file event fires with; a removed file is no longer a Drive Item. */
const fileValues = (kind: FileChangeKind) => ({
    file: { type: "text", name: `${FILE_LABEL[kind]} File's Path`, description: kind === "removed" ? "Where it was on this computer" : "Where it is on this computer" },
    name: { type: "text", name: `${FILE_LABEL[kind]} File's Name` },
    place: { type: "place", name: `${FILE_LABEL[kind]} File's Place` },
    ...(kind === "removed" ? {} : { item: { type: "item", name: `${FILE_LABEL[kind]} Drive Item`, optional: true, description: "The file, when it's in Drive's own files" } }),
});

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
        if (unread.length > 0) throw new Error(unread.map(({ location, error }) => `${location.label} can't be read right now: ${error}`).join(" "));
        return everywhere.flatMap(({ location, backups }) =>
            backups.filter((record) => record.target === target).map((record) => ({ version: { target, backupId: record.id, locationId: location.id }, at: Date.parse(record.createdAt) })),
        );
    };
    const protectedAt = (folder: string) => {
        const one = protection.all().find(({ place, path }) => place === OWN_PLACE && path === folder);
        if (!one) throw new Error(`“${folder === "" ? "Drive" : folder}” isn't backed up.`);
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
                name: "Drive Item",
                icon: "draft",
                description: "A file or folder in the drive, by its path from the drive's top, such as Photos/beach.jpg",
                base: "text",
                fields: {
                    name: { type: "text", name: "Name", resolve: async (path: string) => (await drive.stat(path)).name },
                    folder: {
                        type: "boolean",
                        name: "Is Folder",
                        resolve: async (path: string) => (await drive.stat(path)).kind === "folder",
                    },
                    size: {
                        type: "number",
                        name: "Size (bytes)",
                        description: "A file's size in bytes; 0 for a folder",
                        resolve: async (path: string) => (await drive.stat(path)).size,
                    },
                    modified: { type: "timestamp", name: "Last Modified", resolve: async (path: string) => (await drive.stat(path)).modified },
                    parent: { type: "text", name: "Parent Folder", description: "The folder it's in; empty at the drive's top", resolve: (path: string) => parentOf(path) },
                },
            },
            {
                id: "place",
                name: "Place",
                icon: "folder_special",
                description: "A place Drive shows, by its folder on this computer: Drive's own files, a disk plugged in, or a linked folder",
                base: "text",
                choices: () => hooks.places().map(({ name, location }) => ({ label: name, value: location })),
                fields: {
                    name: {
                        type: "text",
                        name: "Name",
                        resolve: (folder: string) => {
                            const one = hooks.places().find(({ location }) => location === folder);
                            if (!one) throw new Error(`“${folder}” isn't a place in Drive.`);
                            return one.name;
                        },
                    },
                },
            },
            {
                id: "computer",
                name: "Computer",
                icon: "computer",
                description: "One of the computers paired with this one, or this one",
                base: "text",
                choices: async () => (await hooks.computers()).map(({ id, name }) => ({ label: name, value: id })),
                fields: {
                    name: {
                        type: "text",
                        name: "Name",
                        resolve: async (id: string) => {
                            const one = (await hooks.computers()).find((computer) => computer.id === id);
                            if (!one) throw new Error("That computer isn't paired with this one.");
                            return one.name;
                        },
                    },
                },
            },
        ],
        values: [
            {
                id: "files-in-folder",
                name: "Files in Folder",
                category: CATEGORY,
                icon: "folder_open",
                description: "The files and folders in a folder of the drive, folders first; leave the folder empty for the drive's top",
                text: "Files in folder {folder}",
                inputs: { folder: { type: "text", name: "Folder", optional: true } },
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
                name: "Find Files",
                category: CATEGORY,
                icon: "search",
                description: "The files and folders whose names have these words, in a folder and all it holds; leave the folder empty for the whole drive",
                text: "Files named {words} in folder {folder}",
                inputs: {
                    words: { type: "text", name: "Words" },
                    folder: { type: "text", name: "Folder", optional: true },
                },
                type: "list<item>",
                read: async ({ words, folder }: { words: string; folder?: string }) => {
                    const found: string[] = [];
                    const more = await search(words, [{ place: OWN_PLACE, drive, folder: folder ?? "" }], (_place, entries) => found.push(...entries.map(({ path }) => path)), new AbortController().signal);
                    // part of the answer would pass for all of it
                    if (more) throw new Error(`More than ${FOUND_MAX} files and folders have these words in their names. Search with more of them, or in one folder.`);
                    return found;
                },
            },
            {
                id: "backed-up-folders",
                name: "Backed-up Folders",
                category: CATEGORY,
                icon: "shield",
                description: "The folders of the drive that are backed up on a schedule",
                text: "Backed-up folders",
                type: "list<text>",
                read: async () => protection.all().filter(({ place }) => place === OWN_PLACE).map(({ path }) => path),
            },
            {
                id: "starred-items",
                name: "Starred Items",
                category: CATEGORY,
                icon: "star",
                description: "The files and folders of the drive with a star, the last one starred first",
                text: "Starred items",
                type: "list<item>",
                read: () => hooks.starred(),
            },
            {
                id: "recent-files",
                name: "Recent Files",
                category: CATEGORY,
                icon: "schedule",
                description: "The files of the drive opened or brought in lately, the last first",
                text: "Recent files",
                type: "list<item>",
                read: () => hooks.recents(),
            },
            {
                id: "trash",
                name: "Items in the Trash",
                category: CATEGORY,
                icon: "delete",
                description: "What is in the drive's trash, by where each was, the last deleted first",
                text: "Items in the trash",
                type: "list<text>",
                read: async () => (await drive.trash.list()).map(({ path }) => path),
            },
            {
                id: "zip",
                name: "Zip of Item",
                category: CATEGORY,
                icon: "folder_zip",
                description: "A file or folder of the drive packed into one zip, to hand to another block or save",
                text: "Zip of {item}",
                inputs: { item: { type: "item", name: "Item" } },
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
                name: "File",
                category: CATEGORY,
                icon: "draft",
                description: "A file in the drive, to hand to another block: a picture for a server's icon, or a world to import",
                text: "File {file}",
                inputs: { file: { type: "item", name: "File" } },
                type: "file",
                read: async ({ file }: { file: string }) => blockFile(baseOf(file), mediaTypeOf(file), { path: await drive.fileAt(file) }),
            },
            {
                id: "text-of-file",
                name: "Text of File",
                category: CATEGORY,
                icon: "article",
                description: "What a text file in the drive says",
                text: "Text of file {file}",
                inputs: { file: { type: "item", name: "File" } },
                type: "text",
                read: ({ file }: { file: string }) => drive.readText(file),
            },
        ],
        events: [
            {
                id: "disk-plugged-in",
                name: "When a Disk Is Plugged In",
                category: CATEGORY,
                icon: "usb",
                description: "Fires when a disk is plugged into this computer, such as a USB drive or an SD card",
                text: "When a disk is plugged in",
                values: {
                    name: { type: "text", name: "Plugged-in Disk's Name" },
                    folder: { type: "text", name: "Plugged-in Disk's Folder", description: "Where its files are on this computer" },
                },
            },
            {
                id: "disk-unplugged",
                name: "When a Disk Is Unplugged",
                category: CATEGORY,
                icon: "usb_off",
                description: "Fires when a disk leaves this computer, ejected or pulled out",
                text: "When a disk is unplugged",
                values: {
                    name: { type: "text", name: "Unplugged Disk's Name" },
                    folder: { type: "text", name: "Unplugged Disk's Folder", description: "Where its files were on this computer" },
                },
            },
            {
                id: FILE_EVENTS.added,
                name: "When a File Is Added",
                category: CATEGORY,
                icon: "note_add",
                description: "Fires when a file is added to Drive's own files, a disk or a linked folder: saved, copied or moved in, once it's whole; each file of a folder moved in fires",
                text: "When a file is added to {place}",
                inputs: { place: { type: "place", name: "Place", optional: true } },
                filters: { place: "place" },
                values: fileValues("added"),
            },
            {
                id: FILE_EVENTS.changed,
                name: "When a File Changes",
                category: CATEGORY,
                icon: "edit_document",
                description: "Fires when a file in Drive's own files, a disk or a linked folder is saved again",
                text: "When a file changes in {place}",
                inputs: { place: { type: "place", name: "Place", optional: true } },
                filters: { place: "place" },
                values: fileValues("changed"),
            },
            {
                id: FILE_EVENTS.removed,
                name: "When a File Is Removed",
                category: CATEGORY,
                icon: "scan_delete",
                description: "Fires when a file leaves Drive's own files, a disk or a linked folder: deleted, put in the trash, or moved out; each file of a folder that goes fires",
                text: "When a file is removed from {place}",
                inputs: { place: { type: "place", name: "Place", optional: true } },
                filters: { place: "place" },
                values: fileValues("removed"),
            },
        ],
        commands: [
            {
                id: "create-folder",
                name: "Create Folder",
                category: CATEGORY,
                icon: "create_new_folder",
                description: "Makes a folder; leave the folder it goes in empty for the drive's top",
                text: "Create a folder named {name} in {folder}",
                inputs: {
                    name: { type: "text", name: "Name" },
                    folder: { type: "text", name: "Folder", optional: true },
                },
                output: "item",
                run: async ({ name, folder }: { name: string; folder?: string }) => done(await drive.createFolder(folder ?? "", name)),
            },
            {
                id: "copy",
                name: "Copy Item",
                category: CATEGORY,
                icon: "content_copy",
                description: "Copies a file or folder into a folder, from this computer's drive or another's; one of the same name stays, and the copy is numbered",
                text: "Copy {item} from {computer} into folder {folder}",
                inputs: {
                    item: { type: "item", name: "Item" },
                    computer: { type: "computer", name: "Computer", optional: true, description: "Whose drive it's in; this computer's when left out" },
                    folder: { type: "text", name: "Folder", optional: true },
                },
                output: "item",
                outputName: "Copied Item",
                run: async ({ item, computer, folder }: { item: string; computer?: string; folder?: string }) => {
                    const from = await hooks.source(computer ?? null);
                    const started = await hooks.transfers.bring({ place: OWN_PLACE, folder: folder ?? "", effect: "copy", exists: "both", paths: [item], from }, true);
                    return (await started.landed)[0]!;
                },
            },
            {
                id: "restore",
                name: "Restore From Backup",
                category: CATEGORY,
                icon: "history",
                description: "Puts a file or folder of a backed-up folder back as its newest backup by that time held it, and moves what is there now to the trash; the newest backup when the time is 0 or left out",
                text: "Restore {item} from its backup at {time}",
                inputs: {
                    item: { type: "item", name: "Item" },
                    time: { type: "timestamp", name: "Time", optional: true },
                },
                output: "item",
                run: async ({ item, time: asked }: { item: string; time?: number }) => {
                    const time = asked || undefined;
                    // the backed-up folder nearest it
                    const folder = protection
                        .all()
                        .filter(({ place, path }) => place === OWN_PLACE && (path === "" || item === path || item.startsWith(`${path}/`)))
                        .sort((a, b) => b.path.length - a.path.length)[0];
                    if (!folder) throw new Error(`“${item}” isn't in a backed-up folder.`);
                    const named = folder.path === "" ? "Drive" : baseOf(folder.path);
                    const newest = (await versionsOf(folder.id)).filter(({ at }) => time === undefined || at <= time).sort((a, b) => b.at - a.at)[0];
                    if (!newest) throw new Error(time === undefined ? `“${named}” has no backups yet.` : `“${named}” has no backup from then.`);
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
                name: "Rename Item",
                category: CATEGORY,
                icon: "edit",
                description: "Gives a file or folder a new name, in the folder it's in",
                text: "Rename {item} to {name}",
                inputs: {
                    item: { type: "item", name: "Item" },
                    name: { type: "text", name: "New Name" },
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
                name: "Move Item",
                category: CATEGORY,
                icon: "drive_file_move",
                description: "Moves a file or folder into another folder; leave the folder empty for the drive's top",
                text: "Move {item} into folder {folder}",
                inputs: {
                    item: { type: "item", name: "Item" },
                    folder: { type: "text", name: "Folder", optional: true },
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
                name: "Move to Trash",
                category: CATEGORY,
                icon: "delete",
                description: "Moves a file or a folder to the trash, where it stays for 30 days",
                text: "Move {item} to the trash",
                inputs: { item: { type: "item", name: "Item" } },
                run: async ({ item }: { item: string }) => {
                    await hooks.toTrash([item]);
                    changed([parentOf(item)]);
                },
            },
            {
                id: "star",
                name: "Star Item",
                category: CATEGORY,
                icon: "star",
                description: "Gives a file or folder a star, so it shows in Starred",
                text: "Star {item}",
                inputs: { item: { type: "item", name: "Item" } },
                run: async ({ item }: { item: string }) => {
                    await drive.stat(item);
                    await hooks.star([item], true);
                },
            },
            {
                id: "unstar",
                name: "Remove Star",
                category: CATEGORY,
                icon: "star",
                description: "Takes the star away from a file or folder",
                text: "Remove the star from {item}",
                inputs: { item: { type: "item", name: "Item" } },
                run: ({ item }: { item: string }) => hooks.star([item], false),
            },
            {
                id: "put-back",
                name: "Put Back From Trash",
                category: CATEGORY,
                icon: "restore_from_trash",
                description: "Puts a deleted file or folder back where it was; the newest, when the trash has several from there",
                text: "Put {item} back from the trash",
                inputs: { item: { type: "text", name: "Item" } },
                output: "item",
                run: async ({ item }: { item: string }) => {
                    const trashed = (await drive.trash.list()).find(({ path }) => path === item);
                    if (!trashed) throw new Error(`“${item}” isn't in the trash.`);
                    const [back] = await hooks.putBack([trashed.id]);
                    changed(ancestorsOf(back).map(parentOf));
                    return back;
                },
            },
            {
                id: "delete-immediately",
                name: "Delete Immediately",
                category: CATEGORY,
                icon: "delete_forever",
                description: "Deletes something in the trash for good; the newest, when the trash has several from there",
                text: "Delete {item} immediately",
                dangerous: true,
                inputs: { item: { type: "text", name: "Item" } },
                run: async ({ item }: { item: string }) => {
                    const trashed = (await drive.trash.list()).find(({ path }) => path === item);
                    if (!trashed) throw new Error(`“${item}” isn't in the trash.`);
                    await hooks.removeFromTrash([trashed.id]);
                    changed([]);
                },
            },
            {
                id: "empty-trash",
                name: "Empty Trash",
                category: CATEGORY,
                icon: "delete_forever",
                description: "Deletes everything in the drive's trash for good",
                text: "Empty the trash",
                dangerous: true,
                run: async () => {
                    await hooks.removeFromTrash((await drive.trash.list()).map(({ id }) => id));
                    changed([]);
                },
            },
            {
                id: "protect-folder",
                name: "Back Up a Folder",
                category: CATEGORY,
                icon: "shield",
                description: "Backs a folder up every so many hours (1, 3, 6, 12, 24 or 168) and keeps the newest backups; leave the folder empty for the whole drive",
                text: "Back up folder {folder} every {hours} hours, keeping {keep} backups",
                inputs: {
                    folder: { type: "text", name: "Folder", optional: true },
                    hours: { type: "number", name: "Hours", default: 24 },
                    keep: { type: "number", name: "Keep", default: 14 },
                },
                run: async ({ folder, hours, keep }: { folder?: string; hours: number; keep: number }) => {
                    await hooks.protect(OWN_PLACE, folder ?? "", hours, keep);
                },
            },
            {
                id: "unprotect-folder",
                name: "Stop Backing Up a Folder",
                category: CATEGORY,
                icon: "remove_moderator",
                description: "Makes no more backups of a folder; the ones it has stay",
                text: "Stop backing up folder {folder}",
                inputs: { folder: { type: "text", name: "Folder", optional: true } },
                run: async ({ folder }: { folder?: string }) => protection.unprotect(protectedAt(folder ?? "").id),
            },
            {
                id: "change-backup-schedule",
                name: "Change Backup Schedule",
                category: CATEGORY,
                icon: "schedule",
                description: "Backs a folder that is backed up on a schedule up every so many hours (1, 3, 6, 12, 24 or 168) and keeps that many of the newest",
                text: "Back up folder {folder} every {hours} hours instead, keeping {keep} backups",
                inputs: {
                    folder: { type: "text", name: "Folder", optional: true },
                    hours: { type: "number", name: "Hours", default: 24 },
                    keep: { type: "number", name: "Keep", default: 14 },
                },
                run: ({ folder, hours, keep }: { folder?: string; hours: number; keep: number }) => protection.change(protectedAt(folder ?? "").id, { everyHours: hours, keep }),
            },
            {
                id: "back-up-now",
                name: "Back Up a Folder Now",
                category: CATEGORY,
                icon: "backup",
                description: "Makes a backup now of a folder that is backed up on a schedule",
                text: "Back up folder {folder} now",
                inputs: { folder: { type: "text", name: "Folder", optional: true } },
                run: async ({ folder }: { folder?: string }, run) => protection.backUp(protectedAt(folder ?? "").id, run.signal),
            },
            {
                id: "link-folder",
                name: "Link Folder",
                category: CATEGORY,
                icon: "add_link",
                description: "Shows a folder of this computer in Drive's sidebar, by its full path; its files stay where they are",
                text: "Link folder {folder} to Drive",
                inputs: { folder: { type: "text", name: "Folder" } },
                run: async ({ folder }: { folder: string }) => void (await hooks.link(folder)),
            },
            {
                id: "unlink-folder",
                name: "Unlink Folder",
                category: CATEGORY,
                icon: "link_off",
                description: "Stops showing a linked folder in Drive, by its full path; its files stay where they are",
                text: "Unlink folder {folder} from Drive",
                inputs: { folder: { type: "text", name: "Folder" } },
                run: async ({ folder }: { folder: string }) => {
                    // quiet: a linked folder that isn't there now is known by its path alone
                    const real = await fs.promises.realpath(folder).catch(() => folder);
                    const linked = hooks.places().find((place) => place.kind === "folder" && (place.location === folder || place.location === real));
                    if (!linked) throw new Error(`“${folder}” isn't linked.`);
                    await hooks.unlink(linked.id);
                },
            },
            {
                id: "eject-disk",
                name: "Eject Disk",
                category: CATEGORY,
                icon: "eject",
                description: "Lets a disk go so it can be pulled out, by the folder its files are in, as When a Disk Is Plugged In gives it",
                text: "Eject the disk at {folder}",
                inputs: { folder: { type: "text", name: "Folder" } },
                run: async ({ folder }: { folder: string }) => {
                    const disk = hooks.places().find((place) => place.kind === "disk" && place.location === folder);
                    if (!disk) throw new Error(`No disk is plugged in at “${folder}”.`);
                    await hooks.eject(disk.id);
                },
            },
            {
                id: "write-text-file",
                name: "Write Text File",
                category: CATEGORY,
                icon: "edit_document",
                description: "Writes text to a file, replacing what it held, and makes the folders on its path",
                text: "Write {text} to file {file}",
                inputs: {
                    text: { type: "text", name: "Text" },
                    file: { type: "text", name: "File" },
                },
                output: "item",
                run: async ({ text, file }: { text: string; file: string }) => written(await drive.writeFile(file, text)),
            },
            {
                id: "save-file",
                name: "Save File",
                category: CATEGORY,
                icon: "save",
                description: "Saves a file another block gave, such as a world's export, replacing what was there, and makes the folders on its path",
                text: "Save {file} as {path}",
                inputs: {
                    file: { type: "file", name: "File" },
                    path: { type: "text", name: "Path", optional: true, description: "Where it goes, with its name; the drive's top, under the file's own name, when left out" },
                },
                output: "item",
                run: async ({ file, path }: { file: BlockFile; path?: string }) => written(await drive.writeStream(path ?? file.name, () => blockFileStream(file), file.size)),
            },
        ],
    };
}
