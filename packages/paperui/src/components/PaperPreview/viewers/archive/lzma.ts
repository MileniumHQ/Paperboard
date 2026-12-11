// LZMA, the compression behind .xz (as LZMA2) and .7z: a range decoder over
// adaptive bit models, writing into a Sink. It follows the format's own
// reference description, and checks every distance and length against what
// has been written, so damaged data stops with a message instead of
// reading outside the buffer.

import { InputEnd, type Sink } from "./sink";

const PROB_INIT = 1024;
const MODEL_BITS = 11;
const MOVE_BITS = 5;
const TOP = 0x1000000;

const damaged = (why: string) => new Error(`is damaged: ${why}`);

export class RangeDecoder {
    range = 0xffffffff;
    code = 0;
    pos: number;

    constructor(
        private readonly data: Uint8Array,
        pos: number,
        private readonly end: number,
    ) {
        this.pos = pos;
    }

    init(): void {
        if (this.pos + 5 > this.end) throw new InputEnd();
        if (this.data[this.pos++] !== 0) throw damaged("an LZMA stream doesn't begin as one does");
        let code = 0;
        for (let i = 0; i < 4; i++) code = code * 256 + this.data[this.pos++];
        this.code = code;
        this.range = 0xffffffff;
    }

    bit(probs: Uint16Array, index: number): number {
        if (this.range < TOP) {
            if (this.pos >= this.end) throw new InputEnd();
            this.range = this.range * 256;
            this.code = this.code * 256 + this.data[this.pos++];
        }
        const p = probs[index];
        const bound = (this.range >>> MODEL_BITS) * p;
        if (this.code < bound) {
            this.range = bound;
            probs[index] = p + (((1 << MODEL_BITS) - p) >>> MOVE_BITS);
            return 0;
        }
        this.range -= bound;
        this.code -= bound;
        probs[index] = p - (p >>> MOVE_BITS);
        return 1;
    }

    /** `count` bits that carry no model, high bit first. */
    direct(count: number): number {
        let result = 0;
        for (let i = 0; i < count; i++) {
            if (this.range < TOP) {
                if (this.pos >= this.end) throw new InputEnd();
                this.range = this.range * 256;
                this.code = this.code * 256 + this.data[this.pos++];
            }
            this.range = this.range >>> 1;
            const next = this.code - this.range;
            if (next < 0) result = result * 2;
            else {
                this.code = next;
                result = result * 2 + 1;
            }
        }
        return result;
    }

    tree(probs: Uint16Array, offset: number, bits: number): number {
        let m = 1;
        for (let i = 0; i < bits; i++) m = (m << 1) | this.bit(probs, offset + m);
        return m - (1 << bits);
    }

    reverse(probs: Uint16Array, offset: number, bits: number): number {
        let m = 1;
        let symbol = 0;
        for (let i = 0; i < bits; i++) {
            const bit = this.bit(probs, offset + m);
            m = (m << 1) | bit;
            symbol |= bit << i;
        }
        return symbol;
    }
}

class LengthModel {
    choice = new Uint16Array(2);
    low = new Uint16Array(16 << 3);
    mid = new Uint16Array(16 << 3);
    high = new Uint16Array(256);

    reset(): void {
        for (const probs of [this.choice, this.low, this.mid, this.high]) probs.fill(PROB_INIT);
    }

    decode(rc: RangeDecoder, posState: number): number {
        if (rc.bit(this.choice, 0) === 0) return rc.tree(this.low, posState << 3, 3);
        if (rc.bit(this.choice, 1) === 0) return 8 + rc.tree(this.mid, posState << 3, 3);
        return 16 + rc.tree(this.high, 0, 8);
    }
}

export class Lzma {
    lc = 0;
    lp = 0;
    pb = 0;
    /** where the dictionary last began in the sink: positions are counted from there */
    dictStart = 0;
    private literal = new Uint16Array(0);
    private readonly isMatch = new Uint16Array(12 << 4);
    private readonly isRep = new Uint16Array(12);
    private readonly isRepG0 = new Uint16Array(12);
    private readonly isRepG1 = new Uint16Array(12);
    private readonly isRepG2 = new Uint16Array(12);
    private readonly isRep0Long = new Uint16Array(12 << 4);
    private readonly posSlot = new Uint16Array(4 << 6);
    private readonly posSpec = new Uint16Array(115);
    private readonly align = new Uint16Array(16);
    private readonly lengths = new LengthModel();
    private readonly repLengths = new LengthModel();
    private state = 0;
    private rep0 = 0;
    private rep1 = 0;
    private rep2 = 0;
    private rep3 = 0;

    setProps(lc: number, lp: number, pb: number): void {
        if (lc > 8 || lp > 4 || pb > 4) throw damaged("its LZMA settings are out of range");
        this.lc = lc;
        this.lp = lp;
        this.pb = pb;
        this.literal = new Uint16Array(0x300 << (lc + lp));
        this.resetState();
    }

    /** The settings byte of LZMA1 and LZMA2: (pb * 5 + lp) * 9 + lc. */
    setPropsByte(byte: number): void {
        if (byte >= 9 * 5 * 5) throw damaged("its LZMA settings are out of range");
        const lc = byte % 9;
        const rest = (byte - lc) / 9;
        this.setProps(lc, rest % 5, (rest - (rest % 5)) / 5);
    }

    resetState(): void {
        for (const probs of [this.literal, this.isMatch, this.isRep, this.isRepG0, this.isRepG1, this.isRepG2, this.isRep0Long, this.posSlot, this.posSpec, this.align]) probs.fill(PROB_INIT);
        this.lengths.reset();
        this.repLengths.reset();
        this.state = 0;
        this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
    }

    private distance(rc: RangeDecoder, length: number): number {
        const slot = rc.tree(this.posSlot, (length < 4 ? length : 3) << 6, 6);
        if (slot < 4) return slot;
        const direct = (slot >> 1) - 1;
        let distance = (2 | (slot & 1)) * 2 ** direct;
        if (slot < 14) return distance + rc.reverse(this.posSpec, distance - slot, direct);
        distance += rc.direct(direct - 4) * 16;
        return distance + rc.reverse(this.align, 0, 4);
    }

    /**
     * Unpacks `count` bytes into `sink`; fewer only when the stream says it is
     * over first (an end marker), which the caller treats as it must.
     */
    decode(rc: RangeDecoder, sink: Sink, count: number): number {
        sink.reserve(count);
        const buf = sink.buf;
        const start = sink.len;
        const end = start + count;
        const base = this.dictStart;
        const pbMask = (1 << this.pb) - 1;
        const lpMask = (1 << this.lp) - 1;
        const lc = this.lc;
        let { state, rep0, rep1, rep2, rep3 } = this;
        let pos = start;
        while (pos < end) {
            const rel = pos - base;
            const posState = rel & pbMask;
            if (rc.bit(this.isMatch, (state << 4) + posState) === 0) {
                const prev = rel > 0 ? buf[pos - 1] : 0;
                const at = 0x300 * (((rel & lpMask) << lc) + (prev >> (8 - lc)));
                let symbol = 1;
                if (state >= 7) {
                    if (rep0 >= rel) throw damaged("a match reaches before the start of its data");
                    let matched = buf[pos - rep0 - 1];
                    do {
                        const matchBit = (matched >> 7) & 1;
                        matched <<= 1;
                        const bit = rc.bit(this.literal, at + ((1 + matchBit) << 8) + symbol);
                        symbol = (symbol << 1) | bit;
                        if (matchBit !== bit) break;
                    } while (symbol < 0x100);
                }
                while (symbol < 0x100) symbol = (symbol << 1) | rc.bit(this.literal, at + symbol);
                buf[pos++] = symbol & 0xff;
                state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
                continue;
            }
            let length: number;
            if (rc.bit(this.isRep, state) === 1) {
                if (rel === 0) throw damaged("a repeat comes before any data");
                if (rc.bit(this.isRepG0, state) === 0) {
                    if (rc.bit(this.isRep0Long, (state << 4) + posState) === 0) {
                        if (rep0 >= rel) throw damaged("a match reaches before the start of its data");
                        state = state < 7 ? 9 : 11;
                        buf[pos] = buf[pos - rep0 - 1];
                        pos++;
                        continue;
                    }
                } else {
                    let distance: number;
                    if (rc.bit(this.isRepG1, state) === 0) distance = rep1;
                    else {
                        if (rc.bit(this.isRepG2, state) === 0) distance = rep2;
                        else {
                            distance = rep3;
                            rep3 = rep2;
                        }
                        rep2 = rep1;
                    }
                    rep1 = rep0;
                    rep0 = distance;
                }
                length = this.repLengths.decode(rc, posState);
                state = state < 7 ? 8 : 11;
            } else {
                rep3 = rep2;
                rep2 = rep1;
                rep1 = rep0;
                length = this.lengths.decode(rc, posState);
                state = state < 7 ? 7 : 10;
                rep0 = this.distance(rc, length);
                // the end marker: the stream is over, however much was asked for
                if (rep0 === 0xffffffff) break;
            }
            length += 2;
            if (rep0 >= rel) throw damaged("a match reaches before the start of its data");
            if (length > end - pos) throw damaged("a match runs past the end of its data");
            for (let from = pos - rep0 - 1, stop = pos + length; pos < stop; ) buf[pos++] = buf[from++];
        }
        this.state = state;
        this.rep0 = rep0;
        this.rep1 = rep1;
        this.rep2 = rep2;
        this.rep3 = rep3;
        sink.len = pos;
        return pos - start;
    }
}

/**
 * LZMA2, a series of chunks each telling how it is packed (or that it isn't):
 * unpacks the stream that begins at `pos` into `sink`, pausing after each
 * chunk, and returns where the stream ends.
 */
export function* lzma2(data: Uint8Array, pos: number, sink: Sink): Generator<void, number> {
    const lzma = new Lzma();
    let configured = false;
    for (;;) {
        if (pos >= data.length) throw new InputEnd();
        const control = data[pos++];
        if (control === 0) return pos;
        if (control < 0x80) {
            if (control > 2) throw damaged("an LZMA2 chunk has a kind that doesn't exist");
            if (pos + 2 > data.length) throw new InputEnd();
            if (control === 1) lzma.dictStart = sink.len;
            const size = ((data[pos] << 8) | data[pos + 1]) + 1;
            pos += 2;
            if (pos + size > data.length) throw new InputEnd();
            sink.write(data.subarray(pos, pos + size));
            pos += size;
            yield;
            continue;
        }
        if (pos + 4 > data.length) throw new InputEnd();
        const unpacked = (((control & 0x1f) << 16) | (data[pos] << 8) | data[pos + 1]) + 1;
        const packed = ((data[pos + 2] << 8) | data[pos + 3]) + 1;
        pos += 4;
        const reset = (control >> 5) & 3;
        if (reset === 3) lzma.dictStart = sink.len;
        if (reset >= 2) {
            if (pos >= data.length) throw new InputEnd();
            lzma.setPropsByte(data[pos++]);
            configured = true;
        } else if (!configured) throw damaged("an LZMA2 chunk comes before its settings");
        else if (reset === 1) lzma.resetState();
        if (pos + packed > data.length) throw new InputEnd();
        const rc = new RangeDecoder(data, pos, pos + packed);
        rc.init();
        if (lzma.decode(rc, sink, unpacked) !== unpacked) throw damaged("an LZMA2 chunk ends before its data does");
        pos += packed;
        yield;
    }
}

/** LZMA1 as a .7z holds it: five bytes of settings, and a size known beforehand. */
export function lzma1(props: Uint8Array, data: Uint8Array, pos: number, end: number, unpackedSize: number, sink: Sink): void {
    if (props.length < 5) throw damaged("its LZMA settings are cut short");
    const lzma = new Lzma();
    lzma.setPropsByte(props[0]);
    lzma.dictStart = sink.len;
    const rc = new RangeDecoder(data, pos, end);
    rc.init();
    if (lzma.decode(rc, sink, unpackedSize) !== unpackedSize) throw damaged("an LZMA stream ends before its data does");
}
