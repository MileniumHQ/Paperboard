// The names in a zip, read from its central directory at the end of the file
// and nothing else: no entry is unpacked, so a preview costs a few kilobytes
// however large the archive is. Zip64 archives (over 4 GB, or over 65,535
// entries) are read too.

import { ARCHIVE_LISTING_ENTRIES, type ArchiveEntry, type ArchiveListing } from "./types";

// the most of the central directory read: ~1000 entries of any real name length fit with room to spare
const DIRECTORY_READ_BYTES = 4 * 1024 * 1024;
const END_RECORD = 22;
const MAX_COMMENT = 0xffff;

const SIG_END = 0x06054b50;
const SIG_END64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const SIG_ENTRY = 0x02014b50;

const view = async (blob: Blob, start: number, end: number) => new DataView(await blob.slice(start, end).arrayBuffer());

// a 64-bit field is only trusted while a page can hold it as a number
function safe(value: bigint, what: string): number {
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`isn't a zip it can read: its ${what} is out of range`);
    return Number(value);
}

/** Lists the entries of the zip in `blob`; rejects with the reason when it isn't one. */
export async function listZip(blob: Blob): Promise<ArchiveListing> {
    if (blob.size < END_RECORD) throw new Error("isn't a zip: it's too short");
    const tailStart = Math.max(0, blob.size - END_RECORD - MAX_COMMENT);
    const tail = await view(blob, tailStart, blob.size);
    let end = -1;
    for (let at = tail.byteLength - END_RECORD; at >= 0; at--) {
        // the end record's comment must run exactly to the end of the file
        if (tail.getUint32(at, true) === SIG_END && at + END_RECORD + tail.getUint16(at + 20, true) === tail.byteLength) {
            end = at;
            break;
        }
    }
    if (end < 0) throw new Error("isn't a zip, or is cut short: it has no end record");
    let total = tail.getUint16(end + 10, true);
    let directorySize = tail.getUint32(end + 12, true);
    let directoryAt = tail.getUint32(end + 16, true);
    if (total === 0xffff || directorySize === 0xffffffff || directoryAt === 0xffffffff) {
        const locatorAt = tailStart + end - 20;
        if (locatorAt < 0) throw new Error("isn't a zip it can read: its zip64 end record is missing");
        const locator = await view(blob, locatorAt, locatorAt + 20);
        if (locator.getUint32(0, true) !== SIG_LOCATOR64) throw new Error("isn't a zip it can read: its zip64 end record is missing");
        const at = safe(locator.getBigUint64(8, true), "zip64 end record");
        const record = await view(blob, at, at + 56);
        if (record.byteLength < 56 || record.getUint32(0, true) !== SIG_END64) throw new Error("isn't a zip it can read: its zip64 end record is damaged");
        total = safe(record.getBigUint64(32, true), "entry count");
        directorySize = safe(record.getBigUint64(40, true), "directory size");
        directoryAt = safe(record.getBigUint64(48, true), "directory offset");
    }
    if (directoryAt + directorySize > blob.size) throw new Error("isn't a zip it can read: its directory runs past the end of the file");
    const directory = await view(blob, directoryAt, directoryAt + Math.min(directorySize, DIRECTORY_READ_BYTES));
    const bytes = new Uint8Array(directory.buffer);
    const entries: ArchiveEntry[] = [];
    let at = 0;
    while (entries.length < Math.min(total, ARCHIVE_LISTING_ENTRIES) && at + 46 <= directory.byteLength) {
        if (directory.getUint32(at, true) !== SIG_ENTRY) throw new Error("isn't a zip it can read: its directory is damaged");
        const flags = directory.getUint16(at + 8, true);
        const time = directory.getUint16(at + 12, true);
        const day = directory.getUint16(at + 14, true);
        let size = directory.getUint32(at + 24, true);
        const nameLength = directory.getUint16(at + 28, true);
        const extraLength = directory.getUint16(at + 30, true);
        const commentLength = directory.getUint16(at + 32, true);
        const next = at + 46 + nameLength + extraLength + commentLength;
        if (next > directory.byteLength) break;
        if (size === 0xffffffff) {
            // the zip64 field holds, in this order, the sizes and offset that didn't fit; the size comes first
            for (let extra = at + 46 + nameLength; extra + 4 <= at + 46 + nameLength + extraLength; ) {
                const id = directory.getUint16(extra, true);
                const length = directory.getUint16(extra + 2, true);
                if (id === 0x0001 && length >= 8) size = safe(directory.getBigUint64(extra + 4, true), "entry size");
                extra += 4 + length;
            }
        }
        // names are UTF-8 when the archive says so; otherwise they were written in a legacy code page, of which Latin-1 is the closest a page reads
        const name = new TextDecoder(flags & 0x800 ? "utf-8" : "windows-1252").decode(bytes.subarray(at + 46, at + 46 + nameLength));
        const modified = new Date(((day >> 9) & 0x7f) + 1980, ((day >> 5) & 0xf) - 1, day & 0x1f, (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2);
        entries.push({ name, folder: name.endsWith("/"), size, modified: day === 0 || Number.isNaN(modified.getTime()) ? null : modified, encrypted: (flags & 1) === 1 });
        at = next;
    }
    return { entries, total };
}
