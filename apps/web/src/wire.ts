// The daemon's frames, over anything that carries bytes in order. See packages/paper/src/frame.rs.

export const CONTROL = 0;
export const VIEW = 1;
export const STREAM = 2;

export interface Frame {
    kind: number;
    view: number;
    body: Uint8Array;
}

const HEAD = 9;
const MAX = 16 * 1024 * 1024;
const text = { in: new TextDecoder(), out: new TextEncoder() };

export const bytesOf = (words: string) => text.out.encode(words);
export const textOf = (frame: Frame) => text.in.decode(frame.body);
export const jsonOf = (frame: Frame) => JSON.parse(textOf(frame));

/** A stream frame's number and bytes. */
export function streamOf(frame: Frame): [number, Uint8Array] {
    return [new DataView(frame.body.buffer, frame.body.byteOffset).getUint32(0, true), frame.body.subarray(4)];
}

export function pack(kind: number, view: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(4 + HEAD + body.length);
    const head = new DataView(out.buffer);
    head.setUint32(0, HEAD + body.length, true);
    head.setUint8(4, kind);
    head.setBigUint64(5, BigInt(view), true);
    out.set(body, 4 + HEAD);
    return out;
}

export function packStream(view: number, stream: number, bytes: Uint8Array) {
    const body = new Uint8Array(4 + bytes.length);
    new DataView(body.buffer).setUint32(0, stream, true);
    body.set(bytes, 4);
    return pack(STREAM, view, body);
}

/** Takes bytes as they come and gives whole frames. */
export class Unpacker {
    private waiting: Uint8Array[] = [];
    private length = 0;

    *take(chunk: Uint8Array): Generator<Frame> {
        this.waiting.push(chunk);
        this.length += chunk.length;
        for (;;) {
            const head = this.peek(4);
            if (!head) return;
            const size = new DataView(head.buffer, head.byteOffset).getUint32(0, true);
            if (size === 0) {
                // Nothing more comes, and the socket closes too
                this.drop(4);
                continue;
            }
            if (size < HEAD || size > MAX) throw new Error("a frame of an impossible size");
            const whole = this.peek(4 + size);
            if (!whole) return;
            this.drop(4 + size);
            const view = new DataView(whole.buffer, whole.byteOffset);
            yield { kind: view.getUint8(4), view: Number(view.getBigUint64(5, true)), body: whole.subarray(4 + HEAD) };
        }
    }

    /** The next bytes in one piece. Pieces are joined only once there are enough of them. */
    private peek(count: number): Uint8Array | undefined {
        if (this.length < count) return;
        if (this.waiting[0].length < count) {
            const all = new Uint8Array(this.length);
            let at = 0;
            for (const piece of this.waiting) {
                all.set(piece, at);
                at += piece.length;
            }
            this.waiting = [all];
        }
        return this.waiting[0].subarray(0, count);
    }

    private drop(count: number) {
        this.length -= count;
        this.waiting[0] = this.waiting[0].subarray(count);
        if (!this.waiting[0].length) this.waiting.shift();
    }
}
