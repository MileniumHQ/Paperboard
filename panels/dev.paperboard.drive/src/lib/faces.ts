// Finds the people, cats and dogs in a photo and describes each one in
// numbers that are near for the same one and far for another (groups.ts puts
// them together). Runs on the recognizing thread (recognizeWorker.ts).
//
// People: YuNet finds each face and five points of it, the face is turned and
// scaled so those points are where SFace expects them, and SFace describes it.
// Pets: YOLOX finds each cat and dog, and the pet model describes what's in
// the box.
import fs from "node:fs";
import * as ort from "onnxruntime-web/wasm";
import { LEAST_FACE_SIDE, LEAST_FACE_SURE, LEAST_PET_SIDE, LEAST_PET_SURE, MOST_FACES, type FaceModelFiles } from "./faceModel";
import type { Kind } from "./groups";
import type { Pixels } from "./pixels";

export interface Face {
    kind: Kind;
    /** where it is, in parts of the photo from 0 to 1 */
    box: { left: number; top: number; width: number; height: number };
    /** how sure the detector is, from 0 to 1 */
    sure: number;
    /** what it looks like, from -127 to 127: only how two compare means anything */
    numbers: Int8Array<ArrayBuffer>;
}

export type FaceModels = Record<keyof FaceModelFiles, ort.InferenceSession>;

export async function openFaceModels(files: FaceModelFiles): Promise<FaceModels> {
    // YOLOX and YuNet list weights as inputs, which the runtime warns about on every start
    const open = async (file: string) => ort.InferenceSession.create(await fs.promises.readFile(file), { logSeverityLevel: 3 });
    // one at a time: opening them together needs all their files in memory at once
    return { findFaces: await open(files.findFaces), tellFaces: await open(files.tellFaces), findPets: await open(files.findPets), tellPets: await open(files.tellPets) };
}

/** Everyone in an upright picture of the photo, at most FACE_EDGE along its longer side. */
export async function findFaces(picture: Pixels, models: FaceModels): Promise<Face[]> {
    // pets first: the face finder takes some of their heads for people's
    const animals = await pets(picture, models);
    return [...(await people(picture, animals, models)), ...animals];
}

/** both detectors look at a square of this many pixels, the picture at its top left */
const DETECT_EDGE = 640;

interface Found {
    /** in pixels of the picture */
    left: number;
    top: number;
    width: number;
    height: number;
    sure: number;
}

/** a face this sure is a person's even where a pet is, as when someone holds one close */
const SURELY_A_PERSON = 0.9;

async function people(picture: Pixels, animals: readonly Face[], models: FaceModels): Promise<Face[]> {
    const { input, scale } = letterbox(picture, 0, true);
    const out = await models.findFaces.run({ input });
    const found: (Found & { points: number[] })[] = [];
    for (const stride of [8, 16, 32]) {
        const cls = floats(out, `cls_${stride}`);
        const obj = floats(out, `obj_${stride}`);
        const boxes = floats(out, `bbox_${stride}`);
        const points = floats(out, `kps_${stride}`);
        const across = DETECT_EDGE / stride;
        for (let i = 0; i < cls.length; i++) {
            const sure = Math.sqrt(clamp(cls[i]!) * clamp(obj[i]!));
            if (sure < LEAST_FACE_SURE) continue;
            const x = i % across;
            const y = Math.floor(i / across);
            const back = stride / scale;
            const width = Math.exp(boxes[i * 4 + 2]!) * back;
            const height = Math.exp(boxes[i * 4 + 3]!) * back;
            // a face of a few pixels says nothing about whose it is
            if (Math.max(width, height) < LEAST_FACE_SIDE) continue;
            found.push({
                left: (x + boxes[i * 4]!) * back - width / 2,
                top: (y + boxes[i * 4 + 1]!) * back - height / 2,
                width,
                height,
                sure,
                points: Array.from({ length: 10 }, (_, p) => (points[i * 10 + p]! + (p % 2 ? y : x)) * back),
            });
        }
    }
    const faces: Face[] = [];
    for (const one of apart(found, 0.3)) {
        const box = partsOf(picture, one);
        if (one.sure < SURELY_A_PERSON && animals.some((animal) => covered(box, animal.box) > 0.7)) continue;
        // SFace takes red, green and blue as they are, from 0 to 255
        const { fc1 } = await models.tellFaces.run({ data: align(picture, one.points) });
        faces.push({ kind: "person", box, sure: one.sure, numbers: toBytes(fc1) });
    }
    return faces;
}

/** YOLOX's numbers for the two animals, among the 80 things it knows. */
const PETS = { cat: 15, dog: 16 } as const;
/** the pet model looks at a square of this many pixels, its colours measured from these, as DINOv2 was taught */
const PET_EDGE = 224;
const MEANS = [0.485, 0.456, 0.406];
const SPREADS = [0.229, 0.224, 0.225];

async function pets(picture: Pixels, models: FaceModels): Promise<Face[]> {
    const { input, scale } = letterbox(picture, 114, false);
    const out = floats(await models.findPets.run({ images: input }), "output");
    const found: (Found & { kind: "cat" | "dog" })[] = [];
    let row = 0;
    for (const stride of [8, 16, 32]) {
        const across = DETECT_EDGE / stride;
        for (let i = 0; i < across * across; i++, row += 85) {
            const obj = out[row + 4]!;
            if (obj < LEAST_PET_SURE) continue;
            const cat = out[row + 5 + PETS.cat]!;
            const dog = out[row + 5 + PETS.dog]!;
            const sure = obj * Math.max(cat, dog);
            if (sure < LEAST_PET_SURE) continue;
            const back = stride / scale;
            const width = Math.exp(out[row + 2]!) * back;
            const height = Math.exp(out[row + 3]!) * back;
            if (Math.min(width, height) < LEAST_PET_SIDE) continue;
            const x = (out[row]! + (i % across)) * back;
            const y = (out[row + 1]! + Math.floor(i / across)) * back;
            found.push({ kind: cat > dog ? "cat" : "dog", left: x - width / 2, top: y - height / 2, width, height, sure });
        }
    }
    const faces: Face[] = [];
    // one animal is often taken for both a cat and a dog: only the surer stays
    for (const one of apart(found, 0.45)) {
        const box = partsOf(picture, one);
        const region = { left: box.left * picture.width, top: box.top * picture.height, width: box.width * picture.width, height: box.height * picture.height };
        const colours = new Float32Array(3 * PET_EDGE * PET_EDGE);
        const across = region.width / PET_EDGE;
        const down = region.height / PET_EDGE;
        sample(picture, PET_EDGE, (x, y) => [region.left + x * across, region.top + y * down], Math.max(across, down), (at, c, value) => {
            colours[c * PET_EDGE * PET_EDGE + at] = (value / 255 - MEANS[c]!) / SPREADS[c]!;
        });
        const { embedding } = await models.tellPets.run({ input: new ort.Tensor("float32", colours, [1, 3, PET_EDGE, PET_EDGE]) });
        faces.push({ kind: one.kind, box, sure: one.sure, numbers: toBytes(embedding) });
    }
    return faces;
}

/** The picture shrunk to fit the detectors' square, with `fill` where it doesn't reach; `blueFirst` as YuNet was taught. */
function letterbox(picture: Pixels, fill: number, blueFirst: boolean): { input: ort.Tensor; scale: number } {
    const scale = Math.min(1, DETECT_EDGE / Math.max(picture.width, picture.height));
    const width = Math.round(picture.width * scale);
    const height = Math.round(picture.height * scale);
    const pixels = DETECT_EDGE * DETECT_EDGE;
    const colours = new Float32Array(3 * pixels).fill(fill);
    sample(picture, { width, height }, (x, y) => [x / scale, y / scale], 1 / scale, (at, c, value) => {
        const place = Math.floor(at / width) * DETECT_EDGE + (at % width);
        colours[(blueFirst ? 2 - c : c) * pixels + place] = value;
    });
    return { input: new ort.Tensor("float32", colours, [1, 3, DETECT_EDGE, DETECT_EDGE]), scale };
}

/** where SFace expects the eyes (as seen, left then right), nose and corners of the mouth, in its square of 112 */
const EXPECTED = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
const FACE_SQUARE = 112;

/** The face turned, scaled and moved so its five points are as near as they get to where they're expected. */
function align(picture: Pixels, points: readonly number[]): ort.Tensor {
    let fromX = 0;
    let fromY = 0;
    let toX = 0;
    let toY = 0;
    for (let i = 0; i < 10; i += 2) {
        fromX += EXPECTED[i]! / 5;
        fromY += EXPECTED[i + 1]! / 5;
        toX += points[i]! / 5;
        toY += points[i + 1]! / 5;
    }
    // the least-squares turn and scale from the square back to the picture
    let along = 0;
    let across = 0;
    let spread = 0;
    for (let i = 0; i < 10; i += 2) {
        const x = EXPECTED[i]! - fromX;
        const y = EXPECTED[i + 1]! - fromY;
        const u = points[i]! - toX;
        const v = points[i + 1]! - toY;
        along += x * u + y * v;
        across += x * v - y * u;
        spread += x * x + y * y;
    }
    const a = along / spread;
    const b = across / spread;
    const colours = new Float32Array(3 * FACE_SQUARE * FACE_SQUARE);
    sample(
        picture,
        FACE_SQUARE,
        (x, y) => [toX + a * (x - fromX) - b * (y - fromY), toY + b * (x - fromX) + a * (y - fromY)],
        Math.hypot(a, b),
        (at, c, value) => (colours[c * FACE_SQUARE * FACE_SQUARE + at] = value),
    );
    return new ort.Tensor("float32", colours, [1, 3, FACE_SQUARE, FACE_SQUARE]);
}

/**
 * Draws part of a picture: `from` says where in it a place of the drawing is,
 * and `step` how many of its pixels one of the drawing's covers, which are
 * averaged so that shrinking a lot doesn't skip any.
 */
function sample(
    { data, width, height }: Pixels,
    size: number | { width: number; height: number },
    from: (x: number, y: number) => [number, number],
    step: number,
    put: (at: number, colour: number, value: number) => void,
): void {
    const drawn = typeof size === "number" ? { width: size, height: size } : size;
    const each = Math.min(4, Math.max(1, Math.ceil(step - 0.01)));
    const sums = [0, 0, 0];
    for (let y = 0; y < drawn.height; y++) {
        for (let x = 0; x < drawn.width; x++) {
            sums.fill(0);
            for (let j = 0; j < each; j++) {
                for (let i = 0; i < each; i++) {
                    // between the four pixels around this spot
                    const [atX, atY] = from(x + (i + 0.5) / each, y + (j + 0.5) / each);
                    const px = Math.min(width - 1, Math.max(0, atX - 0.5));
                    const py = Math.min(height - 1, Math.max(0, atY - 0.5));
                    const left = Math.floor(px);
                    const top = Math.floor(py);
                    const right = Math.min(width - 1, left + 1);
                    const bottom = Math.min(height - 1, top + 1);
                    const dx = px - left;
                    const dy = py - top;
                    for (let c = 0; c < 3; c++) {
                        const upper = data[(top * width + left) * 4 + c]! * (1 - dx) + data[(top * width + right) * 4 + c]! * dx;
                        const lower = data[(bottom * width + left) * 4 + c]! * (1 - dx) + data[(bottom * width + right) * 4 + c]! * dx;
                        sums[c]! += upper * (1 - dy) + lower * dy;
                    }
                }
            }
            for (let c = 0; c < 3; c++) put(y * drawn.width + x, c, sums[c]! / (each * each));
        }
    }
}

/** How much of one box lies inside another, from 0 to 1. */
function covered(box: Face["box"], by: Face["box"]): number {
    const width = Math.min(box.left + box.width, by.left + by.width) - Math.max(box.left, by.left);
    const height = Math.min(box.top + box.height, by.top + by.height) - Math.max(box.top, by.top);
    return (Math.max(0, width) * Math.max(0, height)) / (box.width * box.height);
}

/** The surest of those that overlap more than `most`, at most MOST_FACES of them. */
function apart<T extends Found>(found: T[], most: number): T[] {
    const kept: T[] = [];
    for (const one of found.sort((a, b) => b.sure - a.sure)) {
        if (kept.length === MOST_FACES) break;
        const over = kept.some((other) => {
            const width = Math.min(one.left + one.width, other.left + other.width) - Math.max(one.left, other.left);
            const height = Math.min(one.top + one.height, other.top + other.height) - Math.max(one.top, other.top);
            const both = Math.max(0, width) * Math.max(0, height);
            return both / (one.width * one.height + other.width * other.height - both) > most;
        });
        if (!over) kept.push(one);
    }
    return kept;
}

function partsOf({ width, height }: Pixels, one: Found): Face["box"] {
    const left = Math.max(0, one.left / width);
    const top = Math.max(0, one.top / height);
    return { left, top, width: Math.min(1, (one.left + one.width) / width) - left, height: Math.min(1, (one.top + one.height) / height) - top };
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

function floats(out: ort.InferenceSession.OnnxValueMapType, name: string): Float32Array {
    const data = out[name]?.data;
    if (!(data instanceof Float32Array)) throw new Error("A model for finding people and pets gave no answer.");
    return data;
}

function toBytes(tensor: ort.OnnxValue | undefined): Int8Array<ArrayBuffer> {
    const data = tensor?.data;
    if (!(data instanceof Float32Array)) throw new Error("A model for telling people and pets apart gave no answer.");
    const most = data.reduce((so, one) => Math.max(so, Math.abs(one)), 0);
    if (most === 0) throw new Error("A model for telling people and pets apart gave only zeros.");
    return Int8Array.from(data, (one) => Math.round((one / most) * 127));
}
