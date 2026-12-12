// The entries of a .7z archive, from its header at the end of the file. The
// header is usually itself LZMA-packed, so that one small stream is unpacked;
// the files' own data is never touched, however it is packed.

import { lzma1, lzma2 } from "./lzma";
import { Sink, UNPACKED_MAX_BYTES } from "./sink";
import { ARCHIVE_LISTING_ENTRIES, type ArchiveEntry, type ArchiveListing } from "./types";
import { unreadable, unsupported } from "./errors";
import { t } from "../../../../lang";

export const SEVEN_ZIP_MAGIC = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];

const START_HEADER = 32;
const ID = {
    end: 0x00,
    header: 0x01,
    archiveProperties: 0x02,
    additionalStreams: 0x03,
    mainStreams: 0x04,
    files: 0x05,
    packInfo: 0x06,
    unpackInfo: 0x07,
    subStreams: 0x08,
    size: 0x09,
    crc: 0x0a,
    folder: 0x0b,
    unpackSize: 0x0c,
    numUnpackStreams: 0x0d,
    emptyStream: 0x0e,
    emptyFile: 0x0f,
    names: 0x11,
    modified: 0x14,
    encodedHeader: 0x17,
} as const;

const METHOD_COPY = "00";
const METHOD_LZMA = "030101";
const METHOD_LZMA2 = "21";
const METHOD_AES = "06f10701";


/** A cursor over header bytes, with the 7z number encodings. */
class Reader {
    pos = 0;
    constructor(readonly data: Uint8Array) {}

    byte(): number {
        if (this.pos >= this.data.length) throw unreadable("its header is cut short");
        return this.data[this.pos++];
    }

    bytes(count: number): Uint8Array {
        if (count < 0 || this.pos + count > this.data.length) throw unreadable("its header is cut short");
        const out = this.data.subarray(this.pos, this.pos + count);
        this.pos += count;
        return out;
    }

    /** A number: the leading ones of the first byte say how many bytes follow it. */
    number(): number {
        const first = this.byte();
        let mask = 0x80;
        let value = 0;
        for (let i = 0; i < 8; i++) {
            if ((first & mask) === 0) return value + (first & (mask - 1)) * 2 ** (8 * i);
            value += this.byte() * 2 ** (8 * i);
            mask >>= 1;
        }
        if (value > Number.MAX_SAFE_INTEGER) throw unreadable("a number in its header is out of range");
        return value;
    }

    /** A count of things the header says it has, checked against what could be there so a lie can't make a loop run on. */
    count(): number {
        const value = this.number();
        if (value > this.data.length) throw unreadable("its header counts more than it holds");
        return value;
    }

    /** `count` flags, high bit first. */
    bits(count: number): boolean[] {
        const out: boolean[] = [];
        let current = 0;
        for (let i = 0; i < count; i++) {
            if (i % 8 === 0) current = this.byte();
            out.push((current & (0x80 >> i % 8)) !== 0);
        }
        return out;
    }

    /** Flags that are all set when the first byte says so, else listed. */
    definedBits(count: number): boolean[] {
        return this.byte() ? Array<boolean>(count).fill(true) : this.bits(count);
    }
}

interface Coder {
    method: string;
    props: Uint8Array;
    outputs: number;
    inputs: number;
}

interface Folder {
    coders: Coder[];
    bindPairs: { input: number; output: number }[];
    packed: number[];
    /** the unpacked size of each coder's output */
    sizes: number[];
    unpackSize: number;
    crcDefined: boolean;
    substreams: number;
}

interface Streams {
    packPos: number;
    packSizes: number[];
    folders: Folder[];
    /** the size of every file stream, folder by folder */
    sizes: number[];
    /** whether each file stream is kept encrypted, in the order of `sizes` */
    encrypted: boolean[];
}

function skipDigests(reader: Reader, count: number): void {
    const defined = reader.definedBits(count);
    for (const present of defined) if (present) reader.bytes(4);
}

function readFolder(reader: Reader): Folder {
    const coderCount = reader.count();
    if (coderCount < 1 || coderCount > 32) throw unreadable("a folder has a number of coders that can't be");
    const coders: Coder[] = [];
    let inputs = 0;
    let outputs = 0;
    for (let i = 0; i < coderCount; i++) {
        const flags = reader.byte();
        const method = Array.from(reader.bytes(flags & 0x0f), (b) => b.toString(16).padStart(2, "0")).join("");
        const coder: Coder = { method, props: new Uint8Array(0), inputs: 1, outputs: 1 };
        if (flags & 0x10) {
            coder.inputs = reader.count();
            coder.outputs = reader.count();
        }
        if (flags & 0x20) coder.props = reader.bytes(reader.count());
        if (flags & 0x80) throw unreadable("a coder uses an alternative method");
        inputs += coder.inputs;
        outputs += coder.outputs;
        coders.push(coder);
    }
    const bindPairs = Array.from({ length: outputs - 1 }, () => ({ input: reader.count(), output: reader.count() }));
    const packedCount = inputs - bindPairs.length;
    if (packedCount < 1) throw unreadable("a folder has no packed stream");
    const packed: number[] = [];
    if (packedCount === 1) {
        for (let i = 0; i < inputs; i++) if (!bindPairs.some((pair) => pair.input === i)) packed.push(i);
    } else for (let i = 0; i < packedCount; i++) packed.push(reader.count());
    return { coders, bindPairs, packed, sizes: [], unpackSize: 0, crcDefined: false, substreams: 1 };
}

/** What describes the streams: where the packed data is, how each folder unpacks, and the sizes of the files in it. */
function readStreams(reader: Reader): Streams {
    const streams: Streams = { packPos: 0, packSizes: [], folders: [], sizes: [], encrypted: [] };
    for (let id = reader.byte(); id !== ID.end; id = reader.byte()) {
        if (id === ID.packInfo) {
            streams.packPos = reader.number();
            const count = reader.count();
            for (let property = reader.byte(); property !== ID.end; property = reader.byte()) {
                if (property === ID.size) for (let i = 0; i < count; i++) streams.packSizes.push(reader.number());
                else if (property === ID.crc) skipDigests(reader, count);
                else throw unreadable("its pack info has a part it doesn't know");
            }
        } else if (id === ID.unpackInfo) {
            if (reader.byte() !== ID.folder) throw unreadable("its unpack info has no folders");
            const count = reader.count();
            if (reader.byte() !== 0) throw unreadable("its folders are kept outside the header");
            for (let i = 0; i < count; i++) streams.folders.push(readFolder(reader));
            if (reader.byte() !== ID.unpackSize) throw unreadable("its folders have no sizes");
            for (const folder of streams.folders) {
                const outputs = folder.coders.reduce((n, coder) => n + coder.outputs, 0);
                for (let i = 0; i < outputs; i++) folder.sizes.push(reader.number());
                // the output no other coder takes is the folder's own
                const main = folder.sizes.findIndex((_, i) => !folder.bindPairs.some((pair) => pair.output === i));
                folder.unpackSize = folder.sizes[main < 0 ? 0 : main];
            }
            for (let property = reader.byte(); property !== ID.end; property = reader.byte()) {
                if (property !== ID.crc) throw unreadable("its unpack info has a part it doesn't know");
                const defined = reader.definedBits(streams.folders.length);
                defined.forEach((present, i) => {
                    if (!present) return;
                    reader.bytes(4);
                    streams.folders[i].crcDefined = true;
                });
            }
        } else if (id === ID.subStreams) {
            let property = reader.byte();
            if (property === ID.numUnpackStreams) {
                for (const folder of streams.folders) folder.substreams = reader.count();
                property = reader.byte();
            }
            if (property === ID.size) {
                for (const folder of streams.folders) {
                    let left = folder.unpackSize;
                    for (let i = 1; i < folder.substreams; i++) {
                        const size = reader.number();
                        streams.sizes.push(size);
                        left -= size;
                    }
                    if (folder.substreams > 0) streams.sizes.push(left);
                }
                property = reader.byte();
            } else for (const folder of streams.folders) if (folder.substreams === 1) streams.sizes.push(folder.unpackSize);
            for (; property !== ID.end; property = reader.byte()) {
                if (property !== ID.crc) throw unreadable("its sub-streams have a part it doesn't know");
                // checksums are given for the streams whose folder doesn't already have one
                let unknown = 0;
                for (const folder of streams.folders) if (folder.substreams !== 1 || !folder.crcDefined) unknown += folder.substreams;
                skipDigests(reader, unknown);
            }
        } else throw unreadable("its streams have a part it doesn't know");
    }
    // with no sub-stream part, each folder is one file
    if (streams.sizes.length === 0 && streams.folders.some((folder) => folder.substreams === 1)) {
        for (const folder of streams.folders) if (folder.substreams === 1) streams.sizes.push(folder.unpackSize);
    }
    for (const folder of streams.folders) {
        const locked = folder.coders.some((coder) => coder.method === METHOD_AES);
        for (let i = 0; i < folder.substreams; i++) streams.encrypted.push(locked);
    }
    return streams;
}

/** A FILETIME (100 ns ticks since 1601) as a date. */
function fileTime(low: number, high: number): Date {
    return new Date((high * 2 ** 32 + low) / 10_000 - 11_644_473_600_000);
}

function readFiles(reader: Reader, sizes: number[], encrypted: boolean[]): ArchiveListing {
    const count = reader.count();
    let emptyStream: boolean[] = Array(count).fill(false);
    let emptyFile: boolean[] = [];
    let names: string[] = [];
    let times: (Date | null)[] = [];
    for (let id = reader.byte(); id !== ID.end; id = reader.byte()) {
        const size = reader.number();
        const end = reader.pos + size;
        if (id === ID.emptyStream) emptyStream = reader.bits(count);
        else if (id === ID.emptyFile) emptyFile = reader.bits(emptyStream.filter(Boolean).length);
        else if (id === ID.names) {
            if (reader.byte() !== 0) throw unreadable("its names are kept outside the header");
            const bytes = reader.bytes(end - reader.pos);
            names = new TextDecoder("utf-16le").decode(bytes).split("\0");
            names.length = count;
        } else if (id === ID.modified) {
            const defined = reader.definedBits(count);
            if (reader.byte() !== 0) throw unreadable("its dates are kept outside the header");
            times = defined.map((present) => {
                if (!present) return null;
                const low = reader.bytes(4);
                const high = reader.bytes(4);
                const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
                return fileTime(view(low), view(high));
            });
        }
        // anything else (created and accessed dates, attributes, padding) is not shown
        reader.pos = end;
    }
    const entries: ArchiveEntry[] = [];
    let stream = 0;
    let emptyIndex = 0;
    for (let i = 0; i < count && entries.length < ARCHIVE_LISTING_ENTRIES; i++) {
        const empty = emptyStream[i];
        // a file with no stream is a folder unless it is marked an empty file
        const folder = empty && !emptyFile[emptyIndex];
        if (empty) emptyIndex++;
        const entry: ArchiveEntry = {
            name: names[i] ?? "",
            folder,
            size: empty ? 0 : (sizes[stream] ?? 0),
            modified: times[i] ?? null,
            encrypted: !empty && (encrypted[stream] ?? false),
        };
        if (!empty) stream++;
        entries.push(entry);
    }
    return { entries, total: count };
}

/** The header's bytes, unpacked from the stream that holds them, which `packed` is. */
function unpackHeader(packed: Uint8Array<ArrayBuffer>, streams: Streams): Uint8Array<ArrayBuffer> {
    const folder = streams.folders[0];
    if (!folder) throw unreadable("its packed header has no data");
    if (folder.coders.some((coder) => coder.method === METHOD_AES)) throw new Error(t("preview.errors.archiveEncrypted"));
    if (folder.coders.length !== 1) throw unsupported("its header is packed in a way the preview doesn't unpack");
    const coder = folder.coders[0];
    if (coder.method === METHOD_COPY) return packed;
    const sink = new Sink(UNPACKED_MAX_BYTES);
    if (coder.method === METHOD_LZMA) lzma1(coder.props, packed, 0, packed.length, folder.unpackSize, sink);
    else if (coder.method === METHOD_LZMA2) {
        const chunks = lzma2(packed, 0, sink);
        while (!chunks.next().done);
    } else throw unsupported("its header is packed in a way the preview doesn't unpack");
    return sink.buf.subarray(0, sink.len);
}

/** Lists the .7z in `blob`. */
export async function list7z(blob: Blob): Promise<ArchiveListing> {
    if (blob.size < START_HEADER) throw unreadable("it's too short");
    const start = new DataView(await blob.slice(0, START_HEADER).arrayBuffer());
    if (!SEVEN_ZIP_MAGIC.every((byte, i) => start.getUint8(i) === byte)) throw unreadable("it doesn't begin as one does");
    const offset = Number(start.getBigUint64(12, true));
    const size = Number(start.getBigUint64(20, true));
    if (size === 0) return { entries: [], total: 0 };
    if (offset + size + START_HEADER > blob.size) throw unreadable("its header runs past the end of the file, so the file is cut short");
    if (size > UNPACKED_MAX_BYTES) throw new Error(t("preview.errors.archiveTooLarge"));
    let header = new Uint8Array(await blob.slice(START_HEADER + offset, START_HEADER + offset + size).arrayBuffer());
    // an encoded header points at packed bytes elsewhere in the file, and what they unpack to is the header
    for (let depth = 0; ; depth++) {
        if (depth > 4) throw unreadable("its header is packed too many times");
        const reader = new Reader(header);
        const kind = reader.byte();
        if (kind === ID.header) {
            let streams: Streams = { packPos: 0, packSizes: [], folders: [], sizes: [], encrypted: [] };
            let listing: ArchiveListing = { entries: [], total: 0 };
            for (let id = reader.byte(); id !== ID.end; id = reader.byte()) {
                if (id === ID.archiveProperties) {
                    for (let property = reader.byte(); property !== ID.end; property = reader.byte()) reader.bytes(reader.count());
                } else if (id === ID.additionalStreams) readStreams(reader);
                else if (id === ID.mainStreams) streams = readStreams(reader);
                else if (id === ID.files) listing = readFiles(reader, streams.sizes, streams.encrypted);
                else throw unreadable("its header has a part it doesn't know");
            }
            return listing;
        }
        if (kind !== ID.encodedHeader) throw unreadable("its header begins with a part it doesn't know");
        const streams = readStreams(reader);
        const folder = streams.folders[0];
        const packStart = START_HEADER + streams.packPos;
        const packEnd = packStart + (streams.packSizes[0] ?? 0);
        if (packEnd > blob.size) throw unreadable("its packed header runs past the end of the file");
        if (packEnd - packStart > UNPACKED_MAX_BYTES) throw new Error(t("preview.errors.archiveTooLarge"));
        header = unpackHeader(new Uint8Array(await blob.slice(packStart, packEnd).arrayBuffer()), streams);
        if (folder && header.length !== folder.unpackSize) throw unreadable("its header unpacks to the wrong size");
    }
}
