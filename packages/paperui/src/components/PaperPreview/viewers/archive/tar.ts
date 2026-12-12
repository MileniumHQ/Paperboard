// The entries of a tar archive, read header by header. Each entry is a
// 512-byte header and its data, padded to 512; a plain tar is read by
// skipping over the data, so only the headers are ever fetched.

import { ARCHIVE_LISTING_ENTRIES, type ArchiveEntry, type ArchiveListing } from "./types";
import { damaged, unreadable } from "./errors";

const BLOCK = 512;

/** Bytes `start` to `start + length` of the (unpacked) tar; fewer where it ends. */
export type TarReader = (start: number, length: number) => Promise<Uint8Array>;

const text = new TextDecoder("utf-8");

const isZero = (block: Uint8Array) => block.every((byte) => byte === 0);

/** A text field: up to its first NUL. */
function field(block: Uint8Array, start: number, length: number): string {
    let end = start;
    while (end < start + length && block[end] !== 0) end++;
    return text.decode(block.subarray(start, end));
}

/** A number field: octal text, or for a big value base-256 with the top bit set. */
function number(block: Uint8Array, start: number, length: number): number {
    if (block[start] & 0x80) {
        let value = block[start] & 0x7f;
        for (let i = 1; i < length; i++) value = value * 256 + block[start + i];
        return value;
    }
    const digits = field(block, start, length).trim();
    if (digits === "") return 0;
    if (!/^[0-7]+$/.test(digits)) throw unreadable("a tar header has a number that isn't octal");
    return parseInt(digits, 8);
}

/** Whether `block` is a tar header: its checksum, the sum of its bytes with the checksum field read as spaces, is the one it holds. */
export function isTarHeader(block: Uint8Array): boolean {
    if (block.length < BLOCK) return false;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : block[i];
    const stored = field(block, 148, 8).trim();
    return /^[0-7]+$/.test(stored) && parseInt(stored, 8) === sum;
}

/** The records of a pax extended header: "length key=value\n" each. */
function pax(data: Uint8Array): Map<string, string> {
    const records = new Map<string, string>();
    let at = 0;
    while (at < data.length) {
        let space = at;
        while (space < data.length && data[space] !== 0x20) space++;
        const length = parseInt(text.decode(data.subarray(at, space)), 10);
        if (!Number.isFinite(length) || length <= space - at + 1 || at + length > data.length) break;
        const record = text.decode(data.subarray(space + 1, at + length - 1));
        const equals = record.indexOf("=");
        if (equals > 0) records.set(record.slice(0, equals), record.slice(equals + 1));
        at += length;
    }
    return records;
}

/**
 * Lists the tar `read` gives. `cut` tells whether the bytes `read` has are
 * only the start of what there is: then an archive that stops short is cut,
 * not over, and more may follow.
 */
export async function listTar(read: TarReader, cut: () => boolean): Promise<ArchiveListing> {
    const entries: ArchiveEntry[] = [];
    let offset = 0;
    // what a pax or GNU header said about the entry after it
    let longName: string | undefined;
    let longLink: string | undefined;
    let extended = new Map<string, string>();
    let global = new Map<string, string>();
    for (;;) {
        const block = await read(offset, BLOCK);
        if (block.length < BLOCK || isZero(block)) {
            // ends with zero blocks, or just ends; but a cap that cut the bytes means there was more
            return { entries, total: cut() && block.length < BLOCK ? null : entries.length };
        }
        if (!isTarHeader(block)) throw entries.length === 0 ? unreadable("its first block isn't a tar header") : damaged("a tar header's checksum is wrong");
        if (entries.length >= ARCHIVE_LISTING_ENTRIES) return { entries, total: null };
        const type = String.fromCharCode(block[156] || 0x30);
        let size = number(block, 124, 12);
        const dataStart = offset + BLOCK;
        const next = dataStart + Math.ceil(size / BLOCK) * BLOCK;
        if (type === "x" || type === "g" || type === "L" || type === "K") {
            const data = await read(dataStart, size);
            if (data.length < size) return { entries, total: cut() ? null : entries.length };
            if (type === "x") extended = pax(data);
            else if (type === "g") global = new Map([...global, ...pax(data)]);
            else if (type === "L") longName = field(data, 0, data.length);
            else longLink = field(data, 0, data.length);
            offset = next;
            continue;
        }
        const header = new Map([...global, ...extended]);
        let name = longName ?? header.get("path");
        if (name === undefined) {
            name = field(block, 0, 100);
            const prefix = field(block, 345, 155);
            if (prefix && field(block, 257, 5) === "ustar") name = `${prefix}/${name}`;
        }
        const link = longLink ?? header.get("linkpath") ?? (type === "1" || type === "2" ? field(block, 157, 100) : undefined);
        const paxSize = header.get("size");
        if (paxSize !== undefined && /^\d+$/.test(paxSize)) size = Number(paxSize);
        const paxTime = header.get("mtime");
        const seconds = paxTime !== undefined && Number.isFinite(Number(paxTime)) ? Number(paxTime) : number(block, 136, 12);
        const folder = type === "5" || name.endsWith("/");
        entries.push({
            name,
            folder,
            // only a regular file holds data; a link or a device names something else
            size: folder || (type >= "1" && type <= "6") ? 0 : size,
            modified: seconds > 0 ? new Date(seconds * 1000) : null,
            encrypted: false,
            link,
        });
        longName = longLink = undefined;
        extended = new Map();
        // a link, a folder or a device carries no data, whatever its size field says
        offset = type >= "1" && type <= "6" ? dataStart : dataStart + Math.ceil(size / BLOCK) * BLOCK;
    }
}
