// The .xz container: a stream of blocks, each a filter chain over compressed
// data. Only LZMA2, the filter every xz writes by default, is unpacked; the
// checks (CRCs, SHA-256) are not verified, since a listing only reads names.

import { lzma2 } from "./lzma";
import { InputEnd, type Sink } from "./sink";

export const XZ_MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];

const damaged = (why: string) => new Error(`is damaged: ${why}`);

/** One multibyte integer of a block header: seven bits at a time, low first. */
function varint(data: Uint8Array, at: { pos: number }, end: number): number {
    let value = 0;
    for (let i = 0; i < 9; i++) {
        if (at.pos >= end) throw damaged("a header number is cut short");
        const byte = data[at.pos++];
        value += (byte & 0x7f) * 2 ** (7 * i);
        if ((byte & 0x80) === 0) return value;
    }
    throw damaged("a header number is too long");
}

/** The size of the check a stream's flags name: 0, 4, 8, 16, 32 or 64 bytes. */
const checkSize = (id: number) => (id === 0 ? 0 : 4 << (((id - 1) / 3) | 0));

/** Unpacks every block of the stream in `data` into `sink`, pausing after each LZMA2 chunk. */
export async function* unxz(data: Uint8Array, sink: Sink): AsyncGenerator<void> {
    if (data.length < 12) throw new InputEnd();
    if (!XZ_MAGIC.every((byte, i) => data[i] === byte)) throw damaged("it doesn't begin as an .xz file does");
    const check = checkSize(data[7] & 0x0f);
    let pos = 12;
    for (;;) {
        if (pos >= data.length) throw new InputEnd();
        // a zero where a block would begin is the index: the blocks are over
        if (data[pos] === 0) return;
        const blockStart = pos;
        const headerEnd = blockStart + (data[pos] + 1) * 4;
        if (headerEnd > data.length) throw new InputEnd();
        const flags = data[pos + 1];
        const at = { pos: pos + 2 };
        if (flags & 0x40) varint(data, at, headerEnd);
        if (flags & 0x80) varint(data, at, headerEnd);
        const filters = (flags & 3) + 1;
        if (filters !== 1) throw new Error("uses filters besides LZMA2, which a preview can't undo");
        const id = varint(data, at, headerEnd);
        const propsSize = varint(data, at, headerEnd);
        if (id !== 0x21 || propsSize !== 1) throw new Error("uses a filter besides LZMA2, which a preview can't undo");
        pos = headerEnd;
        pos = yield* lzma2(data, pos, sink);
        // the block, header and data, is padded to a multiple of four bytes, then its check follows
        pos = blockStart + Math.ceil((pos - blockStart) / 4) * 4 + check;
        yield;
    }
}
