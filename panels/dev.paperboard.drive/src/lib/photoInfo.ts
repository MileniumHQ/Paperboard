// What a photo's file says of itself, read from its first bytes: when it was
// taken, how it's turned, and how big it is. Only the parts that say so are
// read, so a folder of thousands is looked through in seconds.
//
// A date here is what the clock where it was taken showed, kept as if that
// were UTC: a photo from a trip stays on the day it was taken, wherever it's
// looked at.
import fs from "node:fs";

/** The photos Drive shows, by extension. */
const PHOTO = /\.(jpe?g|jfif|png|webp|heic|heif)$/i;
export const isPhotoName = (name: string) => PHOTO.test(name);

export interface PhotoInfo {
    /** when it was taken, when the file says */
    taken: number | null;
    /** in pixels, as it's looked at */
    width: number;
    height: number;
    /** how its pixels are turned, as EXIF numbers it; 1 is upright */
    orientation: number;
}

/** Reads `length` bytes from `at`, fewer at the file's end. */
type Read = (at: number, length: number) => Promise<Buffer>;

/** What a photo says of itself; null for a file that isn't the picture its name says. */
export async function readPhotoInfo(file: string): Promise<PhotoInfo | null> {
    const handle = await fs.promises.open(file, "r");
    try {
        const read: Read = async (at, length) => {
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, at);
            return buffer.subarray(0, bytesRead);
        };
        const start = await read(0, 16);
        if (start.length < 16) return null;
        if (start.readUInt16BE(0) === 0xffd8) return await jpeg(read);
        if (start.readUInt32BE(0) === 0x89504e47) return await png(read);
        if (start.toString("latin1", 0, 4) === "RIFF" && start.toString("latin1", 8, 12) === "WEBP") return await webp(read);
        if (start.toString("latin1", 4, 8) === "ftyp") return await heif(read);
        return null;
    } catch (err) {
        // a file cut short, or whose numbers lead nowhere, isn't a picture
        if (err instanceof RangeError) return null;
        throw err;
    } finally {
        await handle.close();
    }
}

/** A picture's size as it's looked at: one turned on its side is as wide as it was high. */
function info(width: number, height: number, exif: Exif | null): PhotoInfo | null {
    if (width === 0 || height === 0) return null;
    const orientation = exif?.orientation ?? 1;
    const onSide = orientation >= 5;
    return { taken: exif?.taken ?? null, width: onSide ? height : width, height: onSide ? width : height, orientation };
}

// ---------------------------------------------------------------- containers

/** the most parts looked through before a file is given up on */
const PARTS_MAX = 512;

async function jpeg(read: Read): Promise<PhotoInfo | null> {
    let exif: Exif | null = null;
    let at = 2;
    for (let i = 0; i < PARTS_MAX; i++) {
        const head = await read(at, 9);
        if (head.length < 9 || head[0] !== 0xff) return null;
        const marker = head[1]!;
        // a marker may be led by any number of fill bytes
        if (marker === 0xff) {
            at++;
            continue;
        }
        const length = head.readUInt16BE(2);
        // a start of frame: C0 to CF, but for the tables DHT, JPG and DAC
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return info(head.readUInt16BE(7), head.readUInt16BE(5), exif);
        if (marker === 0xe1 && exif === null) {
            const body = await read(at + 4, length - 2);
            if (body.toString("latin1", 0, 6) === "Exif\0\0") exif = readExif(body.subarray(6));
        }
        at += 2 + length;
    }
    return null;
}

async function png(read: Read): Promise<PhotoInfo | null> {
    const head = await read(16, 8);
    const width = head.readUInt32BE(0);
    const height = head.readUInt32BE(4);
    let at = 8;
    for (let i = 0; i < PARTS_MAX; i++) {
        const chunk = await read(at, 8);
        if (chunk.length < 8) break;
        const length = chunk.readUInt32BE(0);
        const type = chunk.toString("latin1", 4, 8);
        if (type === "eXIf") return info(width, height, readExif(await read(at + 8, Math.min(length, EXIF_MAX))));
        // what follows the picture is rarely there, and the picture is all of the file: it isn't walked
        if (type === "IDAT" || type === "IEND") break;
        at += 12 + length;
    }
    return info(width, height, null);
}

async function webp(read: Read): Promise<PhotoInfo | null> {
    let size: [number, number] | null = null;
    let at = 12;
    for (let i = 0; i < PARTS_MAX; i++) {
        const chunk = await read(at, 18);
        if (chunk.length < 8) break;
        const type = chunk.toString("latin1", 0, 4);
        const length = chunk.readUInt32LE(4);
        if (type === "VP8X") size = [chunk.readUIntLE(12, 3) + 1, chunk.readUIntLE(15, 3) + 1];
        else if (type === "VP8 " && !size) size = [chunk.length < 18 ? 0 : (await read(at + 14, 2)).readUInt16LE(0) & 0x3fff, (await read(at + 16, 2)).readUInt16LE(0) & 0x3fff];
        else if (type === "VP8L" && !size) {
            const bits = chunk.readUInt32LE(9);
            size = [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
        } else if (type === "EXIF" && size) {
            const body = await read(at + 8, Math.min(length, EXIF_MAX));
            return info(...size, readExif(body.toString("latin1", 0, 6) === "Exif\0\0" ? body.subarray(6) : body));
        }
        at += 8 + length + (length % 2);
    }
    return size && info(...size, null);
}

/** HEIF's list of what it holds, past which a file is given up on. */
const META_MAX = 4 * 1024 * 1024;

async function heif(read: Read): Promise<PhotoInfo | null> {
    let at = 0;
    for (let i = 0; i < PARTS_MAX; i++) {
        const head = await read(at, 16);
        if (head.length < 8) return null;
        let length = head.readUInt32BE(0);
        const type = head.toString("latin1", 4, 8);
        if (length === 1) length = Number(head.readBigUInt64BE(8));
        if (type === "meta") {
            if (length > META_MAX) return null;
            return heifMeta(read, await read(at + 12, length - 12));
        }
        if (length < 8) return null;
        at += length;
    }
    return null;
}

interface Box {
    type: string;
    body: Buffer;
}
function* boxes(data: Buffer): Generator<Box> {
    let at = 0;
    while (at + 8 <= data.length) {
        const length = data.readUInt32BE(at);
        if (length < 8) return;
        yield { type: data.toString("latin1", at + 4, at + 8), body: data.subarray(at + 8, at + length) };
        at += length;
    }
}

async function heifMeta(read: Read, meta: Buffer): Promise<PhotoInfo | null> {
    let exifItem: number | null = null;
    let iloc: Buffer | null = null;
    let [width, height] = [0, 0];
    let turned = 0;
    for (const { type, body } of boxes(meta)) {
        if (type === "iloc") iloc = body;
        else if (type === "iinf") {
            // each item's id is as wide as its box's version says
            for (const item of boxes(body.subarray(body[0] === 0 ? 6 : 8))) {
                if (item.type !== "infe" || item.body[0]! < 2) continue;
                const wide = item.body[0] === 3;
                const id = wide ? item.body.readUInt32BE(4) : item.body.readUInt16BE(4);
                if (item.body.toString("latin1", wide ? 10 : 8, wide ? 14 : 12) === "Exif") exifItem = id;
            }
        } else if (type === "iprp") {
            for (const container of boxes(body)) {
                if (container.type !== "ipco") continue;
                for (const property of boxes(container.body)) {
                    // the whole picture is bigger than its tiles and its own thumbnail
                    if (property.type === "ispe" && property.body.readUInt32BE(4) * property.body.readUInt32BE(8) > width * height) [width, height] = [property.body.readUInt32BE(4), property.body.readUInt32BE(8)];
                    else if (property.type === "irot") turned = property.body[0]! & 3;
                }
            }
        }
    }
    const where = exifItem !== null && iloc ? itemAt(iloc, exifItem) : null;
    let exif: Exif | null = null;
    if (where) {
        const data = await read(where.at, Math.min(where.length, EXIF_MAX));
        // it begins with how far the TIFF header is from there
        exif = readExif(data.subarray(4 + data.readUInt32BE(0)));
    }
    if (turned % 2 === 1) [width, height] = [height, width];
    // the decoder turns a HEIF by its own properties: its EXIF's turn is only a copy
    return info(width, height, { taken: exif?.taken ?? null, orientation: 1 });
}

/** Where an item of a HEIF is in the file. */
function itemAt(iloc: Buffer, wanted: number): { at: number; length: number } | null {
    const version = iloc[0]!;
    const offsetSize = iloc[4]! >> 4;
    const lengthSize = iloc[4]! & 15;
    const baseSize = iloc[5]! >> 4;
    const indexSize = version === 0 ? 0 : iloc[5]! & 15;
    let at = 6;
    const take = (size: number) => {
        const value = size === 0 ? 0 : size === 8 ? Number(iloc.readBigUInt64BE(at)) : iloc.readUIntBE(at, size);
        at += size;
        return value;
    };
    const count = take(version < 2 ? 2 : 4);
    for (let i = 0; i < count; i++) {
        const id = take(version < 2 ? 2 : 4);
        const method = version === 0 ? 0 : take(2) & 15;
        at += 2;
        const base = take(baseSize);
        const extents = take(2);
        let first: { at: number; length: number } | null = null;
        for (let j = 0; j < extents; j++) {
            take(indexSize);
            const offset = take(offsetSize);
            const length = take(lengthSize);
            first ??= { at: base + offset, length };
        }
        // one kept inside the list itself isn't at a place in the file
        if (id === wanted) return method === 0 ? first : null;
    }
    return null;
}

// ---------------------------------------------------------------- EXIF

interface Exif {
    taken: number | null;
    orientation: number;
}
/** more than any camera writes: a maker's notes and a thumbnail fit well inside */
const EXIF_MAX = 256 * 1024;
const ORIENTATION = 0x0112;
const EXIF_IFD = 0x8769;
const DATE_ORIGINAL = 0x9003;
const DATE_DIGITIZED = 0x9004;

/** Reads a TIFF header and what it leads to. */
function readExif(tiff: Buffer): Exif | null {
    const order = tiff.toString("latin1", 0, 2);
    if (order !== "II" && order !== "MM") return null;
    const little = order === "II";
    const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const u32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
    /** where each tag's value field is, by tag */
    const tags = (ifd: number) => {
        const found = new Map<number, number>();
        const count = u16(ifd);
        for (let i = 0; i < count; i++) {
            const at = ifd + 2 + i * 12;
            found.set(u16(at), at + 8);
        }
        return found;
    };
    try {
        const main = tags(u32(4));
        const turned = main.has(ORIENTATION) ? u16(main.get(ORIENTATION)!) : 1;
        let taken: number | null = null;
        if (main.has(EXIF_IFD)) {
            const more = tags(u32(main.get(EXIF_IFD)!));
            const date = more.get(DATE_ORIGINAL) ?? more.get(DATE_DIGITIZED);
            if (date !== undefined) taken = clockTime(tiff.toString("latin1", u32(date), u32(date) + 19));
        }
        return { taken, orientation: turned >= 1 && turned <= 8 ? turned : 1 };
    } catch (err) {
        // quiet: EXIF that leads outside itself says nothing; the picture is still one
        if (err instanceof RangeError) return null;
        throw err;
    }
}

/** "2024:07:19 18:04:55", as EXIF writes it; null for a camera whose clock was never set. */
function clockTime(text: string): number | null {
    const found = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text);
    return found && dateOf(found.slice(1).map(Number));
}

function dateOf([year, month, day, hour = 0, minute = 0, second = 0]: number[]): number | null {
    const at = Date.UTC(year!, month! - 1, day!, hour, minute, second);
    const made = new Date(at);
    // a month 13 or a day 0 rolls over into another date
    return year! >= 1826 && made.getUTCMonth() === month! - 1 && made.getUTCDate() === day ? at : null;
}

// IMG_20240719_180455.jpg, PXL_20240719_180455123.jpg (with milliseconds),
// Screenshot 2024-07-19 at 18.04.55.png, IMG-20240719-WA0003.jpg
const NAMED = /(?<!\d)((?:19|20)\d\d)([-_.]?)(\d\d)\2(\d\d)(?:(?:[-_ T]| at )(\d\d)[-_.:]?(\d\d)[-_.:]?(\d\d)(?:\d{3})?)?(?!\d)/;

/** The date in a photo's name, as phones and screenshots write it: many apps strip what the file itself says. */
export function dateInName(name: string): number | null {
    const found = NAMED.exec(name);
    if (!found) return null;
    const [, year, , month, day, hour, minute, second] = found;
    const time = [hour, minute, second].map((part) => (part === undefined ? 0 : Number(part)));
    return dateOf([Number(year), Number(month), Number(day), ...(time[0]! < 24 && time[1]! < 60 && time[2]! < 60 ? time : [])]);
}

/** A moment, as a clock on this computer's wall showed it. */
export const wallClock = (ms: number) => ms - new Date(ms).getTimezoneOffset() * 60_000;
