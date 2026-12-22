// Cuts words into the pieces a language model knows, by its SentencePiece
// file: letters are joined into the best piece there is, again and again,
// until no two neighbours make one.
import { fieldsOf } from "./protobuf";

const END = 1;
const UNKNOWN = 3;
/** the kinds of piece that ordinary words are made of, and that stand for one byte */
const NORMAL = 1;
const BYTE = 6;

export class WordPieces {
    private readonly ids = new Map<string, number>();
    private readonly scores: number[] = [];
    private readonly bytes = new Map<number, number>();

    /** `file` is what a tokenizer.model holds. */
    constructor(file: Uint8Array) {
        const text = new TextDecoder();
        const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
        for (const piece of fieldsOf(file)) {
            if (piece.number !== 1) continue;
            let name = "";
            let score = 0;
            let kind = NORMAL;
            for (const { number, start, end, value } of fieldsOf(file, piece.start, piece.end)) {
                if (number === 1) name = text.decode(file.subarray(start, end));
                else if (number === 2) score = view.getFloat32(start, true);
                else if (number === 3) kind = value;
            }
            const id = this.scores.push(score) - 1;
            if (kind === NORMAL) this.ids.set(name, id);
            else if (kind === BYTE) this.bytes.set(parseInt(name.slice(3, 5), 16), id);
        }
        if (this.ids.size === 0 || this.bytes.size !== 256) throw new Error("The words of the search model couldn't be read.");
    }

    /** The pieces of some words, by number, with the one that ends them; no more than `most`. */
    encode(words: string, most: number): number[] {
        const parts = [...words.normalize("NFC").toLowerCase().trim().replace(/\s+/g, "▁")];
        for (;;) {
            let best = -Infinity;
            let at = -1;
            for (let i = 0; i + 1 < parts.length; i++) {
                const id = this.ids.get(parts[i]! + parts[i + 1]!);
                if (id !== undefined && this.scores[id]! > best) {
                    best = this.scores[id]!;
                    at = i;
                }
            }
            if (at === -1) break;
            parts.splice(at, 2, parts[at]! + parts[at + 1]!);
        }
        // a letter that is no piece is written as its bytes
        const ids = parts.flatMap((part) => this.ids.get(part) ?? [...new TextEncoder().encode(part)].map((byte) => this.bytes.get(byte) ?? UNKNOWN));
        return [...ids.slice(0, most - 1), END];
    }
}
