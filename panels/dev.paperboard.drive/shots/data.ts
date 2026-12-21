// The made-up files Drive's shots show: a home folder with photos from a
// trip, some documents and music, linked as three folders, what was
// deleted from them in the last few weeks, Trips as each night's backup
// kept it, and what two other computers hold. The photos are painted for these
// shots (shots/art); everything else is text, or a file as big as it says
// that holds nothing (a sparse file takes no room on the disk).
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ago } from "shotkit/standIn";

const ART = path.join(import.meta.dirname, "art");

/** the linked folders, by place id, and where each is in the home folder */
export const LINKED = {
    pictures: { id: "folder-3f9c2a7b1d40", dir: "Pictures" },
    documents: { id: "folder-8e21d6c4a95b", dir: "Documents" },
    music: { id: "folder-c07b5e3f2a18", dir: "Music" },
} as const;
/** Drive's own folder */
export const OWN = "drive";

interface Made {
    /** where it is in its place */
    path: string;
    /** a painted photo's name in shots/art, some text, or a size in bytes for one that only needs to be that big */
    from: { art: string } | { text: string } | { bytes: number };
    /** when it was last changed, as ago() takes it */
    changed: string;
}

const photo = (folder: string, name: string, changed: string): Made => ({ path: `${folder}/${name}.jpg`, from: { art: `${name}.jpg` }, changed });
const text = (file: string, body: string, changed: string): Made => ({ path: file, from: { text: body }, changed });
const sized = (file: string, bytes: number, changed: string): Made => ({ path: file, from: { bytes }, changed });
const MB = 1024 * 1024;
const GB = 1024 * MB;

const PACKING = `# Packing list

- Passport, both chargers
- Rain jacket
- Camera, two batteries, the 35mm
- Trail shoes
- Snacks for the drive
`;
const NOTES = `# Notes

Book the cabin for March before the 20th.
Ask Marrowby about the spare tent.
Back up the SD card before formatting it.
`;
const BUDGET = `Month,Rent,Groceries,Travel,Savings
January,1450,410,120,600
February,1450,388,0,650
March,1450,402,860,300
April,1450,395,90,600
`;
const RECIPE = `# Lentil soup

1 onion, 2 carrots, 2 celery sticks, diced
1 cup red lentils, rinsed
4 cups stock, 1 can tomatoes
Cumin, smoked paprika, lemon to finish
`;

export const FILES: Record<keyof typeof LINKED | typeof OWN, Made[]> = {
    pictures: [
        photo("Trips", "Canyon road", "9d 2h"),
        photo("Trips", "City from the tower", "9d 5h"),
        photo("Trips", "Desert morning", "8d 20h"),
        photo("Trips", "Foggy forest", "8d 4h"),
        photo("Trips", "Green valley", "7d 22h"),
        photo("Trips", "Lavender hills", "7d 6h"),
        photo("Trips", "Mirror lake", "6d 3h"),
        photo("Trips", "Northern lights", "5d 23h"),
        photo("Trips", "Palm beach", "5d 2h"),
        photo("Trips", "Snowy peaks", "4d 7h"),
        photo("Trips", "Sunset over the ridge", "3d 19h"),
        photo("Wallpapers", "Northern lights", "21d"),
        photo("Wallpapers", "Mirror lake", "21d"),
        sized("Screenshots/Screenshot 2026-12-09 at 16.48.02.png", 412_000, "2d 1h"),
    ],
    documents: [
        text("Packing list.md", PACKING, "8d 3h"),
        text("Notes.md", NOTES, "5h 12m"),
        text("Budget 2026.csv", BUDGET, "1d 2h"),
        text("Recipes/Lentil soup.md", RECIPE, "30d"),
        sized("Lease agreement.pdf", 2_210_000, "40d"),
    ],
    music: [
        sized("Field recordings/Rain on the porch.flac", 38 * MB, "60d"),
        sized("Field recordings/Night train.flac", 52 * MB, "58d"),
        sized("Field recordings/Harbor bells.flac", 27 * MB, "55d"),
        sized("Demos/Lantern theme v3.wav", 61 * MB, "12d"),
    ],
    drive: [
        sized("Projects/Cabin plans.pdf", 4_800_000, "6d"),
        text("Projects/Shopping.md", "- Wood glue\n- Hinges (6)\n- Sandpaper, 120 and 240\n", "6d"),
        sized("Videos/Trip montage.mp4", 412 * MB, "3d 1h"),
    ],
};

/** the video a scene copies to another computer, and how much of it gets there before the copy holds (shots/standIn.ts) */
export const COPIED = { path: "Videos/Trip montage.mp4", holdsAt: 168 * MB };

/** how full the stage's own computer's disk is */
export const STAGE_DISK = { free: 184 * GB, total: 931 * GB };

/**
 * The other computers: what each one's own Drive folder holds, and how full
 * its disk is (shots/standIn.ts; they're folders of this computer's disk).
 * Desktops, as this one is: a computer's icon is what its firmware says.
 */
export const COMPUTERS: { name: string; free: number; total: number; files: Made[] }[] = [
    {
        name: "Studio",
        free: 612 * GB,
        total: 954 * GB,
        files: [
            sized("Camera/IMG_2041.heic", 2_800_000, "3d 2h"),
            sized("Projects/Album art.psd", 48 * MB, "1d 4h"),
            sized("Sessions/Lantern theme v4.wav", 64 * MB, "5h 40m"),
        ],
    },
    {
        name: "Living room",
        free: 2_840 * GB,
        total: 3_726 * GB,
        files: [
            sized("Movies/Home videos 2025.mkv", 2_300 * MB, "40d"),
            sized("Shared/Family photos.zip", 860 * MB, "22d"),
            photo("Shared/Family", "Blue hour", "33d"),
            photo("Shared/Family", "Green valley", "36d"),
            photo("Shared/Family", "Harbor at dusk", "41d"),
            photo("Shared/Family", "Foggy forest", "44d"),
            photo("Shared/Family", "Canyon road", "47d"),
            photo("Shared/Family", "Lavender hills", "49d"),
            photo("Shared/Family", "Palm beach", "52d"),
            text("Shared/Wi-Fi.txt", "Network: Tworp Tower\n", "90d"),
        ],
    },
];

interface Trashed {
    /** where it was in its place */
    path: string;
    from: Made["from"] | { folder: Made[] };
    deleted: string;
}

export const TRASH: Partial<Record<keyof typeof FILES, Trashed[]>> = {
    pictures: [
        { path: "Trips/Harbor at dusk.jpg", from: { art: "Harbor at dusk.jpg" }, deleted: "3h 21m" },
        { path: "Screenshots/Screenshot 2026-11-28 at 14.02.11.png", from: { bytes: 403_000 }, deleted: "9d" },
        { path: "Wallpapers/Blue hour.jpg", from: { art: "Blue hour.jpg" }, deleted: "24d" },
    ],
    documents: [
        { path: "Budget 2025.xlsx", from: { bytes: 77_000 }, deleted: "8d 2h" },
        { path: "Lease agreement (draft).pdf", from: { bytes: 2_100_000 }, deleted: "12d" },
        { path: "Notes (copy).md", from: { text: NOTES }, deleted: "18d" },
    ],
    drive: [
        {
            path: "Projects/Old logo drafts",
            from: { folder: [sized("Logo sketch 1.png", 9 * MB, "40d"), sized("Logo sketch 2.png", 11 * MB, "40d"), sized("Logo final (not).png", 26 * MB, "39d")] },
            deleted: "1d 3h",
        },
        { path: "Videos/VID_20261102_181544.mp4", from: { bytes: 273 * MB }, deleted: "15d" },
        { path: "Videos/Rough cut v1.mov", from: { bytes: 1_840 * MB }, deleted: "29d" },
    ],
};

/** the files opened lately, the last first */
export const RECENTS: { place: keyof typeof FILES; path: string; at: string }[] = [
    { place: "pictures", path: "Trips/Sunset over the ridge.jpg", at: "42m" },
    { place: "documents", path: "Notes.md", at: "1h 20m" },
    { place: "pictures", path: "Trips/Palm beach.jpg", at: "2h 31m" },
    { place: "pictures", path: "Trips/Northern lights.jpg", at: "4h 5m" },
    { place: "documents", path: "Budget 2026.csv", at: "1d 2h" },
    { place: "drive", path: "Projects/Cabin plans.pdf", at: "2d 4h" },
    { place: "documents", path: "Packing list.md", at: "8d 3h" },
];

/** the starred ones, the last starred first */
export const STARRED: { place: keyof typeof FILES; path: string }[] = [
    { place: "pictures", path: "Trips/Northern lights.jpg" },
    { place: "documents", path: "Packing list.md" },
    { place: "pictures", path: "Trips" },
    { place: "pictures", path: "Trips/Mirror lake.jpg" },
    { place: "documents", path: "Budget 2026.csv" },
    { place: "drive", path: "Projects" },
];

export function make(root: string, made: Made): void {
    const full = path.join(root, made.path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if ("art" in made.from) fs.copyFileSync(path.join(ART, made.from.art), full);
    else if ("text" in made.from) fs.writeFileSync(full, made.from.text);
    else {
        fs.writeFileSync(full, "");
        fs.truncateSync(full, made.from.bytes);
    }
    const at = new Date(ago(made.changed));
    fs.utimesSync(full, at, at);
}

/** Trips is backed up every night, and was once by hand before a trip */
export const TRIPS_BACKED_UP = {
    id: "a3f09c2e71d4b856",
    folder: "Trips",
    nightly: Array.from({ length: 9 }, (_, day) => `${day}d 10h 30m`),
    byHand: "5d 3h 12m",
};

/**
 * Trips as it was at a moment: the photos taken by then, Harbor at dusk
 * until it was deleted, and Sunset over the ridge as it was before it was
 * touched up.
 */
export function writeTripsAsOf(dir: string, at: number): void {
    const inTrips = (made: Made) => ({ ...made, path: made.path.slice(TRIPS_BACKED_UP.folder.length + 1) });
    for (const made of FILES.pictures) {
        if (!made.path.startsWith(`${TRIPS_BACKED_UP.folder}/`)) continue;
        // taken days before it was touched up
        const then = made.path.endsWith("/Sunset over the ridge.jpg") && ago(made.changed) > at ? { ...made, changed: "6d 2h" } : made;
        if (ago(then.changed) <= at) make(dir, inTrips(then));
    }
    if (at >= ago("6d 4h")) make(dir, { path: "Harbor at dusk.jpg", from: { art: "Harbor at dusk.jpg" }, changed: "6d 4h" });
}

/** writes the files of every place, and what each one's trash holds */
export function writePlaces(roots: Record<keyof typeof FILES, string>): void {
    for (const [place, files] of Object.entries(FILES) as [keyof typeof FILES, Made[]][]) {
        for (const made of files) make(roots[place], made);
        for (const trashed of TRASH[place] ?? []) {
            // as the trash keeps one (lib/trash.ts): a folder of its own, named by 16 hex digits, beside a note of where it was
            const id = createHash("sha256").update(`${place}/${trashed.path}`).digest("hex").slice(0, 16);
            const dir = path.join(roots[place], ".paperboard-trash", id);
            const name = path.basename(trashed.path);
            if ("folder" in trashed.from) {
                for (const one of trashed.from.folder) make(path.join(dir, "item", name), one);
            } else {
                make(path.join(dir, "item"), { path: name, from: trashed.from, changed: trashed.deleted });
            }
            fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify({ path: trashed.path, deleted: ago(trashed.deleted) }));
        }
    }
}
