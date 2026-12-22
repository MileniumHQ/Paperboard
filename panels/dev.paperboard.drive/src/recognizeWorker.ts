// Looks at photos on a thread the service starts (lib/recognition.ts): it
// describes each in the same numbers as the words of a search, and finds the
// people and pets in it. It is built beside the service. The models run in
// WebAssembly, so one build of them works on every computer.
import fs from "node:fs";
import * as ort from "onnxruntime-web/wasm";
import runtimeWasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm" with { type: "file" };
import { FACE_EDGE } from "./lib/faceModel";
import { findFaces, openFaceModels, type Face, type FaceModels } from "./lib/faces";
import { drawPixels, readAsset, shrink, type Pixels } from "./lib/pixels";
import { NO_PICTURE, UNREAD, type RecognizeFiles, type RecognizeJob } from "./lib/recognizeModels";
import { MOST_PIECES, PHOTO_EDGE } from "./lib/searchModel";
import { TABLE, TextModel } from "./lib/textModel";
import { JobError, serveJobs } from "./lib/thread";
import { WordPieces } from "./lib/wordPieces";

ort.env.wasm.wasmBinary = readAsset(runtimeWasm);
// the rest of the computer's processors are for everything else it does
ort.env.wasm.numThreads = 1;

let photos: Promise<{ session: ort.InferenceSession; faces: FaceModels }> | null = null;
let words: Promise<{ session: ort.InferenceSession; text: TextModel; pieces: WordPieces }> | null = null;

const openPhotos = async (files: RecognizeFiles) => ({ session: await ort.InferenceSession.create(await fs.promises.readFile(files.photos)), faces: await openFaceModels(files) });
async function openWords(files: RecognizeFiles) {
    const text = await TextModel.open(files.words);
    return { session: await ort.InferenceSession.create(text.model), text, pieces: new WordPieces(await fs.promises.readFile(files.pieces)) };
}

serveJobs(async (job: RecognizeJob) => ("photo" in job ? lookAt(job) : describeWords(job)));

/** What a photo shows: numbers to find it by, and everyone in it. */
export interface Seen {
    /** 768 numbers from -127 to 127: how a photo looks is in how they compare, not in how big they are */
    numbers: Int8Array<ArrayBuffer>;
    faces: Face[];
}

async function lookAt({ files, photo, orientation }: Extract<RecognizeJob, { photo: string }>): Promise<Seen> {
    const { session, faces } = await (photos ??= openPhotos(files));
    const file = await fs.promises.readFile(photo).catch((err: Error) => {
        throw new JobError(err.message, UNREAD);
    });
    const fit = (width: number, height: number) => Math.min(1, FACE_EDGE / Math.max(width, height));
    const picture = await drawPixels(file, orientation, ({ width, height }) => ({ width: Math.max(1, Math.round(width * fit(width, height))), height: Math.max(1, Math.round(height * fit(width, height))) }), false).catch((err: unknown) => {
        throw new JobError(err instanceof Error ? err.message : String(err), NO_PICTURE);
    });
    return { numbers: await describePhoto(session, picture), faces: await findFaces(picture, faces) };
}

async function describePhoto(session: ort.InferenceSession, picture: Pixels): Promise<Int8Array<ArrayBuffer>> {
    const { data } = shrink(picture, { width: PHOTO_EDGE, height: PHOTO_EDGE });
    // each colour on its own, from -1 to 1
    const pixels = PHOTO_EDGE * PHOTO_EDGE;
    const colours = new Float32Array(3 * pixels);
    for (let i = 0; i < pixels; i++) for (let c = 0; c < 3; c++) colours[c * pixels + i] = data[i * 4 + c]! / 127.5 - 1;
    const described = await run(session, { pixel_values: new ort.Tensor("float32", colours, [1, 3, PHOTO_EDGE, PHOTO_EDGE]) });
    const most = described.reduce((so, one) => Math.max(so, Math.abs(one)), 0);
    return Int8Array.from(described, (one) => Math.round((one / most) * 127));
}

async function describeWords({ files, words: asked }: Extract<RecognizeJob, { words: string }>): Promise<Float32Array<ArrayBuffer>> {
    const { session, text, pieces } = await (words ??= openWords(files));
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
