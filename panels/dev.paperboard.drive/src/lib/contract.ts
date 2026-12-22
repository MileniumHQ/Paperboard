// What Drive's page and its service say to each other. Both import this
// file, so it runs in the browser and in Node and imports neither.
import { defineContract, shape, type Fields, type Infer } from "@mileniumhq/paperapi";

/** Passed explicitly to every API call: ambient scope resolves to the last panel imported. */
export const PANEL_ID = "dev.paperboard.drive";

/** Drive's own folder in the panel's storage: a folder like any linked one. */
export const DRIVE_FOLDER = "files";
/** The id of Drive's own folder among the places. */
export const OWN_PLACE = "drive";

/** What browse is given for the computer's own top: on Windows, the drive letters above each disk's top. */
export const COMPUTER = "computer";

/** How often a folder can be backed up, in hours. */
export const BACKUP_HOURS = [1, 3, 6, 12, 24, 168] as const;

/** The most of a file one call carries: the page uploads and reads files in pieces this size. */
export const CHUNK_BYTES = 4 * 1024 * 1024;

// Paths in a place are "/"-joined from its top, and "" is the top itself.
export const joinPath = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
export const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
/** Paths without the ones inside another of them: what is done to a folder is done to all it holds. */
export const outermost = (paths: readonly string[]) => paths.filter((path) => !paths.some((other) => path.startsWith(`${other}/`)));
/** A path and every folder above it, but the top. */
export const ancestorsOf = (path: string) => path.split("/").flatMap((part, i, parts) => (part === "" ? [] : [parts.slice(0, i + 1).join("/")]));
export const baseOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);

/** A phone's own photo format, which only Safari draws: the computer it's on draws it as a JPEG. */
export const isHeifName = (name: string) => /\.hei[cf]$/i.test(name);

/** Shortens a long file or folder name for toasts, dialogs and breadcrumbs, keeping its extension readable. */
export function shortName(name: string, max = 48): string {
    const chars = Array.from(name);
    if (chars.length <= max) return name;
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? Array.from(name.slice(dot)) : [];
    if (ext.length > 1 && ext.length <= 10 && max - ext.length - 1 >= 8) {
        return `${chars.slice(0, max - ext.length - 1).join("")}…${ext.join("")}`;
    }
    return `${chars.slice(0, max - 1).join("")}…`;
}

const entry = shape.object({
    name: shape.text(),
    /** "/"-joined from the drive's top; never "" (that is the drive itself) */
    path: shape.text(),
    kind: shape.oneOf("file", "folder"),
    /** a file's size in bytes; 0 for a folder */
    size: shape.number(),
    /** when it last changed, in ms since the epoch */
    modified: shape.number(),
    /** how many items a folder holds */
    count: shape.optional(shape.number()),
    /** Paperboard's data folder, in a linked folder: shown, and never opened, changed or taken along */
    paperboardData: shape.optional(shape.boolean()),
});
export type DriveEntry = Infer<typeof entry>;

/** Something in the trash of one of a computer's places. */
const trashed = shape.object({
    place: shape.text(),
    id: shape.text(),
    name: shape.text(),
    /** where it was in the place */
    path: shape.text(),
    kind: shape.oneOf("file", "folder"),
    /** in bytes, a folder's all added up (0 until it is) */
    size: shape.number(),
    /** when it was deleted, in ms since the epoch */
    deleted: shape.number(),
});
export type Trashed = Infer<typeof trashed>;

/** A file that was opened, or came in, lately. */
const recent = shape.object({
    place: shape.text(),
    /** when, in ms since the epoch */
    at: shape.number(),
    entry,
});
export type Recent = Infer<typeof recent>;

/** A file or folder with a star. */
const starred = shape.object({
    place: shape.text(),
    entry,
});
export type Starred = Infer<typeof starred>;

/** A moment as a clock on this wall shows it, were that clock on UTC: what a photo's `taken` is said in. */
export const wallClock = (ms: number) => ms - new Date(ms).getTimezoneOffset() * 60_000;

/** A photo in one of a computer's places. */
const photo = shape.object({
    place: shape.text(),
    path: shape.text(),
    size: shape.number(),
    modified: shape.number(),
    /** when it was taken, as the clock there showed it: ms since the epoch, were that clock on UTC */
    taken: shape.number(),
    width: shape.number(),
    height: shape.number(),
    /** when it came to this computer, in ms since the epoch */
    added: shape.number(),
    /** where it was taken, and the city that's in or near (`cities` says which that is) */
    at: shape.nullable(shape.object({ latitude: shape.number(), longitude: shape.number(), city: shape.nullable(shape.number()) })),
    camera: shape.nullable(shape.text()),
    kinds: shape.list(shape.oneOf("screenshot", "selfie", "portrait", "panorama")),
});
export type Photo = Infer<typeof photo>;

/** The most photos one call lists. */
export const PHOTOS_AT_ONCE = 5000;

/** An album: what it's called, when that last changed, and whether it was deleted then. */
const albumInfo = {
    id: shape.text(),
    name: shape.text(),
    changed: shape.number(),
    deleted: shape.boolean(),
};
const album = shape.object(albumInfo);
export type AlbumInfo = Infer<typeof album>;
/** What one computer knows of an album: which of its own photos are in it. */
const albumPart = shape.object({ ...albumInfo, photos: shape.list(shape.object({ place: shape.text(), path: shape.text() })) });
export type AlbumPart = Infer<typeof albumPart>;

/** Recognizing what's in photos, on one computer: whether it's on and when that last changed, and how far it is. */
const recognition = shape.object({
    on: shape.boolean(),
    changed: shape.number(),
    step: shape.oneOf("downloading", "looking", "ready", "failed"),
    /** bytes while it downloads, photos otherwise */
    done: shape.number(),
    total: shape.number(),
    /** why it failed */
    error: shape.nullable(shape.text()),
});
export type Recognition = Infer<typeof recognition>;
/** A photo a description finds, and how near it is to the words: the same on every computer. */
const photoScore = shape.object({ place: shape.text(), path: shape.text(), score: shape.number() });
export type PhotoScore = Infer<typeof photoScore>;

const faceKind = shape.oneOf("person", "cat", "dog");
/** Someone who was given a name, or hidden: what's known of them, and when that last changed. Every computer keeps them all. */
const person = shape.object({
    id: shape.text(),
    kind: faceKind,
    /** empty for one that was only hidden */
    name: shape.text(),
    hidden: shape.boolean(),
    changed: shape.number(),
    /** they're nobody any more: their name was taken away, or they went into another */
    deleted: shape.boolean(),
    /** a few of their faces as numbers, base64: any computer finds them among its own by these */
    examples: shape.list(shape.text()),
});
export type Person = Infer<typeof person>;
/** One face among those in a photo. */
const faceAt = { place: shape.text(), path: shape.text(), face: shape.number() };
const faceShape = shape.object(faceAt);
export type FaceAt = Infer<typeof faceShape>;
/** Faces on one computer that are one person's or animal's. */
const faceGroup = shape.object({
    /** the person's; null while they have no name */
    person: shape.nullable(shape.text()),
    kind: faceKind,
    examples: shape.list(shape.text()),
    /** the one that shows them best, and how well, from 0 to 1 */
    cover: shape.object({ ...faceAt, sure: shape.number() }),
    faces: shape.list(faceShape),
});
export type FaceGroup = Infer<typeof faceGroup>;

/** What a photo can be found under for what it shows. */
export const TOPICS = ["receipts", "documents", "handwriting", "illustrations", "qrCodes", "maps"] as const;
export type Topic = (typeof TOPICS)[number];

/** A city photos were taken in or near, in the language asked for. */
const city = shape.object({
    id: shape.number(),
    name: shape.text(),
    region: shape.text(),
    /** its two-letter code */
    country: shape.text(),
    /** its other spellings, for a search */
    also: shape.list(shape.text()),
});
export type City = Infer<typeof city>;

/** One thing in a folder as it is, for copying it elsewhere: a link in it is a link. */
const part = shape.object({
    name: shape.text(),
    kind: shape.oneOf("file", "folder", "link"),
    size: shape.number(),
    modified: shape.number(),
    /** where a link leads */
    to: shape.optional(shape.text()),
    /** Paperboard's data folder, which isn't copied or moved */
    paperboardData: shape.optional(shape.boolean()),
});
export type DrivePart = Infer<typeof part>;

/** Files on their way into a place, or being packed into an archive to download, or the one that failed. */
const transfer = shape.object({
    id: shape.text(),
    /** the place they go to, and the folder in it */
    place: shape.text(),
    folder: shape.text(),
    effect: shape.oneOf("copy", "move", "zip", "restore"),
    /** the first one's name, and how many there are */
    name: shape.text(),
    count: shape.number(),
    /** bytes copied, of how many; total is 0 while that isn't known */
    done: shape.number(),
    total: shape.number(),
    cancelable: shape.boolean(),
    /** why it stopped: it stays until it's dismissed */
    error: shape.optional(shape.text()),
});
export type DriveTransfer = Infer<typeof transfer>;

const place = shape.object({
    id: shape.text(),
    /** Drive's own folder, a disk plugged in, or a folder linked from this computer */
    kind: shape.oneOf("own", "disk", "folder"),
    name: shape.text(),
    /** where it is on this computer */
    location: shape.text(),
    /** false for a linked folder that isn't there now (on a disk unplugged) */
    available: shape.boolean(),
    /** the disk a linked folder is on, when it's on one that's plugged in */
    disk: shape.optional(shape.text()),
    /** bytes free and in all on its disk, once read */
    free: shape.optional(shape.number()),
    total: shape.optional(shape.number()),
    /** what stands for that disk: places on one disk have the same, so files move between them without being copied */
    volume: shape.optional(shape.text()),
});
export type Place = Infer<typeof place>;

const pickable = {
    path: shape.text(),
    name: shape.text(),
    /** why this folder can't be linked, when it can't */
    cannotLink: shape.optional(shape.text()),
};
const hostFolder = shape.object({
    ...pickable,
    /** the folders above it from the top down, COMPUTER first on Windows; none at the top */
    parents: shape.list(shape.object({ name: shape.text(), path: shape.text() })),
    folders: shape.list(shape.object(pickable)),
});
export type HostFolder = Infer<typeof hostFolder>;

/** A folder that is backed up on a schedule; its id is the target of its backups. */
const protectedFolder = shape.object({
    id: shape.text(),
    place: shape.text(),
    /** "" for all of the place */
    path: shape.text(),
    /** the disk the place is on, known by its place id: another one at the same address, or with the same name, isn't it */
    disk: shape.nullable(shape.object({ id: shape.text(), name: shape.text() })),
    everyHours: shape.number(),
    /** how many scheduled backups are kept */
    keep: shape.number(),
    /** when the next one is due, in ms since the epoch */
    next: shape.number(),
    /** how the last one went */
    last: shape.nullable(shape.object({ at: shape.number(), error: shape.nullable(shape.text()) })),
});
export type Protected = Infer<typeof protectedFolder>;

/** A backup of a protected folder, at one of the locations as this computer knows it. */
const version = shape.object({ target: shape.text(), backupId: shape.text(), locationId: shape.text() });
export type Version = Infer<typeof version>;

/** A backup of a panel's, at one of the locations as this computer knows it. */
const backupRef = shape.object({
    panelId: shape.text(),
    target: shape.nullable(shape.text()),
    backupId: shape.text(),
    locationId: shape.text(),
    /** what the file is called, without its ending */
    name: shape.text(),
    /** how many bytes there are to fetch */
    size: shape.number(),
});
export type BackupRef = Infer<typeof backupRef>;

/** Every call about files names the place they're in. */
const inPlace = <F extends Fields>(fields: F) => shape.object({ place: shape.text(), ...fields });
const at = inPlace({ path: shape.text() });
const byId = inPlace({ id: shape.text() });

export const driveContract = defineContract(PANEL_ID, {
    state: {
        shape: shape.object({ places: shape.list(place), transfers: shape.list(transfer), protected: shape.list(protectedFolder), recognition }),
        initial: { places: [], transfers: [], protected: [], recognition: { on: false, changed: 0, step: "ready", done: 0, total: 0, error: null } },
    },
    calls: {
        /** links a folder on this computer into Drive; the place it is now */
        link: { input: shape.object({ folder: shape.text() }), output: place },
        /** stops showing a linked folder, and backing up what is in it; its files, its trash and its backups stay where they are */
        unlink: { input: shape.object({ id: shape.text() }), output: shape.nothing() },
        /** lets a disk go so it can be pulled out */
        eject: { input: shape.object({ id: shape.text() }), output: shape.nothing() },
        /** the folders in a folder on this computer, to pick one to link; "" is the home folder, COMPUTER its top */
        browse: { input: shape.object({ folder: shape.text() }), output: hostFolder },
        /** what a folder holds; "" is the drive's top */
        list: { input: inPlace({ folder: shape.text() }), output: shape.list(entry) },
        /** the same; null when there's no such folder */
        listIfThere: { input: inPlace({ folder: shape.text() }), output: shape.nullable(shape.list(entry)) },
        /** one file or folder */
        stat: { input: at, output: entry },
        /**
         * Looks for files and folders by name, in every place or in one
         * folder and all it holds; `found` tells what it finds as it does.
         * Whether there was more than it tells.
         */
        search: {
            input: shape.object({ id: shape.text(), query: shape.text(), within: shape.nullable(shape.object({ place: shape.text(), folder: shape.text() })) }),
            output: shape.object({ more: shape.boolean() }),
            timeoutMs: null,
        },
        searchStop: { input: shape.object({ id: shape.text() }), output: shape.nothing() },
        /** the files that were opened or came in lately, the last one first */
        recents: { output: shape.list(recent) },
        /** a file was looked at: it's among the recent ones */
        opened: { input: at, output: shape.nothing() },
        /** the files and folders with a star that are here, the last one starred first */
        starred: { output: shape.list(starred) },
        /** gives files and folders a star, or takes it away */
        star: { input: inPlace({ paths: shape.list(shape.text()), starred: shape.boolean() }), output: shape.nothing() },
        /** the photos found so far, the last one taken first, from the `from`th on: there are more when it gives PHOTOS_AT_ONCE */
        photos: { input: shape.object({ from: shape.number() }), output: shape.list(photo) },
        /** looks through every place for photos; `photosChanged` tells when it finds some */
        photosLook: { output: shape.nothing(), timeoutMs: null },
        /** a small square of a photo, as a base64 JPEG */
        photoTile: { input: at, output: shape.object({ data: shape.text() }), timeoutMs: null },
        /** a photo as a JPEG no bigger than a big screen, base64: for one a browser can't draw */
        photoScreen: { input: at, output: shape.object({ data: shape.text() }), timeoutMs: null },
        /** the cities photos say they were taken in */
        cities: { input: shape.object({ ids: shape.list(shape.number()), language: shape.oneOf("en", "es", "fr") }), output: shape.list(city) },
        /** turns recognizing what's in photos on or off, unless that changed later than `changed` */
        recognitionSet: { input: shape.object({ on: shape.boolean(), changed: shape.number() }), output: shape.nothing() },
        /** the photos described so far that are nearest to some words, the nearest first */
        photosDescribed: { input: shape.object({ words: shape.text() }), output: shape.list(photoScore), timeoutMs: null },
        /** the photos looked at so far that show each topic */
        photoTopics: { output: shape.list(shape.object({ topic: shape.oneOf(...TOPICS), photos: shape.list(shape.object({ place: shape.text(), path: shape.text() })) })), timeoutMs: null },
        /** the people and pets of this computer's photos so far, and everyone it knows the name of */
        people: { output: shape.object({ persons: shape.list(person), groups: shape.list(faceGroup) }), timeoutMs: null },
        /** what a person is now, unless this computer knows of a later change */
        personSet: { input: shape.object({ person }), output: shape.nothing() },
        /** a face isn't this person's, whatever it looks like */
        faceNot: { input: shape.object({ ...faceAt, person: shape.text() }), output: shape.nothing() },
        /** a small square around a face, as a base64 JPEG */
        faceTile: { input: shape.object(faceAt), output: shape.object({ data: shape.text() }), timeoutMs: null },
        /** the albums this computer knows of, and which of its photos are in each */
        albums: { output: shape.list(albumPart) },
        /** puts photos of a place in an album */
        albumAdd: { input: inPlace({ album, paths: shape.list(shape.text()) }), output: shape.nothing() },
        /** takes photos of a place out of an album; the files stay */
        albumRemove: { input: inPlace({ album: shape.text(), paths: shape.list(shape.text()) }), output: shape.nothing() },
        /** gives an album another name, or deletes it; its photos stay in Drive */
        albumSet: { input: shape.object({ album }), output: shape.nothing() },
        /** makes a folder; its entry */
        createFolder: { input: inPlace({ folder: shape.text(), name: shape.text() }), output: entry },
        /** gives a file or folder a new name in the same folder; its entry under the new name */
        rename: { input: inPlace({ path: shape.text(), name: shape.text() }), output: entry },
        /**
         * Copies or moves files and folders into a folder of a place here,
         * from any place of any computer. It goes on by itself, as one of the
         * state's transfers. Names already taken there stop it before it
         * starts, unless `exists` says what to do about them.
         */
        bring: {
            input: inPlace({
                folder: shape.text(),
                from: shape.object({ computer: shape.text(), place: shape.text(), paths: shape.list(shape.text()) }),
                effect: shape.oneOf("copy", "move"),
                exists: shape.optional(shape.oneOf("both", "replace")),
            }),
            output: shape.object({ taken: shape.list(shape.text()), id: shape.nullable(shape.text()) }),
            timeoutMs: 60_000,
        },
        /** copies backups of any panel into a folder of a place here, each as one archive, as one transfer */
        bringBackups: {
            input: inPlace({ folder: shape.text(), backups: shape.list(backupRef) }),
            output: shape.object({ id: shape.text() }),
        },
        /** makes a backup one archive in the panel's storage, for a page to save within the hour; where it is there */
        packBackup: { input: shape.object({ backup: backupRef }), output: shape.object({ path: shape.text() }), timeoutMs: null },
        /** packs files and folders into one zip in the panel's storage, as one of the state's transfers: `packed` says where it is */
        zip: { input: inPlace({ paths: shape.list(shape.text()) }), output: shape.object({ id: shape.text() }) },
        /** backs a folder up on a schedule from now on */
        protect: { input: inPlace({ path: shape.text(), everyHours: shape.number(), keep: shape.number() }), output: protectedFolder },
        protectChange: { input: shape.object({ id: shape.text(), everyHours: shape.optional(shape.number()), keep: shape.optional(shape.number()) }), output: shape.nothing() },
        /** stops backing a folder up; its backups stay */
        unprotect: { input: shape.object({ id: shape.text() }), output: shape.nothing() },
        /** backs a protected folder up now */
        backUp: { input: shape.object({ id: shape.text() }), output: shape.nothing(), timeoutMs: null },
        /** puts files of a backup in a folder of a place here, as one of the state's transfers */
        bringVersion: {
            input: inPlace({ folder: shape.text(), version, paths: shape.list(shape.text()), exists: shape.oneOf("both", "replace") }),
            output: shape.object({ id: shape.text() }),
        },
        /** readies a file of a backup to be read: where it is, for readPacked */
        oldFile: { input: shape.object({ version, path: shape.text() }), output: shape.object({ path: shape.text() }), timeoutMs: null },
        /** a piece of what was readied, as read gives it */
        readPacked: {
            input: shape.object({ path: shape.text(), offset: shape.number() }),
            output: shape.object({ data: shape.text(), size: shape.number() }),
        },
        /** stops a transfer, or takes one that failed off the list */
        stopTransfer: { input: shape.object({ id: shape.text() }), output: shape.nothing() },
        /** makes folders in a folder, each after the one it is in; the ones at the top take free names. Where each is now */
        makeFolders: { input: inPlace({ folder: shape.text(), paths: shape.list(shape.text()) }), output: shape.object({ paths: shape.list(shape.text()) }) },
        /** what a folder holds, as it is: for another computer's Drive to copy */
        parts: { input: inPlace({ folder: shape.text() }), output: shape.list(part) },
        /** one file or folder; what it leads to, for a link */
        part: { input: at, output: part },
        /**
         * Puts files and folders in their place's trash, all of them or none;
         * their ids there. `cannot` says why a place can't keep them, when it
         * can't: they can still be deleted for good.
         */
        trash: { input: inPlace({ paths: shape.list(shape.text()) }), output: shape.object({ ids: shape.list(shape.text()), cannot: shape.nullable(shape.text()) }) },
        /** what is in the trash of every place that's here, the newest first */
        trashed: { output: shape.list(trashed) },
        /** puts items of the trash back where they were; where each is now */
        putBack: { input: inPlace({ ids: shape.list(shape.text()) }), output: shape.object({ paths: shape.list(shape.text()) }) },
        /** deletes items of the trash for good */
        trashRemove: { input: inPlace({ ids: shape.list(shape.text()) }), output: shape.nothing(), timeoutMs: null },
        /** deletes files and folders for good, folders with all they hold */
        delete: { input: inPlace({ paths: shape.list(shape.text()) }), output: shape.nothing() },
        /**
         * Starts an upload into a folder; its id. The file arrives in pieces
         * (uploadPut), in order, and lands under its name only once whole
         * (uploadFinish), beside any file already called that.
         */
        uploadBegin: { input: inPlace({ folder: shape.text(), name: shape.text(), size: shape.number() }), output: shape.object({ id: shape.text() }) },
        /** the next piece, base64, at the offset the upload has reached */
        uploadPut: { input: inPlace({ id: shape.text(), offset: shape.number(), data: shape.text() }), output: shape.nothing() },
        /** the upload is whole: it takes its place; its entry */
        uploadFinish: { input: byId, output: entry },
        /** drops an upload and what it had written */
        uploadCancel: { input: byId, output: shape.nothing() },
        /** a piece of a file from an offset, base64; `size` is the whole file's */
        read: {
            input: inPlace({ path: shape.text(), offset: shape.number() }),
            output: shape.object({ data: shape.text(), size: shape.number(), modified: shape.number() }),
        },
    },
    events: {
        /** files changed in these folders of a place: a window showing one lists it again */
        changed: shape.object({ place: shape.text(), folders: shape.list(shape.text()) }),
        /** what a search found, besides what it already told */
        found: shape.object({ id: shape.text(), place: shape.text(), entries: shape.list(entry) }),
        recentsChanged: shape.object({}),
        starredChanged: shape.object({}),
        /** photos were found, or went */
        photosChanged: shape.object({}),
        albumsChanged: shape.object({}),
        /** faces were found or went, or someone got a name */
        peopleChanged: shape.object({}),
        /** something went in the trash, or left it */
        trashChanged: shape.object({}),
        /** a transfer ended well: where each of its files is now, in the order they were asked for, and how many links in them couldn't be made there */
        arrived: shape.object({ id: shape.text(), place: shape.text(), paths: shape.list(shape.text()), linksLeft: shape.number() }),
        /** a zip is packed: where it is in the panel's storage for the hour, and what it's called */
        packed: shape.object({ id: shape.text(), path: shape.text(), name: shape.text() }),
        /** a disk left without being ejected: pulled out, or let go by the system */
        unplugged: shape.object({ id: shape.text(), name: shape.text() }),
    },
});
