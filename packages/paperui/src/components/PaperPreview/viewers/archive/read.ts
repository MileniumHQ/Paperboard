// Reads the list of what is in an archive from where it is, whichever kind it
// is: told by its first bytes, not its name, which may be wrong or missing.

import { unbzip2 } from "./bzip2";
import { InputEnd, PACKED_MAX_BYTES, Sink, SinkFull, UNPACKED_MAX_BYTES } from "./sink";
import { list7z, SEVEN_ZIP_MAGIC } from "./sevenZip";
import { isTarHeader, listTar } from "./tar";
import type { ArchiveListing } from "./types";
import { unxz, XZ_MAGIC } from "./xz";
import { listZip } from "./zip";
import { damaged, unreadable } from "./errors";
import { t } from "../../../../lang";

const startsWith = (bytes: Uint8Array, magic: readonly number[]) => magic.every((byte, i) => bytes[i] === byte);

/** Lets the page draw between slices of unpacking, without waiting on every one. */
let sliceStart = 0;
async function breathe(): Promise<void> {
    if (performance.now() - sliceStart < 40) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    sliceStart = performance.now();
}

async function* gunzip(data: Uint8Array<ArrayBuffer>, sink: Sink, complete: boolean): AsyncGenerator<void> {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return;
            sink.write(value);
            yield;
        }
    } catch (err) {
        // the stream says it is cut when the bytes it was given were only the start of the file
        if (err instanceof TypeError && !complete) throw new InputEnd();
        if (err instanceof TypeError) throw damaged(err.message);
        throw err;
    } finally {
        try {
            await reader.cancel();
        } catch {
            // quiet: the stream has already failed or finished, and that is what is reported
        }
    }
}

/** A tar inside a compressed stream, read as it unpacks: only as much is unpacked as the entries listed need. */
async function listCompressedTar(blob: Blob, unpack: (data: Uint8Array<ArrayBuffer>, sink: Sink, complete: boolean) => AsyncGenerator<void>, signal: AbortSignal): Promise<ArchiveListing> {
    const complete = blob.size <= PACKED_MAX_BYTES;
    const data = new Uint8Array(await blob.slice(0, PACKED_MAX_BYTES).arrayBuffer());
    const sink = new Sink(UNPACKED_MAX_BYTES);
    const steps = unpack(data, sink, complete);
    let finished = false;
    // set when the bytes unpacked are only the start of the file: its end was cut off, or the cap was reached
    let cut = false;
    async function until(end: number): Promise<void> {
        while (!finished && sink.len < end) {
            signal.throwIfAborted();
            try {
                finished = (await steps.next()).done === true;
            } catch (err) {
                finished = true;
                if (err instanceof SinkFull) cut = true;
                else if (err instanceof InputEnd) {
                    if (complete) throw new Error(t("preview.errors.archiveCutShort"));
                    cut = true;
                } else throw err;
            }
            await breathe();
        }
    }
    try {
        return await listTar(async (start, length) => {
            await until(start + length);
            return sink.buf.subarray(Math.min(start, sink.len), Math.min(start + length, sink.len));
        }, () => cut);
    } finally {
        await steps.return?.(undefined);
    }
}

/** Lists what is in the archive at `src`: a blob address costs nothing; any other address is downloaded whole. */
export async function readArchive(src: string, signal: AbortSignal): Promise<ArchiveListing> {
    const response = await fetch(src, { signal });
    if (!response.ok) throw new Error(t("preview.errors.readStatus", { status: response.status }));
    const blob = await response.blob();
    const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
    if (head[0] === 0x50 && head[1] === 0x4b) return listZip(blob);
    if (startsWith(head, SEVEN_ZIP_MAGIC)) return list7z(blob);
    if (head[0] === 0x1f && head[1] === 0x8b) return listCompressedTar(blob, (data, sink, complete) => gunzip(data, sink, complete), signal);
    if (startsWith(head, XZ_MAGIC)) return listCompressedTar(blob, (data, sink) => unxz(data, sink), signal);
    if (head[0] === 0x42 && head[1] === 0x5a && head[2] === 0x68) return listCompressedTar(blob, (data, sink) => unbzip2(data, sink), signal);
    if (!isTarHeader(head)) throw unreadable("it isn't a zip, 7z or tar");
    return listTar(async (start, length) => new Uint8Array(await blob.slice(start, start + length).arrayBuffer()), () => false);
}
