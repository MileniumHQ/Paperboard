import * as nodeFs from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { createInflateRaw, inflateRawSync } from "node:zlib";
import { t } from "../lang";

// Reads zips by their central directory, at the end of the file: its list
// of names, a few small named files out of a jar, or each entry as a stream.
// The directory gives every entry's true size and place, so an entry's bytes
// are never searched for its end: a stored file whose bytes happen to look
// like a zip header reads as the bytes they are. Everything is capped, so a
// huge or hostile zip costs at most what the caller allows.

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_EXTRA = 0x0001;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const READ_CHUNK = 256 * 1024;
export const MAX_CENTRAL_DIRECTORY_BYTES = 8 * 1024 * 1024;
export const MAX_JAR_ENTRY_BYTES = 1024 * 1024;

async function readAt(handle: nodeFs.FileHandle, position: number, length: number, what: string): Promise<Buffer> {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    if (bytesRead !== length) throw new Error(t("service.zipEntries.endsEarly", { what }));
    return buffer;
}

/** One file in a zip's directory. */
export interface ZipEntry {
    name: string;
    method: number;
    compressed: number;
    uncompressed: number;
    localOffset: number;
}

/** How much of a zip's directory a caller reads before it refuses the zip. */
export interface ZipLimits {
    /** the directory's size in bytes */
    directoryBytes?: number;
    /** the number of entries, and what the refusal says */
    entries?: { most: number; refusal: string };
}

/** a 64-bit size or place, which a zip this side of 8 PB holds exactly */
function u64(buffer: Buffer, at: number, what: string): number {
    const value = buffer.readBigUInt64LE(at);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
    return Number(value);
}

/** where the directory is and how many entries it holds, from the end record or, in a zip64, the record it points to */
async function directoryPlace(handle: nodeFs.FileHandle, size: number, what: string): Promise<{ count: number; offset: number; length: number }> {
    if (size < EOCD_MIN) throw new Error(t("service.zipEntries.tooSmall", { what }));
    const tailLength = Math.min(size, EOCD_MIN + MAX_COMMENT);
    const tailStart = size - tailLength;
    const tail = await readAt(handle, tailStart, tailLength, what);
    let eocd = -1;
    for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
        if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error(t("service.zipEntries.noDirectory", { what }));
    const count = tail.readUInt16LE(eocd + 10);
    const length = tail.readUInt32LE(eocd + 12);
    const offset = tail.readUInt32LE(eocd + 16);
    if (count !== U16_MAX && length !== U32_MAX && offset !== U32_MAX) return { count, offset, length };
    // a zip64: the end record's fields are full, and the true ones are in the zip64 end record
    const locatorAt = tailStart + eocd - 20;
    if (locatorAt < 0) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
    const locator = await readAt(handle, locatorAt, 20, what);
    if (locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
    const recordAt = u64(locator, 8, what);
    if (recordAt + 56 > locatorAt) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
    const record = await readAt(handle, recordAt, 56, what);
    if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
    return { count: u64(record, 32, what), length: u64(record, 40, what), offset: u64(record, 48, what) };
}

/**
 * Every entry in the zip's directory, read from the end of the file; `what`
 * names the file in errors ("The jar"). A damaged or unsupported zip throws.
 */
async function zipDirectory(handle: nodeFs.FileHandle, what: string, limits: ZipLimits = {}): Promise<ZipEntry[]> {
    const { size } = await handle.stat();
    const place = await directoryPlace(handle, size, what);
    if (limits.entries && place.count > limits.entries.most) throw new Error(limits.entries.refusal);
    if (place.length > (limits.directoryBytes ?? MAX_CENTRAL_DIRECTORY_BYTES)) throw new Error(t("service.zipEntries.listTooLarge", { what }));
    if (place.offset + place.length > size) throw new Error(t("service.zipEntries.pointsPastEnd", { what }));
    const central = await readAt(handle, place.offset, place.length, what);

    const entries: ZipEntry[] = [];
    let at = 0;
    while (at + 46 <= central.length) {
        if (central.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
        const nameLength = central.readUInt16LE(at + 28);
        const extraLength = central.readUInt16LE(at + 30);
        const commentLength = central.readUInt16LE(at + 32);
        const extraStart = at + 46 + nameLength;
        if (extraStart + extraLength + commentLength > central.length) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
        const entry: ZipEntry = {
            name: central.toString("utf8", at + 46, extraStart),
            method: central.readUInt16LE(at + 10),
            compressed: central.readUInt32LE(at + 20),
            uncompressed: central.readUInt32LE(at + 24),
            localOffset: central.readUInt32LE(at + 42),
        };
        // a zip64 entry keeps each full field's true value in its extra field, in this order
        const full = (["uncompressed", "compressed", "localOffset"] as const).filter((field) => entry[field] === U32_MAX);
        if (full.length) {
            let extra = extraStart;
            while (extra + 4 <= extraStart + extraLength && central.readUInt16LE(extra) !== ZIP64_EXTRA) extra += 4 + central.readUInt16LE(extra + 2);
            if (extra + 4 + full.length * 8 > extraStart + extraLength) throw new Error(t("service.zipEntries.directoryDamaged", { what }));
            full.forEach((field, i) => { entry[field] = u64(central, extra + 4 + i * 8, what); });
        }
        entries.push(entry);
        if (limits.entries && entries.length > limits.entries.most) throw new Error(limits.entries.refusal);
        at = extraStart + extraLength + commentLength;
    }
    return entries;
}

/** The names of every file and folder in a zip, read from its directory alone; `what` names it in errors ("The save"). */
export async function readZipNames(zipPath: string, what: string, limits?: ZipLimits): Promise<string[]> {
    const handle = await nodeFs.open(zipPath, "r");
    try {
        return (await zipDirectory(handle, what, limits)).map((entry) => entry.name);
    } finally {
        await handle.close();
    }
}

/**
 * Hands each entry of a zip to `each`, in the directory's order, with a way
 * to read its bytes: `open` gives a stream of the entry unpacked, which fails
 * unless it is exactly the size the directory gives. Entries are read one at
 * a time, from the one open file.
 */
export async function forEachZipEntry(zipPath: string, what: string, each: (entry: ZipEntry, open: () => Readable) => Promise<void>, limits?: ZipLimits): Promise<void> {
    const handle = await nodeFs.open(zipPath, "r");
    try {
        for (const entry of await zipDirectory(handle, what, limits)) {
            const local = await readAt(handle, entry.localOffset, 30, what);
            if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error(t("service.zipEntries.entriesDamaged", { what }));
            const start = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
            await each(entry, () => {
                if (entry.method !== 0 && entry.method !== 8) throw new Error(t("service.zipEntries.compression", { name: entry.name }));
                const raw = Readable.from(slice(handle, start, entry.compressed, what));
                const unpacked = entry.method === 8 ? raw.pipe(createInflateRaw()) : raw;
                if (unpacked !== raw) raw.on("error", (err) => unpacked.destroy(err));
                let size = 0;
                const sized = new Transform({
                    transform(chunk: Buffer, _encoding, done) {
                        size += chunk.length;
                        done(size > entry.uncompressed ? new Error(t("service.zipEntries.entryTooLong", { name: entry.name })) : null, chunk);
                    },
                    flush(done) {
                        done(size < entry.uncompressed ? new Error(t("service.zipEntries.entryEndsEarly", { name: entry.name })) : null);
                    },
                });
                unpacked.on("error", (err) => sized.destroy(err));
                // a reader that stops early stops the file reads and the inflater behind it
                sized.on("close", () => {
                    unpacked.destroy();
                    raw.destroy();
                });
                return unpacked.pipe(sized);
            });
        }
    } finally {
        await handle.close();
    }
}

/** `length` bytes of the file from `start`, read a piece at a time */
async function* slice(handle: nodeFs.FileHandle, start: number, length: number, what: string): AsyncGenerator<Buffer> {
    for (let at = 0; at < length;) {
        const piece = await readAt(handle, start + at, Math.min(READ_CHUNK, length - at), what);
        at += piece.length;
        yield piece;
    }
}

/**
 * The text of each entry in `names` that the jar has (exact paths, e.g.
 * "plugin.yml" or "META-INF/mods.toml"). A damaged or unsupported jar
 * throws; a missing entry is simply absent from the result.
 */
export async function readJarEntries(jarPath: string, names: readonly string[]): Promise<Map<string, string>> {
    const wanted = new Set(names);
    const found = new Map<string, string>();
    const what = t("service.zipEntries.theJar");
    const handle = await nodeFs.open(jarPath, "r");
    try {
        for (const { name, method, compressed, uncompressed, localOffset } of await zipDirectory(handle, what)) {
            if (found.size === wanted.size) break;
            if (!wanted.has(name) || found.has(name)) continue;
            if (compressed > MAX_JAR_ENTRY_BYTES || uncompressed > MAX_JAR_ENTRY_BYTES) {
                throw new Error(t("service.zipEntries.jarEntryTooLarge", { name }));
            }

            const local = await readAt(handle, localOffset, 30, what);
            if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error(t("service.zipEntries.entriesDamaged", { what }));
            const dataOffset = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
            const data = await readAt(handle, dataOffset, compressed, what);
            let bytes: Buffer;
            if (method === 0) bytes = data;
            else if (method === 8) bytes = inflateRawSync(data, { maxOutputLength: MAX_JAR_ENTRY_BYTES });
            else throw new Error(t("service.zipEntries.jarCompression", { name }));
            found.set(name, bytes.toString("utf8"));
        }
        return found;
    } finally {
        await handle.close();
    }
}

/** how many classes are read to tell what Java a jar was built for */
const CLASSES_READ = 16;

/**
 * The newest Java class-file version among the jar's classes (52 is Java 8,
 * 65 Java 21: the Java version plus 44), or null for a jar with none. Classes
 * a multi-release jar keeps for newer Javas alone (META-INF/versions/) are
 * left out: an older Java never loads them. So is module-info.class, which
 * Java 8 libraries carry built for Java 9 and Java 8 ignores.
 */
export async function readJarClassVersion(jarPath: string): Promise<number | null> {
    const what = t("service.zipEntries.theJar");
    const handle = await nodeFs.open(jarPath, "r");
    try {
        const classes = (await zipDirectory(handle, what))
            .filter(({ name }) => name.endsWith(".class") && !name.startsWith("META-INF/") && !/(^|\/)module-info\.class$/.test(name))
            .slice(0, CLASSES_READ);
        let newest: number | null = null;
        for (const { name, method, compressed, uncompressed, localOffset } of classes) {
            if (compressed > MAX_JAR_ENTRY_BYTES || uncompressed > MAX_JAR_ENTRY_BYTES) continue;
            const local = await readAt(handle, localOffset, 30, what);
            if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error(t("service.zipEntries.entriesDamaged", { what }));
            const data = await readAt(handle, localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), compressed, what);
            let bytes: Buffer;
            if (method === 0) bytes = data;
            else if (method === 8) bytes = inflateRawSync(data, { maxOutputLength: MAX_JAR_ENTRY_BYTES });
            else throw new Error(t("service.zipEntries.jarCompression", { name }));
            if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0xcafebabe) throw new Error(t("service.zipEntries.notAClass", { name }));
            const major = bytes.readUInt16BE(6);
            newest = newest === null ? major : Math.max(newest, major);
        }
        return newest;
    } finally {
        await handle.close();
    }
}
