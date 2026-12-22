// Describes photos, and the words of a search, in the same numbers, on a
// thread the service starts (lib/descriptions.ts). It is built beside the
// service. The model runs in WebAssembly, so one build of it works on every
// computer.
import fs from "node:fs";
import * as ort from "onnxruntime-web/wasm";
import runtimeWasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm" with { type: "file" };
import { drawPixels, readAsset } from "./lib/pixels";
import { MOST_PIECES, NO_PICTURE, PHOTO_EDGE, UNREAD, type DescribeJob, type ModelFiles } from "./lib/searchModel";
import { TABLE, TextModel } from "./lib/textModel";
import { JobError, serveJobs } from "./lib/thread";
import { WordPieces } from "./lib/wordPieces";

ort.env.wasm.wasmBinary = readAsset(runtimeWasm);
// the rest of the computer's processors are for everything else it does
ort.env.wasm.numThreads = 1;

let photos: Promise<ort.InferenceSession> | null = null;
let words: Promise<{ session: ort.InferenceSession; text: TextModel; pieces: WordPieces }> | null = null;

const openPhotos = async ({ photos }: ModelFiles) => ort.InferenceSession.create(await fs.promises.readFile(photos));
async function openWords(files: ModelFiles) {
    const text = await TextModel.open(files.words);
    return { session: await ort.InferenceSession.create(text.model), text, pieces: new WordPieces(await fs.promises.readFile(files.pieces)) };
}

serveJobs(async (job: DescribeJob) => ("photo" in job ? describePhoto(job) : describeWords(job)));

/** 768 numbers from -127 to 127: how a photo looks is in how they compare, not in how big they are. */
async function describePhoto({ model, photo, orientation }: Extract<DescribeJob, { photo: string }>): Promise<Int8Array<ArrayBuffer>> {
    const session = await (photos ??= openPhotos(model));
    const file = await fs.promises.readFile(photo).catch((err: Error) => {
        throw new JobError(err.message, UNREAD);
    });
    const { data } = await drawPixels(file, orientation, () => ({ width: PHOTO_EDGE, height: PHOTO_EDGE }), false).catch((err: unknown) => {
        throw new JobError(err instanceof Error ? err.message : String(err), NO_PICTURE);
    });
    // each colour on its own, from -1 to 1
    const pixels = PHOTO_EDGE * PHOTO_EDGE;
    const colours = new Float32Array(3 * pixels);
    for (let i = 0; i < pixels; i++) for (let c = 0; c < 3; c++) colours[c * pixels + i] = data[i * 4 + c]! / 127.5 - 1;
    const described = await run(session, { pixel_values: new ort.Tensor("float32", colours, [1, 3, PHOTO_EDGE, PHOTO_EDGE]) });
    const most = described.reduce((so, one) => Math.max(so, Math.abs(one)), 0);
    return Int8Array.from(described, (one) => Math.round((one / most) * 127));
}

async function describeWords({ model, words: asked }: Extract<DescribeJob, { words: string }>): Promise<Float32Array<ArrayBuffer>> {
    const { session, text, pieces } = await (words ??= openWords(model));
    // row 0 is what the empty places after the words are filled with
    const ids = [0, ...pieces.encode(asked, MOST_PIECES)];
    const { data, width } = await text.rows(ids);
    const places = new BigInt64Array(MOST_PIECES);
    for (let i = 1; i < ids.length; i++) places[i - 1] = BigInt(i);
    return Float32Array.from(await run(session, { input_ids: new ort.Tensor("int64", places, [1, MOST_PIECES]), [TABLE]: new ort.Tensor("float16", data, [ids.length, width]) }));
}

async function run(session: ort.InferenceSession, feeds: Record<string, ort.Tensor>): Promise<Float32Array> {
    const { pooler_output: out } = await session.run(feeds, ["pooler_output"]);
    if (!(out?.data instanceof Float32Array)) throw new Error("The search model gave no answer.");
    return out.data;
}
