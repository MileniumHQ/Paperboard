// Photos: what a file says of when it was taken and how it's turned, the
// small pictures drawn of it, what a look through the places finds, and the
// albums, which keep a computer's photos through moves and the trash.
import { describe, expect, onTestFinished, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { initPhoton, PhotonImage } from "@cf-wasm/photon/others";
import { wallClock, type AlbumInfo } from "../src/lib/contract";
import { Albums } from "../src/lib/albums";
import { following } from "../src/lib/following";
import { dateInName, kindsOf, readPhotoInfo } from "../src/lib/photoInfo";
import { Photos } from "../src/lib/photos";
import { Tiles, type Pictures } from "../src/lib/pictures";
import { Thread } from "../src/lib/thread";
import { openDrive } from "./helpers/drive";

/** 128×64, red on the left and blue on the right, taken 2024-07-19 18:04:55. */
const HEIC = Buffer.from("AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAZRtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABuAABAAAAAAAAACgAAgAAAAAB4AABAAAAAAAAAFAAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAAA5waXRtAAAAAAABAAAA02lwcnAAAAC0aXBjbwAAAHVodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQAoQgEBA3AAAAMAkAAAAwAAAwAeoBAgQWW6kkprmwIAAAMAMgAAAwACEGIAAQAHRAHBcrAiQAAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAACAAAAAQAAAABBwaXhpAAAAAAMICAgAAAAXaXBtYQAAAAAAAAABAAEEgQIDBAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAAgG1kYXQAAAAkKAGvGYD3fIU3//ihh/5rWv+uwV4rWu//3Ha1+ts1/4a4UayYAAAAAElJKgAIAAAAAgASAQMAAQAAAAEAAABphwQAAQAAACYAAAAAAAAAAQADkAIAFAAAADgAAAAAAAAAMjAyNDowNzoxOSAxODowNDo1NQA=", "base64");
const TAKEN = Date.UTC(2024, 6, 19, 18, 4, 55);
/** what a file that says nothing more says */
const PLAIN = { at: null, camera: null, kinds: [] };

type Color = [number, number, number, number?];
const RED: Color = [255, 0, 0];
const BLUE: Color = [0, 0, 255];

/** A PNG whose pixels are what `at` gives. */
function png(width: number, height: number, at: (x: number, y: number) => Color = () => RED): Buffer {
    const chunk = (type: string, body: Buffer) => {
        const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
        const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
        length.writeUInt32BE(body.length);
        sum.writeUInt32BE(crc32(named));
        return Buffer.concat([length, named, sum]);
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head.set([8, 6, 0, 0, 0], 8);
    const rows = Buffer.alloc(height * (1 + width * 4));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([...at(x, y).slice(0, 3), at(x, y)[3] ?? 255] as number[], y * (1 + width * 4) + 1 + x * 4);
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

type Tag = [id: number, value: number | string | [number, number][]];
/** EXIF as a camera writes it, in either byte order: numbers, texts and fractions, in three lists. */
function exif({ orientation = 1, taken = "", big = false, main = [], more = [], gps = [] }: { orientation?: number; taken?: string; big?: boolean; main?: Tag[]; more?: Tag[]; gps?: Tag[] }): Buffer {
    const tiff = Buffer.alloc(2048);
    const u16 = (value: number, at: number) => (big ? tiff.writeUInt16BE(value, at) : tiff.writeUInt16LE(value, at));
    const u32 = (value: number, at: number) => (big ? tiff.writeUInt32BE(value, at) : tiff.writeUInt32LE(value, at));
    let end = 1024;
    const list = (at: number, tags: Tag[]) => {
        u16(tags.length, at);
        tags.forEach(([id, value], i) => {
            const tag = at + 2 + i * 12;
            u16(id, tag);
            if (typeof value === "number") return void (u16(3, tag + 2), u32(1, tag + 4), u16(value, tag + 8));
            const isText = typeof value === "string";
            const [count, bytes] = isText ? [value.length + 1, value.length + 1] : [value.length, value.length * 8];
            u16(isText ? 2 : 5, tag + 2);
            u32(count, tag + 4);
            const to = bytes <= 4 ? tag + 8 : end;
            if (bytes > 4) (u32(end, tag + 8), (end += bytes));
            if (isText) tiff.write(value, to, "latin1");
            else value.forEach(([over, under], j) => (u32(over, to + j * 8), u32(under, to + j * 8 + 4)));
        });
    };
    tiff.write(big ? "MM" : "II", 0, "latin1");
    u16(42, 2);
    u32(8, 4);
    list(8, [[0x0112, orientation], [0x8769, 0], [0x8825, 0], ...main]);
    u32(256, 8 + 2 + 12 + 8);
    u32(640, 8 + 2 + 24 + 8);
    list(256, [[0x9003, taken], ...more]);
    list(640, gps);
    return tiff;
}

/** A JPEG with EXIF put in, after its first two bytes. */
function withExif(jpeg: Uint8Array, tiff: Buffer): Buffer {
    const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
    const head = Buffer.from([0xff, 0xe1, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

function openPictures(): Pictures {
    const pictures: Pictures = new Thread(new URL("../src/pictureWorker.ts", import.meta.url));
    onTestFinished(() => pictures.close());
    return pictures;
}

initPhoton.sync({ module: new WebAssembly.Module(fs.readFileSync(Bun.fileURLToPath(import.meta.resolve("@cf-wasm/photon/photon.wasm")))) });

/** The size of a JPEG, and what color each corner is, from the top left on by rows. */
function look(jpeg: Uint8Array) {
    const image = PhotonImage.new_from_byteslice(jpeg);
    const [width, height, pixels] = [image.get_width(), image.get_height(), image.get_raw_pixels()];
    image.free();
    const at = (x: number, y: number) => {
        const [r, g, b] = pixels.subarray((y * width + x) * 4);
        return r! > 200 && g! > 200 && b! > 200 ? "white" : r! > b! ? "red" : "blue";
    };
    return { size: `${width}x${height}`, corners: [at(2, 2), at(width - 3, 2), at(2, height - 3), at(width - 3, height - 3)].join(" ") };
}

describe("What a photo says of itself", () => {
    test("a camera's JPEG has its date and turn, in either byte order", async () => {
        const { put } = await openDrive();
        const plain = await openPictures().ask({ file: put("a.png", png(64, 32)), shape: "whole", edge: 64, orientation: 1 });
        const file = put("a.jpg", withExif(plain, exif({ orientation: 6, taken: "2024:07:19 18:04:55" })));
        expect(await readPhotoInfo(file)).toEqual({ taken: TAKEN, width: 32, height: 64, orientation: 6, ...PLAIN });
        put("a.jpg", withExif(plain, exif({ orientation: 3, taken: "2024:07:19 18:04:55", big: true })));
        expect(await readPhotoInfo(file)).toEqual({ taken: TAKEN, width: 64, height: 32, orientation: 3, ...PLAIN });
        // a camera whose clock was never set
        put("a.jpg", withExif(plain, exif({ taken: "0000:00:00 00:00:00" })));
        expect(await readPhotoInfo(file)).toEqual({ taken: null, width: 64, height: 32, orientation: 1, ...PLAIN });
    });

    test("a phone's HEIC has them too, and a PNG its size", async () => {
        const { put } = await openDrive();
        expect(await readPhotoInfo(put("a.heic", HEIC))).toEqual({ taken: TAKEN, width: 128, height: 64, orientation: 1, ...PLAIN });
        expect(await readPhotoInfo(put("a.png", png(5, 7)))).toEqual({ taken: null, width: 5, height: 7, orientation: 1, ...PLAIN });
    });

    test("a phone says where it was, what it is, and which of its ways it took the photo", async () => {
        const { put } = await openDrive();
        const plain = await openPictures().ask({ file: put("a.png", png(64, 32)), shape: "whole", edge: 64, orientation: 1 });
        const read = async (more: Parameters<typeof exif>[0]) => (await readPhotoInfo(put("a.jpg", withExif(plain, exif(more)))))!;
        const at = (ns: string, ew: string): Tag[] => [[1, ns], [2, [[33, 1], [51, 1], [3000, 100]]], [3, ew], [4, [[151, 1], [12, 1], [0, 1]]]];
        for (const big of [false, true]) {
            const sydney = await read({ big, main: [[0x010f, "Apple"], [0x0110, "iPhone 15 Pro"]], more: [[0xa401, 8], [0xa434, "iPhone 15 Pro front camera 2.69mm f/1.9"]], gps: at("S", "E") });
            expect(sydney.at!.latitude).toBeCloseTo(-33.8583, 3);
            expect(sydney.at!.longitude).toBeCloseTo(151.2, 3);
            expect(sydney).toMatchObject({ camera: "iPhone 15 Pro", kinds: ["selfie", "portrait"] });
        }
        expect((await read({ gps: at("N", "W") })).at!.longitude).toBeCloseTo(-151.2, 3);
        // a phone that didn't know where it was
        expect((await read({ gps: [[1, "N"], [2, [[0, 1], [0, 1], [0, 1]]], [3, "E"], [4, [[0, 1], [0, 1], [0, 1]]]] })).at).toBeNull();
        expect((await read({ gps: [[1, "N"], [2, [[0, 0], [0, 0], [0, 0]]], [3, "E"], [4, [[0, 0], [0, 0], [0, 0]]]] })).at).toBeNull();
        expect((await read({ main: [[0x010f, "samsung"], [0x0110, "SM-S918B"]] })).camera).toBe("samsung SM-S918B");
        expect((await read({ main: [[0x010f, "NIKON CORPORATION"], [0x0110, "NIKON Z 6"]] })).camera).toBe("NIKON Z 6");
        expect((await read({ more: [[0x9286, "ASCII\0\0\0Screenshot"]] })).kinds).toEqual(["screenshot"]);
    });

    test("a name, a folder and a shape say what kind of photo it is", () => {
        const kinds = (file: string, width = 4000, height = 3000) => kindsOf(file, { kinds: [], width, height }).join();
        expect(kinds("Pictures/Screenshots/one.png")).toBe("screenshot");
        expect(kinds("Screenshot_20240719-180455.png", 1080, 9000)).toBe("screenshot");
        expect(kinds("Capture d’écran 2024-07-19 à 18.04.55.png")).toBe("screenshot");
        expect(kinds("Captura de pantalla (3).png")).toBe("screenshot");
        expect(kinds("screenshotting tips.jpg")).toBe("");
        expect(kinds("PXL_20240719_180455123.PORTRAIT.jpg")).toBe("portrait");
        expect(kinds("PXL_20240719_180455123.PANO.jpg")).toBe("panorama");
        expect(kinds("a.jpg", 9000, 2500)).toBe("panorama");
        expect(kinds("a.jpg", 3840, 1620)).toBe("");
    });

    test("a file that isn't the picture its name says is none, wherever it's cut off", async () => {
        const { put } = await openDrive();
        expect(await readPhotoInfo(put("notes.jpg", "not a picture, but long enough to be one"))).toBeNull();
        expect(await readPhotoInfo(put("empty.jpg"))).toBeNull();
        for (let length = 0; length < HEIC.length; length += 7) await readPhotoInfo(put("cut.heic", HEIC.subarray(0, length)));
    });

    test("a name says when it was taken, as phones and screenshots write it", () => {
        expect(dateInName("IMG_20240719_180455.jpg")).toBe(TAKEN);
        expect(dateInName("PXL_20240719_180455123.jpg")).toBe(TAKEN);
        expect(dateInName("Screenshot 2024-07-19 at 18.04.55.png")).toBe(TAKEN);
        expect(dateInName("IMG-20240719-WA0003.jpg")).toBe(Date.UTC(2024, 6, 19));
        expect(dateInName("IMG_0412.jpg")).toBeNull();
        expect(dateInName("20241399.jpg")).toBeNull();
        expect(dateInName("invoice 1202407191.jpg")).toBeNull();
    });
});

describe("Small pictures", () => {
    test("a tile is the photo's middle, and one for the screen is all of it, both upright", async () => {
        const { put } = await openDrive();
        const pictures = openPictures();
        const file = put("a.png", png(1200, 600, (x) => (x < 600 ? RED : BLUE)));
        const drawn = async (shape: "square" | "whole", edge: number, orientation: number) => look(await pictures.ask({ file, shape, edge, orientation }));
        expect(await drawn("square", 100, 1)).toEqual({ size: "100x100", corners: "red blue red blue" });
        expect(await drawn("whole", 100, 1)).toEqual({ size: "100x50", corners: "red blue red blue" });
        // a small one isn't drawn bigger
        expect((await drawn("whole", 5000, 1)).size).toBe("1200x600");
        // a phone held upright: its pixels lie on their side
        expect(await drawn("whole", 100, 6)).toEqual({ size: "50x100", corners: "red red blue blue" });
        expect(await drawn("whole", 100, 8)).toEqual({ size: "50x100", corners: "blue blue red red" });
        expect(await drawn("whole", 100, 3)).toEqual({ size: "100x50", corners: "blue red blue red" });
        expect(await drawn("whole", 100, 2)).toEqual({ size: "100x50", corners: "blue red blue red" });
        expect(await drawn("whole", 100, 4)).toEqual({ size: "100x50", corners: "red blue red blue" });
        expect(await drawn("whole", 100, 5)).toEqual({ size: "50x100", corners: "red red blue blue" });
        expect(await drawn("whole", 100, 7)).toEqual({ size: "50x100", corners: "blue blue red red" });
    });

    test("a HEIC is drawn, and what's see-through is white", async () => {
        const { put } = await openDrive();
        const pictures = openPictures();
        expect(look(await pictures.ask({ file: put("a.heic", HEIC), shape: "whole", edge: 500, orientation: 1 }))).toEqual({ size: "128x64", corners: "red blue red blue" });
        expect(look(await pictures.ask({ file: put("a.png", png(20, 20, () => [0, 0, 0, 0])), shape: "square", edge: 20, orientation: 1 })).corners).toBe("white white white white");
    });

    test("one that can't be drawn says so, and the ones after it are drawn", async () => {
        const { put } = await openDrive();
        const pictures = openPictures();
        const good = put("good.png", png(20, 20));
        const answers = await Promise.allSettled([put("bad.jpg", "nothing of a picture"), good, put("cut.heic", HEIC.subarray(0, 420)), good].map((file) => pictures.ask({ file, shape: "square", edge: 20, orientation: 1 })));
        expect(answers.map(({ status }) => status)).toEqual(["rejected", "fulfilled", "rejected", "fulfilled"]);
    });

    test("a tile is drawn once, and goes with its photo", async () => {
        const { put, outside } = await openDrive();
        const pictures = openPictures();
        const tiles = new Tiles(path.join(outside, "tiles"), pictures);
        const full = put("a.png", png(20, 20));
        const of = { path: "a.png", size: 1, modified: 1 };
        const [first, second] = await Promise.all([tiles.get("drive", of, full, 1), tiles.get("drive", of, full, 1)]);
        expect(second).toBe(first!);
        // the one kept needs no photo
        fs.rmSync(full);
        expect(Buffer.from(await tiles.get("drive", of, full, 1)).equals(first!)).toBe(true);
        await tiles.sweep("drive", [of]);
        expect(await tiles.get("drive", of, full, 1)).toBeTruthy();
        await tiles.sweep("drive", [{ ...of, modified: 2 }]);
        await expect(tiles.get("drive", of, full, 1)).rejects.toThrow();
    });
});

describe("Looking for photos", () => {
    async function setup() {
        const t = await openDrive();
        let told = 0;
        const file = path.join(t.outside, "photos.json");
        const open = async () => {
            const photos = new Photos({ file, here: async () => [{ place: "drive", drive: t.drive }], onChange: () => told++, onLooked: async () => {} });
            await photos.open();
            return photos;
        };
        const photos = await open();
        const listed = async (of = photos) => (await of.list()).map((one) => one.path);
        return { ...t, photos, open, listed, told: () => told };
    }
    const PHOTO = png(400, 320);

    test("finds the photos of every folder, the last one taken first, and leaves out what isn't one", async () => {
        const { photos, put, listed, open } = await setup();
        put("IMG_20230101_120000.png", PHOTO);
        put("Trips/Rome/IMG_20240719_180455.png", PHOTO);
        const plain = put("scan.png", PHOTO);
        fs.utimesSync(plain, new Date(2020, 0, 2, 3, 4, 5), new Date(2020, 0, 2, 3, 4, 5));
        put("icon.png", png(64, 64));
        put("notes.txt", "hi");
        put("app/node_modules/pkg/logo.png", PHOTO);
        await photos.look();
        expect(await listed()).toEqual(["Trips/Rome/IMG_20240719_180455.png", "IMG_20230101_120000.png", "scan.png"]);
        expect((await photos.list()).at(-1)!.taken).toBe(wallClock(new Date(2020, 0, 2, 3, 4, 5).getTime()));
        // kept across a restart
        expect(await listed(await open())).toHaveLength(3);
    });

    test("a changed folder is looked at again: what came, what went, and what a moved folder held", async () => {
        const { photos, put, listed, root, told } = await setup();
        put("a/2024-01-01.png", PHOTO);
        put("a/deep/2024-01-02.png", PHOTO);
        await photos.look();
        fs.renameSync(path.join(root, "a"), path.join(root, "b"));
        put("2024-01-03.png", PHOTO);
        const before = told();
        await photos.changed("drive", [""]);
        expect(await listed()).toEqual(["2024-01-03.png", "b/deep/2024-01-02.png", "b/2024-01-01.png"]);
        expect(told()).toBe(before + 1);
        fs.rmSync(path.join(root, "b/deep/2024-01-02.png"));
        await photos.changed("drive", ["b/deep"]);
        expect(await listed()).toEqual(["2024-01-03.png", "b/2024-01-01.png"]);
        // nothing new says nothing
        await photos.changed("drive", ["", "b"]);
        expect(told()).toBe(before + 2);
    });
});

describe("Albums", () => {
    const album = (changed: number, more: Partial<AlbumInfo> = {}): AlbumInfo => ({ id: "one", name: "Rome", changed, deleted: false, ...more });
    async function setup() {
        const t = await openDrive();
        const albums = new Albums(t.outside);
        await albums.open();
        const paths = async () => (await albums.list()).flatMap(({ photos }) => photos.map(({ path }) => path));
        return { ...t, albums, paths, follows: following([{ marks: albums.photos, follow: async (change) => void (await change) }]) };
    }

    test("keep their photos as they move, and through the trash", async () => {
        const { albums, put, paths, drive, follows, outside } = await setup();
        put("Trips/a.jpg");
        put("b.jpg");
        await albums.add(album(1), "drive", ["Trips/a.jpg", "b.jpg"]);
        await drive.rename("Trips", "Rome");
        await follows.moved({ place: "drive", path: "Trips" }, { place: "drive", path: "Rome" });
        expect(await paths()).toEqual(["Rome/a.jpg", "b.jpg"]);
        const ids = await follows.toTrash("drive", drive, ["Rome"]);
        expect(await paths()).toEqual(["b.jpg"]);
        await follows.putBack("drive", drive, ids);
        await albums.remove("one", "drive", ["b.jpg"]);
        const again = new Albums(outside);
        await again.open();
        expect(await again.list()).toEqual([{ ...album(1), photos: [{ place: "drive", path: "Rome/a.jpg" }] }]);
    });

    test("the last change wins, and a deleted one stays deleted", async () => {
        const { albums, paths } = await setup();
        await albums.add(album(5, { name: "Rome 2024" }), "drive", ["a.jpg"]);
        expect(await albums.set(album(3, { name: "older" }))).toBe(false);
        expect((await albums.list())[0]!.name).toBe("Rome 2024");
        await albums.set(album(6, { deleted: true }));
        expect(await paths()).toEqual([]);
        // a page that hadn't heard yet
        await expect(albums.add(album(5), "drive", ["b.jpg"])).rejects.toThrow("Rome");
        expect(await paths()).toEqual([]);
    });
});
