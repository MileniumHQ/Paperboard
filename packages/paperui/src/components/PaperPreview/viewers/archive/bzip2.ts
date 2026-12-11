// bzip2: Huffman-coded move-to-front runs of a Burrows-Wheeler transform,
// block by block. Each block unpacks into the Sink, and the run-length coding
// bzip2 puts on top is undone as the bytes are written. Block checksums are
// not verified, since a listing only reads names.

import { InputEnd, type Sink } from "./sink";

const damaged = (why: string) => new Error(`is damaged: ${why}`);

const BLOCK_MAGIC_HIGH = 0x314159;
const BLOCK_MAGIC_LOW = 0x265359;
const END_MAGIC_HIGH = 0x177245;
const END_MAGIC_LOW = 0x385090;
const MAX_CODE_LENGTH = 20;
const GROUP_SIZE = 50;

class Bits {
    private buffer = 0;
    private count = 0;
    pos: number;

    constructor(private readonly data: Uint8Array, pos: number) {
        this.pos = pos;
    }

    /** The next `n` bits (at most 24), high bit first. */
    read(n: number): number {
        while (this.count < n) {
            if (this.pos >= this.data.length) throw new InputEnd();
            this.buffer = ((this.buffer << 8) | this.data[this.pos++]) >>> 0;
            this.count += 8;
        }
        this.count -= n;
        const value = (this.buffer >>> this.count) & ((1 << n) - 1);
        this.buffer &= (1 << this.count) - 1;
        return value;
    }

    bit(): number {
        return this.read(1);
    }

    /** Drops the bits left of the current byte. */
    align(): void {
        this.count = 0;
        this.buffer = 0;
    }

    /** Whether more bytes follow. */
    more(): boolean {
        return this.pos < this.data.length;
    }
}

interface Table {
    min: number;
    limit: Int32Array;
    base: Int32Array;
    perm: Uint16Array;
}

/** The canonical Huffman table of one group's code lengths. */
function table(lengths: Uint8Array, alphaSize: number): Table {
    let min = 32;
    let max = 0;
    for (let i = 0; i < alphaSize; i++) {
        if (lengths[i] > max) max = lengths[i];
        if (lengths[i] < min) min = lengths[i];
    }
    const perm = new Uint16Array(alphaSize);
    let p = 0;
    for (let length = min; length <= max; length++) for (let i = 0; i < alphaSize; i++) if (lengths[i] === length) perm[p++] = i;
    const base = new Int32Array(MAX_CODE_LENGTH + 2);
    const limit = new Int32Array(MAX_CODE_LENGTH + 2).fill(-1);
    for (let i = 0; i < alphaSize; i++) base[lengths[i] + 1]++;
    for (let i = 1; i < base.length; i++) base[i] += base[i - 1];
    let vec = 0;
    for (let length = min; length <= max; length++) {
        vec += base[length + 1] - base[length];
        limit[length] = vec - 1;
        vec <<= 1;
    }
    for (let length = min + 1; length <= max; length++) base[length] = ((limit[length - 1] + 1) << 1) - base[length];
    return { min, limit, base, perm };
}

/** Unpacks the bzip2 stream(s) in `data` into `sink`, pausing after each block. */
export async function* unbzip2(data: Uint8Array, sink: Sink): AsyncGenerator<void> {
    const bits = new Bits(data, 0);
    // a file may hold several streams, one after another
    do {
        if (bits.read(8) !== 0x42 || bits.read(8) !== 0x5a || bits.read(8) !== 0x68) throw damaged("it doesn't begin as a bzip2 file does");
        const level = bits.read(8) - 0x30;
        if (level < 1 || level > 9) throw damaged("its block size is out of range");
        const blockMax = level * 100000;
        const tt = new Uint32Array(blockMax);
        for (;;) {
            const high = bits.read(24);
            const low = bits.read(24);
            if (high === END_MAGIC_HIGH && low === END_MAGIC_LOW) {
                bits.read(24);
                bits.read(8);
                bits.align();
                break;
            }
            if (high !== BLOCK_MAGIC_HIGH || low !== BLOCK_MAGIC_LOW) throw damaged("a block doesn't begin as one does");
            unpackBlock(bits, tt, blockMax, sink);
            yield;
        }
    } while (bits.more() && data[bits.pos] === 0x42);
}

function unpackBlock(bits: Bits, tt: Uint32Array, blockMax: number, sink: Sink): void {
    // the block's checksum, then whether it is the obsolete randomised kind
    bits.read(24);
    bits.read(8);
    if (bits.bit()) throw new Error("uses randomised blocks, which a preview can't unpack");
    const origPtr = bits.read(24);
    // which byte values the block holds
    const used: number[] = [];
    const groups16 = bits.read(16);
    for (let i = 0; i < 16; i++) {
        if (!(groups16 & (0x8000 >> i))) continue;
        const group = bits.read(16);
        for (let j = 0; j < 16; j++) if (group & (0x8000 >> j)) used.push(i * 16 + j);
    }
    if (used.length === 0) throw damaged("a block holds no bytes");
    const alphaSize = used.length + 2;
    const tableCount = bits.read(3);
    if (tableCount < 2 || tableCount > 6) throw damaged("a block has a number of tables that can't be");
    const selectorCount = bits.read(15);
    if (selectorCount < 1) throw damaged("a block has no selectors");
    // which table codes each run of 50 symbols, itself move-to-front coded
    const order = Array.from({ length: tableCount }, (_, i) => i);
    const selectors = new Uint8Array(selectorCount);
    for (let i = 0; i < selectorCount; i++) {
        let j = 0;
        while (bits.bit()) if (++j >= tableCount) throw damaged("a selector is out of range");
        const chosen = order[j];
        order.splice(j, 1);
        order.unshift(chosen);
        selectors[i] = chosen;
    }
    const tables: Table[] = [];
    for (let t = 0; t < tableCount; t++) {
        const lengths = new Uint8Array(alphaSize);
        let length = bits.read(5);
        for (let i = 0; i < alphaSize; i++) {
            for (;;) {
                if (length < 1 || length > MAX_CODE_LENGTH) throw damaged("a code length is out of range");
                if (!bits.bit()) break;
                length += bits.bit() ? -1 : 1;
            }
            lengths[i] = length;
        }
        tables.push(table(lengths, alphaSize));
    }
    // the symbols: runs of the front byte (RUNA, RUNB), and move-to-front positions
    const end = used.length + 1;
    const front = Uint8Array.from({ length: used.length }, (_, i) => i);
    const counts = new Int32Array(256);
    let length = 0;
    let selector = 0;
    let left = 0;
    let current = tables[0];
    const next = (): number => {
        if (left === 0) {
            if (selector >= selectorCount) throw damaged("a block runs out of selectors");
            current = tables[selectors[selector++]];
            left = GROUP_SIZE;
        }
        left--;
        let n = current.min;
        let code = bits.read(n);
        while (code > current.limit[n]) {
            if (++n > MAX_CODE_LENGTH) throw damaged("a block has a code that doesn't exist");
            code = (code << 1) | bits.bit();
        }
        const index = code - current.base[n];
        if (index < 0 || index >= current.perm.length) throw damaged("a block has a code that doesn't exist");
        return current.perm[index];
    };
    let symbol = next();
    while (symbol !== end) {
        if (symbol <= 1) {
            let run = 0;
            let weight = 1;
            while (symbol <= 1) {
                run += (symbol + 1) * weight;
                weight *= 2;
                if (run > blockMax) throw damaged("a block holds more than its size");
                symbol = next();
            }
            const byte = used[front[0]];
            if (length + run > blockMax) throw damaged("a block holds more than its size");
            counts[byte] += run;
            tt.fill(byte, length, length + run);
            length += run;
            continue;
        }
        if (length >= blockMax) throw damaged("a block holds more than its size");
        const at = symbol - 1;
        const moved = front[at];
        front.copyWithin(1, 0, at);
        front[0] = moved;
        const byte = used[moved];
        counts[byte]++;
        tt[length++] = byte;
        symbol = next();
    }
    if (origPtr >= length) throw damaged("a block starts past its end");
    // undo the Burrows-Wheeler transform: link each position to the one that follows it
    const starts = new Int32Array(256);
    for (let i = 0, sum = 0; i < 256; i++) {
        starts[i] = sum;
        sum += counts[i];
    }
    for (let i = 0; i < length; i++) {
        const byte = tt[i] & 0xff;
        tt[starts[byte]++] |= i << 8;
    }
    // and undo the run-length coding: four equal bytes are followed by how many more there are
    let at = tt[origPtr] >>> 8;
    let previous = -1;
    let run = 0;
    for (let i = 0; i < length; i++) {
        at = tt[at];
        const byte = at & 0xff;
        at >>>= 8;
        if (run === 4) {
            sink.reserve(byte);
            sink.buf.fill(previous, sink.len, sink.len + byte);
            sink.len += byte;
            run = 0;
            previous = -1;
            continue;
        }
        if (byte === previous) run++;
        else {
            run = 1;
            previous = byte;
        }
        sink.reserve(1);
        sink.buf[sink.len++] = byte;
    }
}
