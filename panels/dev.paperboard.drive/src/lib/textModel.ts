// The model that reads words is mostly one table, with a row of numbers for
// each of its 256,000 pieces of words. A search needs a few of those rows,
// so the table stays on the disk, and the model is loaded without it: it is
// handed the rows of the search instead. That is 50 MB in memory, not 2.5 GB.
import fs from "node:fs";
import { field, fieldsOf, numberField, type Field } from "./protobuf";

// what the parts of an ONNX file are numbered
const MODEL_GRAPH = 7;
const GRAPH_INITIALIZER = 5;
const GRAPH_INPUT = 11;
const TENSOR = { dims: 1, type: 2, name: 8, data: 9 };
const FLOAT16 = 10;

/** what the table is called in the model, and so what its rows are handed over as */
export const TABLE = "text_model.embeddings.token_embedding.weight";

/** the model's file up to the table, which is near its beginning, is never longer than this */
const BEFORE_TABLE = 4 * 1024 * 1024;

export class TextModel {
    private constructor(
        private readonly file: string,
        /** the model, without its table */
        readonly model: Uint8Array,
        private readonly table: { at: number; rows: number; width: number },
    ) {}

    static async open(file: string): Promise<TextModel> {
        const handle = await fs.promises.open(file);
        try {
            const { size } = await handle.stat();
            const head = Buffer.alloc(Math.min(BEFORE_TABLE, size));
            await handle.read(head, 0, head.length, 0);
            const found = findTable(head, size);
            const rest = Buffer.alloc(size - found.end);
            await handle.read(rest, 0, rest.length, found.end);

            // the graph is as it was, but the table is handed to it
            const shape = field(2, field(1, field(2, Buffer.from("rows"))), field(1, numberField(1, found.width)));
            const input = field(GRAPH_INPUT, field(1, Buffer.from(TABLE)), field(2, field(1, numberField(1, FLOAT16), shape)));
            const graphRest = rest.subarray(0, found.graph.end - found.end);
            const model = Buffer.concat([
                head.subarray(0, found.graph.at),
                field(MODEL_GRAPH, head.subarray(found.graph.start, found.at), graphRest, input),
                rest.subarray(graphRest.length),
            ]);
            return new TextModel(file, model, { at: found.data, rows: found.rows, width: found.width });
        } finally {
            await handle.close();
        }
    }

    /** The table's rows for some pieces, one after another, as 16-bit numbers. */
    async rows(ids: readonly number[]): Promise<{ data: Uint16Array<ArrayBuffer>; width: number }> {
        const { at, rows, width } = this.table;
        const data = new Uint16Array(ids.length * width);
        const handle = await fs.promises.open(this.file);
        try {
            for (const [i, id] of ids.entries()) {
                if (id >= rows) throw new Error(`The search model has no piece ${id}.`);
                await handle.read(new Uint8Array(data.buffer, i * width * 2, width * 2), 0, width * 2, at + id * width * 2);
            }
        } finally {
            await handle.close();
        }
        return { data, width };
    }
}

/**
 * Where the table is in a file this long, of which `head` is the beginning:
 * the graph it's in, the field it is, and where its first row begins.
 */
function findTable(head: Buffer, size: number): { graph: Field; at: number; end: number; data: number; rows: number; width: number } {
    for (const graph of fieldsOf(head, 0, size)) {
        if (graph.number !== MODEL_GRAPH) continue;
        for (const { number, at, start, end } of fieldsOf(head, graph.start, graph.end)) {
            if (number !== GRAPH_INITIALIZER) continue;
            const dims: number[] = [];
            let type = 0;
            let name = "";
            for (const one of fieldsOf(head, start, end)) {
                if (one.number === TENSOR.dims) dims.push(one.value);
                else if (one.number === TENSOR.type) type = one.value;
                else if (one.number === TENSOR.name) name = head.toString("utf8", one.start, one.end);
                else if (one.number === TENSOR.data && name === TABLE) {
                    const [rows = 0, width = 0] = dims;
                    if (type !== FLOAT16 || one.end - one.start !== rows * width * 2) break;
                    return { graph, at, end, data: one.start, rows, width };
                }
            }
        }
    }
    throw new Error("The search model isn't one Drive can read.");
}
