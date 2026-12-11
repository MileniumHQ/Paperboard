// Where an unpacker writes: one growing buffer, capped, so a small archive
// can't be made to fill a page's memory.

/** The cap is reached: what was unpacked so far is all a preview reads. */
export class SinkFull extends Error {
    constructor() {
        super("holds more once unpacked than a preview reads");
        this.name = "SinkFull";
    }
}

/** The compressed bytes run out before the stream says it is over. */
export class InputEnd extends Error {
    constructor() {
        super("ends early");
        this.name = "InputEnd";
    }
}

/** The most unpacked bytes a preview reads of one archive. */
export const UNPACKED_MAX_BYTES = 64 * 1024 * 1024;
/** The most compressed bytes a preview reads of one archive. */
export const PACKED_MAX_BYTES = 32 * 1024 * 1024;

export class Sink {
    buf = new Uint8Array(1 << 16);
    len = 0;

    constructor(readonly cap: number) {}

    /** Makes room for `extra` more bytes, which may then be written straight into `buf` from `len`. */
    reserve(extra: number): void {
        const need = this.len + extra;
        if (need <= this.buf.length) return;
        if (need > this.cap) throw new SinkFull();
        let size = this.buf.length;
        while (size < need) size *= 2;
        const next = new Uint8Array(Math.min(size, this.cap));
        next.set(this.buf.subarray(0, this.len));
        this.buf = next;
    }

    write(bytes: Uint8Array): void {
        this.reserve(bytes.length);
        this.buf.set(bytes, this.len);
        this.len += bytes.length;
    }
}
