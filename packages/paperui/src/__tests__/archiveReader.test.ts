// @vitest-environment node
// The unpackers run on streams and Blob.stream(), which jsdom has not: these
// run on Node's own, as a browser's would.
import { afterEach, describe, expect, test, vi } from "vitest";
import { archiveFolders } from "../components/PaperPreview/viewers/archive/folders";
import { readArchive } from "../components/PaperPreview/viewers/archive/read";
import { ARCHIVE_LISTING_ENTRIES, type ArchiveListing } from "../components/PaperPreview/viewers/archive/types";
import { listZip } from "../components/PaperPreview/viewers/archive/zip";
import { archive } from "./helpers/archives";
import { buildZip, type ZipFileSpec } from "./helpers/zipBuilder";

/** An error whose cause, for whoever debugs it, says `why`; its message is the preview's own sentence. */
const because = (why: string) => ({ cause: expect.stringContaining(why) });

const zip = (entries: ZipFileSpec[], comment?: string) => new Blob([buildZip(entries, comment)]);

afterEach(() => vi.unstubAllGlobals());

/** Reads `blob` the way a preview does, from a blob address. */
async function read(blob: Blob): Promise<ArchiveListing> {
    vi.stubGlobal("fetch", async () => ({ ok: true, blob: async () => blob }));
    return readArchive("blob:archive", new AbortController().signal);
}

describe("listing a zip", () => {
    test("reads the entries from the directory, folders apart from files", async () => {
        const listing = await listZip(zip([{ name: "docs/" }, { name: "docs/readme.txt", data: "hello" }, { name: "naïve ✓.txt" }], "made here"));
        expect(listing.total).toBe(3);
        expect(listing.entries.map((e) => [e.name, e.folder, e.size])).toEqual([
            ["docs/", true, 0],
            ["docs/readme.txt", false, 5],
            ["naïve ✓.txt", false, 0],
        ]);
        expect(listing.entries[1].modified).toEqual(new Date(2024, 2, 9, 13, 30, 0));
    });

    test("reads legacy-coded names, and caps a long listing while counting all of it", async () => {
        expect((await listZip(zip([{ name: "café.txt", utf8: false }]))).entries[0].name).toBe("café.txt");
        const many = await listZip(zip(Array.from({ length: ARCHIVE_LISTING_ENTRIES + 5 }, (_, i) => ({ name: `f${i}` }))));
        expect(many.entries).toHaveLength(ARCHIVE_LISTING_ENTRIES);
        expect(many.total).toBe(ARCHIVE_LISTING_ENTRIES + 5);
    });

    test("rejects what isn't a zip, saying why", async () => {
        await expect(listZip(new Blob(["tiny"]))).rejects.toMatchObject(because("too short"));
        await expect(listZip(new Blob([new Uint8Array(100)]))).rejects.toMatchObject(because("no end record"));
        const bytes = buildZip([{ name: "a.txt", data: "x" }]);
        await expect(listZip(new Blob([bytes.slice(0, bytes.length - 4)]))).rejects.toMatchObject(because("no end record"));
    });
});

describe("an archive's folders", () => {
    test("hold what is inside them, with the folders an entry sits in made when the archive has none", async () => {
        const folders = archiveFolders(await listZip(zip([{ name: "docs/" }, { name: "docs/readme.txt", data: "hello" }, { name: "src/assets/logo.bin" }, { name: "top.txt" }])));
        const names = (path: string) => folders.get(path)?.map((e) => `${e.kind}:${e.name}`);
        expect(names("")).toEqual(["folder:docs", "folder:src", "file:top.txt"]);
        expect(names("docs")).toEqual(["file:readme.txt"]);
        expect(names("src")).toEqual(["folder:assets"]);
        expect(names("src/assets")).toEqual(["file:logo.bin"]);
        expect(folders.get("")!.find((e) => e.name === "src")).toMatchObject({ path: "src", count: 1 });
        expect(folders.get("docs")![0]).toMatchObject({ path: "docs/readme.txt", size: 5 });
    });

    test("ignore the slashes and dots in an entry's name that lead nowhere", async () => {
        const folders = archiveFolders(await listZip(zip([{ name: "./a//b.txt" }, { name: "/" }])));
        expect(folders.get("a")!.map((e) => e.path)).toEqual(["a/b.txt"]);
    });
});

// what every archive of the test files lists, however it is packed
const LONG = "a-very-long-directory-name-number-one/another-very-long-directory-name-number-two/yet-another-extremely-long-directory-name";
const FILES: [string, number][] = [
    ["README.md", 7],
    [`${LONG}/final-file.txt`, 10],
    ["docs/empty.txt", 0],
    ["docs/guide.txt", 2700],
    ["src/deep/nested/file.bin", 20],
    ["src/index.ts", 26],
    ["ünïcode ✓.txt", 13],
];
const BIG: [string, number] = ["big.txt", 164587];
const FOLDERS = ["docs", "emptydir", "src", "src/deep", "src/deep/nested", "a-very-long-directory-name-number-one", "a-very-long-directory-name-number-one/another-very-long-directory-name-number-two", LONG];

/** A listing's entries, named without the "./" tar puts first, and in a fixed order. */
const clean = (name: string) => name.replace(/^\.\//, "").replace(/\/$/, "");
const files = (listing: ArchiveListing) => listing.entries.filter((e) => !e.folder).map((e): [string, number] => [clean(e.name), e.size]).sort(([a], [b]) => a.localeCompare(b));
const folders = (listing: ArchiveListing) => listing.entries.filter((e) => e.folder && clean(e.name) !== "." && clean(e.name) !== "").map((e) => clean(e.name)).sort();
const sorted = (list: [string, number][]) => [...list].sort(([a], [b]) => a.localeCompare(b));

describe("listing a tar", () => {
    test("reads what tar's own formats say, long names and links included", async () => {
        for (const kind of ["gnu.tar", "pax.tar"] as const) {
            const listing = await read(archive(kind));
            // the symlink is listed with where it points, and no size of its own
            expect(files(listing).filter(([name]) => name !== "link"), kind).toEqual(sorted(FILES));
            expect(listing.entries.find((e) => e.name.endsWith("link"))).toMatchObject({ link: "README.md", size: 0 });
            expect(folders(listing), kind).toEqual(FOLDERS.sort());
            expect(listing.total).toBe(listing.entries.length);
            expect(listing.entries.find((e) => clean(e.name) === "README.md")!.modified).toEqual(new Date("2024-03-09T13:30:00Z"));
        }
    });

    test("is told by its bytes, not its name", async () => {
        expect(files(await read(archive("gnu.tar"))).length).toBeGreaterThan(5);
    });

    test("says it isn't one when its first header isn't, or when a later one is damaged", async () => {
        await expect(read(new Blob([new Uint8Array(2048).fill(7)]))).rejects.toThrow("isn't an archive a preview can read");
        const bytes = new Uint8Array(await archive("gnu.tar").arrayBuffer());
        // the checksum of the second entry's header holds a digit that can't be
        const damaged = new Uint8Array(bytes);
        damaged[512 + 150] = 0x39;
        await expect(read(new Blob([damaged]))).rejects.toMatchObject(because("a tar header's checksum is wrong"));
    });

    test("stops at a thousand entries and says there are more", async () => {
        const header = (name: string) => {
            const block = new Uint8Array(512);
            block.set(new TextEncoder().encode(name));
            block.set(new TextEncoder().encode("0000644\0"), 100);
            block.set(new TextEncoder().encode("00000000000\0"), 124);
            block.set(new TextEncoder().encode("00000000000\0"), 136);
            block.fill(0x20, 148, 156);
            block[156] = 0x30;
            const sum = block.reduce((n, b) => n + b, 0);
            block.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
            return block;
        };
        const many = new Uint8Array(512 * (ARCHIVE_LISTING_ENTRIES + 3));
        for (let i = 0; i < ARCHIVE_LISTING_ENTRIES + 2; i++) many.set(header(`f${i}`), i * 512);
        const listing = await read(new Blob([many]));
        expect(listing.entries).toHaveLength(ARCHIVE_LISTING_ENTRIES);
        expect(listing.total).toBeNull();
    });
});

describe("listing a compressed tar", () => {
    for (const [kind, label] of [["tar.gz", "gzip"], ["tar.xz", "xz, in several blocks"], ["tar.bz2", "bzip2, in several blocks"]] as const) {
        test(`reads one packed with ${label}`, async () => {
            const listing = await read(archive(kind));
            expect(files(listing).filter(([name]) => name !== "link")).toEqual(sorted([...FILES, BIG]));
            expect(folders(listing)).toEqual(FOLDERS.sort());
            expect(listing.total).toBe(listing.entries.length);
        });
    }

    test("says it is cut short when its compressed bytes end before it does", async () => {
        for (const kind of ["tar.gz", "tar.xz", "tar.bz2"] as const) {
            const bytes = new Uint8Array(await archive(kind).arrayBuffer());
            await expect(read(new Blob([bytes.slice(0, Math.floor(bytes.length / 2))])), kind).rejects.toThrow(/cut short|damaged/);
        }
    });

    test("says it is damaged when its bytes are", async () => {
        for (const kind of ["tar.xz", "tar.bz2"] as const) {
            const bytes = new Uint8Array(await archive(kind).arrayBuffer());
            for (let i = 100; i < bytes.length - 200; i += 997) bytes[i] ^= 0x5a;
            await expect(read(new Blob([bytes])), kind).rejects.toThrow();
        }
    });

    test("reads only as much as a preview holds, and says the rest is not counted", async () => {
        // a file of 70 MB of zeros, which gzip packs to almost nothing, then a second entry past what is read
        const header = (name: string, size: number) => {
            const block = new Uint8Array(512);
            block.set(new TextEncoder().encode(name));
            block.set(new TextEncoder().encode("0000644\0"), 100);
            block.set(new TextEncoder().encode(`${size.toString(8).padStart(11, "0")}\0`), 124);
            block.set(new TextEncoder().encode("00000000000\0"), 136);
            block.fill(0x20, 148, 156);
            block[156] = 0x30;
            const sum = block.reduce((n, b) => n + b, 0);
            block.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
            return block;
        };
        const size = 70 * 1024 * 1024;
        const tar = new Uint8Array(512 + size + 512 + 1024);
        tar.set(header("big.bin", size), 0);
        tar.set(header("after.txt", 0), 512 + size);
        const packed = await new Response(new Blob([tar]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
        const listing = await read(packed);
        expect(listing.entries.map((e) => [e.name, e.size])).toEqual([["big.bin", size]]);
        expect(listing.total).toBeNull();
    });
});

describe("listing a 7z", () => {
    for (const [kind, label] of [["tree.7z", "with a packed header"], ["plain-header.7z", "with a plain header"]] as const) {
        test(`reads one ${label}`, async () => {
            const listing = await read(archive(kind));
            expect(files(listing)).toEqual(sorted([...FILES, BIG, ["link", 7]]));
            expect(folders(listing)).toEqual(FOLDERS.sort());
            expect(listing.total).toBe(listing.entries.length);
            expect(listing.entries.find((e) => e.name === "README.md")!.modified).toEqual(new Date("2024-03-09T13:30:00Z"));
        });
    }

    test("marks the files whose contents are encrypted but not its folders", async () => {
        const listing = await read(archive("locked-files.7z"));
        expect(files(listing)).toEqual(sorted([...FILES, BIG, ["link", 7]]));
        expect(listing.entries.filter((e) => !e.folder && e.size > 0).every((e) => e.encrypted)).toBe(true);
        expect(listing.entries.filter((e) => e.folder).some((e) => e.encrypted)).toBe(false);
    });

    test("says so when even its list of files is encrypted", async () => {
        await expect(read(archive("locked.7z"))).rejects.toThrow("encrypted");
    });

    test("says it is cut short when the file ends before its header", async () => {
        const bytes = new Uint8Array(await archive("tree.7z").arrayBuffer());
        await expect(read(new Blob([bytes.slice(0, bytes.length - 20)]))).rejects.toMatchObject(because("cut short"));
    });
});
