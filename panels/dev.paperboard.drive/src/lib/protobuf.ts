// Reads the fields of a protobuf message without its schema: the model and
// its words come in files of that kind, and Drive needs a few fields of each.

export interface Field {
    number: number;
    /** where the field begins, with its number */
    at: number;
    /** where what it holds is: a message, a text, or the bytes of a number */
    start: number;
    end: number;
    /** what a whole number says; 0 for anything else */
    value: number;
}

function varint(bytes: Uint8Array, at: number): [value: number, end: number] {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
        const byte = bytes[at++];
        if (byte === undefined) throw new Error("A file ends in the middle of a field.");
        value += (byte & 127) * scale;
        if (byte < 128) return [value, at];
    }
}

/** The fields of the message between `start` and `end`, in order. */
export function* fieldsOf(bytes: Uint8Array, start = 0, end = bytes.length): Generator<Field> {
    for (let at = start; at < end; ) {
        const [key, from] = varint(bytes, at);
        const number = Math.floor(key / 8);
        let field: Field;
        switch (key % 8) {
            case 0: {
                const [value, to] = varint(bytes, from);
                field = { number, at, start: from, end: to, value };
                break;
            }
            case 1:
                field = { number, at, start: from, end: from + 8, value: 0 };
                break;
            case 2: {
                const [length, to] = varint(bytes, from);
                field = { number, at, start: to, end: to + length, value: 0 };
                break;
            }
            case 5:
                field = { number, at, start: from, end: from + 4, value: 0 };
                break;
            default:
                throw new Error("A file holds a field of a kind that isn't known.");
        }
        if (field.end > end) throw new Error("A file ends in the middle of a field.");
        yield field;
        at = field.end;
    }
}

/** A field that holds bytes: a message, a text or a list. */
export function field(number: number, ...inside: Uint8Array[]): Uint8Array {
    const length = inside.reduce((sum, { length: of }) => sum + of, 0);
    return Buffer.concat([varintOf(number * 8 + 2), varintOf(length), ...inside]);
}

/** A field that holds a whole number. */
export const numberField = (number: number, value: number): Uint8Array => Buffer.concat([varintOf(number * 8), varintOf(value)]);

function varintOf(value: number): Uint8Array {
    const out: number[] = [];
    for (; value > 127; value = Math.floor(value / 128)) out.push((value % 128) | 128);
    return Uint8Array.from([...out, value]);
}
