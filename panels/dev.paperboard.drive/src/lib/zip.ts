// A zip archive written to a file as its entries come, one at a time, so
// nothing is held in memory whole. Each entry's header is filled in once the
// entry is through, and archives and files over 4 GB use zip64's fields.

import fs from "node:fs";
import zlib from "node:zlib";
import { t } from "../lang";

const MAX32 = 0xffffffff;
/** how many bytes of headers wait to be written together */
const QUEUE_BYTES = 1024 * 1024;
const MAX16 = 0xffff;
/** a file this big may not fit the older fields once it's packed */
const BIG = 0xf000_0000;
const UTF8 = 0x0800;
const DEFLATED = 8;
const STORED = 0;

interface Entry {
    name: Buffer;
    time: number;
    date: number;
    method: number;
    crc: number;
    packed: number;
    size: number;
    offset: number;
    /** a Unix mode, as the system's own zip keeps */
    mode: number;
    folder: boolean;
}

function dosTime(ms: number): { time: number; date: number } {
    const d = new Date(ms);
    // what came before 1980 can't be said
    if (d.getFullYear() < 1980) return { time: 0, date: 0x21 };
    return {
        time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
        date: (Math.min(d.getFullYear() - 1980, 127) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
}

export class ZipWriter {
    private readonly entries: Entry[] = [];
    private at = 0;
    // headers that follow one another (a folder's, the central directory) wait here and go in one write
    private queued: Buffer[] = [];
    private queuedBytes = 0;
    private queuedAt = 0;

    private constructor(private readonly handle: fs.promises.FileHandle) {}

    static async create(file: string): Promise<ZipWriter> {
        return new ZipWriter(await fs.promises.open(file, "wx"));
    }

    private async write(data: Buffer): Promise<void> {
        await this.flush();
        await this.writeAt(data, this.at);
        this.at += data.length;
    }

    private async writeAt(data: Buffer, at: number): Promise<void> {
        for (let done = 0; done < data.length; ) done += (await this.handle.write(data, done, data.length - done, at + done)).bytesWritten;
    }

    /** a header that goes with the ones around it, in one write once enough wait */
    private async queue(data: Buffer): Promise<void> {
        if (this.queued.length === 0) this.queuedAt = this.at;
        this.queued.push(data);
        this.queuedBytes += data.length;
        this.at += data.length;
        if (this.queuedBytes >= QUEUE_BYTES) await this.flush();
    }

    private async flush(): Promise<void> {
        if (this.queued.length === 0) return;
        const data = Buffer.concat(this.queued, this.queuedBytes);
        this.queued = [];
        this.queuedBytes = 0;
        await this.writeAt(data, this.queuedAt);
    }

    async folder(name: string, modified: number): Promise<void> {
        await this.entry(`${name}/`, modified, 0o40755, true, null, 0);
    }

    async link(name: string, modified: number, to: string): Promise<void> {
        const data = Buffer.from(to);
        await this.entry(name, modified, 0o120777, false, [data], data.length);
    }

    /** `size` is about how big it is, so a big one is given the room to say so. */
    async file(name: string, modified: number, mode: number, data: AsyncIterable<Buffer> | Iterable<Buffer>, size: number): Promise<void> {
        await this.entry(name, modified, 0o100000 | (mode & 0o777), false, data, size);
    }

    private async entry(name: string, modified: number, mode: number, folder: boolean, data: AsyncIterable<Buffer> | Iterable<Buffer> | null, about: number): Promise<void> {
        const entry: Entry = { name: Buffer.from(name), ...dosTime(modified), method: folder ? STORED : DEFLATED, crc: 0, packed: 0, size: 0, offset: this.at, mode, folder };
        const big = about >= BIG;
        if (data) await this.write(localHeader(entry, big));
        else await this.queue(localHeader(entry, big));
        if (data) {
            const deflate = zlib.createDeflateRaw({ level: 1 });
            const packing = (async () => {
                for await (const chunk of deflate) {
                    entry.packed += (chunk as Buffer).length;
                    await this.write(chunk as Buffer);
                }
            })();
            packing.catch(() => {}); // quiet: raced and awaited below
            deflate.on("error", () => {}); // quiet: reading it fails with the same
            try {
                for await (const chunk of data) {
                    entry.crc = zlib.crc32(chunk, entry.crc);
                    entry.size += chunk.length;
                    if (!deflate.write(chunk)) await Promise.race([new Promise<void>((resolve) => deflate.once("drain", resolve)), packing]);
                }
            } catch (err) {
                deflate.destroy();
                throw err;
            }
            deflate.end();
            await packing;
            const end = this.at;
            if (!big && (entry.size > MAX32 || entry.packed > MAX32)) throw new Error(t("errors.grewWhilePacked", { name }));
            this.at = entry.offset;
            await this.write(localHeader(entry, big));
            this.at = end;
        }
        this.entries.push(entry);
    }

    async finish(): Promise<void> {
        const start = this.at;
        for (const entry of this.entries) await this.queue(centralHeader(entry));
        const size = this.at - start;
        const count = this.entries.length;
        if (count >= MAX16 || start >= MAX32 || size >= MAX32) {
            const end = Buffer.alloc(56 + 20);
            end.writeUInt32LE(0x06064b50, 0);
            end.writeBigUInt64LE(44n, 4);
            end.writeUInt16LE(0x031e, 12);
            end.writeUInt16LE(45, 14);
            end.writeBigUInt64LE(BigInt(count), 24);
            end.writeBigUInt64LE(BigInt(count), 32);
            end.writeBigUInt64LE(BigInt(size), 40);
            end.writeBigUInt64LE(BigInt(start), 48);
            end.writeUInt32LE(0x07064b50, 56);
            end.writeBigUInt64LE(BigInt(this.at), 64);
            end.writeUInt32LE(1, 72);
            await this.write(end);
        }
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(Math.min(count, MAX16), 8);
        end.writeUInt16LE(Math.min(count, MAX16), 10);
        end.writeUInt32LE(Math.min(size, MAX32), 12);
        end.writeUInt32LE(Math.min(start, MAX32), 16);
        await this.write(end);
        await this.handle.sync();
        await this.handle.close();
    }

    /** Lets the file go, unfinished. */
    async abandon(): Promise<void> {
        await this.handle.close();
    }
}

function localHeader(entry: Entry, big: boolean): Buffer {
    const extra = big ? Buffer.alloc(20) : Buffer.alloc(0);
    if (big) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(16, 2);
        extra.writeBigUInt64LE(BigInt(entry.size), 4);
        extra.writeBigUInt64LE(BigInt(entry.packed), 12);
    }
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(big ? 45 : 20, 4);
    head.writeUInt16LE(UTF8, 6);
    head.writeUInt16LE(entry.method, 8);
    head.writeUInt16LE(entry.time, 10);
    head.writeUInt16LE(entry.date, 12);
    head.writeUInt32LE(entry.crc, 14);
    head.writeUInt32LE(big ? MAX32 : entry.packed, 18);
    head.writeUInt32LE(big ? MAX32 : entry.size, 22);
    head.writeUInt16LE(entry.name.length, 26);
    head.writeUInt16LE(extra.length, 28);
    return Buffer.concat([head, entry.name, extra]);
}

function centralHeader(entry: Entry): Buffer {
    const wide: bigint[] = [];
    const field = (value: number) => {
        if (value < MAX32) return value;
        wide.push(BigInt(value));
        return MAX32;
    };
    const size = field(entry.size);
    const packed = field(entry.packed);
    const offset = field(entry.offset);
    const extra = Buffer.alloc(wide.length > 0 ? 4 + wide.length * 8 : 0);
    if (wide.length > 0) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(wide.length * 8, 2);
        wide.forEach((value, i) => extra.writeBigUInt64LE(value, 4 + i * 8));
    }
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    // made on Unix, so its modes are read
    head.writeUInt16LE(0x031e, 4);
    head.writeUInt16LE(wide.length > 0 ? 45 : 20, 6);
    head.writeUInt16LE(UTF8, 8);
    head.writeUInt16LE(entry.method, 10);
    head.writeUInt16LE(entry.time, 12);
    head.writeUInt16LE(entry.date, 14);
    head.writeUInt32LE(entry.crc, 16);
    head.writeUInt32LE(packed, 20);
    head.writeUInt32LE(size, 24);
    head.writeUInt16LE(entry.name.length, 28);
    head.writeUInt16LE(extra.length, 30);
    head.writeUInt32LE(((entry.mode << 16) | (entry.folder ? 0x10 : 0)) >>> 0, 38);
    head.writeUInt32LE(offset, 42);
    return Buffer.concat([head, entry.name, extra]);
}
