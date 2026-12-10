// Drive's blocks for the Blocks panel: a flow lists, reads, writes, stars and
// rearranges what is in the drive, through the same Drive the page uses, and
// hears disks being plugged into and out of this computer.
import { blockFile, blockFileBytes, MAX_BLOCK_FILE_BYTES, mediaTypeOf, type BlockFile, type BlockSet } from "@mileniumhq/paperapi";
import { ancestorsOf, baseOf, OWN_PLACE, parentOf, type DriveEntry } from "./lib/contract";
import type { Drive } from "./lib/drive";
import type { Protection } from "./lib/protection";
import { FOUND_MAX, search } from "./lib/search";

const CATEGORY = "Drive";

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
}

/** What the blocks change goes through `changed`, so open windows list those folders again. */
export function driveBlocks(drive: Drive, protection: Protection, hooks: DriveBlockHooks, changed: (folders: string[]) => void): BlockSet {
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
                        name: "Size",
                        description: "A file's size in bytes; 0 for a folder",
                        resolve: async (path: string) => (await drive.stat(path)).size,
                    },
                    modified: { type: "timestamp", name: "Modified", resolve: async (path: string) => (await drive.stat(path)).modified },
                    parent: { type: "text", name: "Folder", description: "The folder it's in; empty at the drive's top", resolve: (path: string) => parentOf(path) },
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
                text: "files in {folder}",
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
                text: "files named {words} in {folder}",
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
                name: "Backed Up Folders",
                category: CATEGORY,
                icon: "shield",
                description: "The folders of the drive that are backed up on a schedule",
                text: "backed up folders",
                type: "list<text>",
                read: async () => protection.all().filter(({ place }) => place === OWN_PLACE).map(({ path }) => path),
            },
            {
                id: "starred-items",
                name: "Starred Items",
                category: CATEGORY,
                icon: "star",
                description: "The files and folders of the drive with a star, the last one starred first",
                text: "starred items",
                type: "list<item>",
                read: () => hooks.starred(),
            },
            {
                id: "file",
                name: "File",
                category: CATEGORY,
                icon: "draft",
                description: "A file in the drive, to hand to another block: a picture for a server's icon, say. At most 10 MB",
                text: "file {file}",
                inputs: { file: { type: "item", name: "File" } },
                type: "file",
                read: async ({ file }: { file: string }) => blockFile(baseOf(file), mediaTypeOf(file), await drive.readBytes(file, MAX_BLOCK_FILE_BYTES)),
            },
            {
                id: "text-of-file",
                name: "Text of File",
                category: CATEGORY,
                icon: "article",
                description: "What a text file in the drive says",
                text: "text of {file}",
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
                text: "when a disk is plugged in",
                values: {
                    name: { type: "text", name: "Name" },
                    folder: { type: "text", name: "Folder", description: "Where its files are on this computer" },
                },
            },
            {
                id: "disk-unplugged",
                name: "When a Disk Is Unplugged",
                category: CATEGORY,
                icon: "usb_off",
                description: "Fires when a disk leaves this computer, ejected or pulled out",
                text: "when a disk is unplugged",
                values: {
                    name: { type: "text", name: "Name" },
                    folder: { type: "text", name: "Folder", description: "Where its files were on this computer" },
                },
            },
        ],
        commands: [
            {
                id: "create-folder",
                name: "Create Folder",
                category: CATEGORY,
                icon: "create_new_folder",
                description: "Makes a folder; leave the folder it goes in empty for the drive's top",
                text: "create a folder named {name} in {folder}",
                inputs: {
                    name: { type: "text", name: "Name" },
                    folder: { type: "text", name: "Folder", optional: true },
                },
                output: "item",
                run: async ({ name, folder }: { name: string; folder?: string }) => done(await drive.createFolder(folder ?? "", name)),
            },
            {
                id: "rename",
                name: "Rename",
                category: CATEGORY,
                icon: "edit",
                description: "Gives a file or folder a new name, in the folder it's in",
                text: "rename {item} to {name}",
                inputs: {
                    item: { type: "item", name: "Item" },
                    name: { type: "text", name: "Name" },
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
                name: "Move",
                category: CATEGORY,
                icon: "drive_file_move",
                description: "Moves a file or folder into another folder; leave the folder empty for the drive's top",
                text: "move {item} into {folder}",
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
                name: "Delete",
                category: CATEGORY,
                icon: "delete",
                description: "Moves a file or a folder to the trash, where it stays for 30 days",
                text: "delete {item}",
                inputs: { item: { type: "item", name: "Item" } },
                run: async ({ item }: { item: string }) => {
                    await hooks.toTrash([item]);
                    changed([parentOf(item)]);
                },
            },
            {
                id: "star",
                name: "Star",
                category: CATEGORY,
                icon: "star",
                description: "Gives a file or folder a star, so it shows in Starred",
                text: "star {item}",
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
                text: "remove the star from {item}",
                inputs: { item: { type: "item", name: "Item" } },
                run: ({ item }: { item: string }) => hooks.star([item], false),
            },
            {
                id: "put-back",
                name: "Put Back",
                category: CATEGORY,
                icon: "restore_from_trash",
                description: "Puts a deleted file or folder back where it was; the newest, when the trash has several from there",
                text: "put back {item}",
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
                id: "empty-trash",
                name: "Empty Trash",
                category: CATEGORY,
                icon: "delete_forever",
                description: "Deletes everything in the drive's trash for good",
                text: "empty the trash",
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
                text: "back up {folder} every {hours} hours, keeping {keep}",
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
                text: "stop backing up {folder}",
                inputs: { folder: { type: "text", name: "Folder", optional: true } },
                run: async ({ folder }: { folder?: string }) => protection.unprotect(protectedAt(folder ?? "").id),
            },
            {
                id: "back-up-now",
                name: "Back Up a Folder Now",
                category: CATEGORY,
                icon: "backup",
                description: "Makes a backup now of a folder that is backed up on a schedule",
                text: "back up {folder} now",
                inputs: { folder: { type: "text", name: "Folder", optional: true } },
                run: async ({ folder }: { folder?: string }, run) => protection.backUp(protectedAt(folder ?? "").id, run.signal),
            },
            {
                id: "write-text-file",
                name: "Write Text File",
                category: CATEGORY,
                icon: "edit_document",
                description: "Writes text to a file, replacing what it held, and makes the folders on its path",
                text: "write {text} to {file}",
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
                text: "save {file} as {path}",
                inputs: {
                    file: { type: "file", name: "File" },
                    path: { type: "text", name: "Path", optional: true, description: "Where it goes, with its name; the drive's top, under the file's own name, when left out" },
                },
                output: "item",
                run: async ({ file, path }: { file: BlockFile; path?: string }) => written(await drive.writeFile(path ?? file.name, blockFileBytes(file))),
            },
        ],
    };
}
