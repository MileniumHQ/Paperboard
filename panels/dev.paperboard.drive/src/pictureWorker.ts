// Draws photos smaller, on a thread of its own: a big one takes a good part
// of a second, and Drive answers everything else meanwhile. It is built
// beside the service, which starts it (lib/pictures.ts). The decoders are
// WebAssembly, so they draw the same on every computer, whether Node or Bun
// runs the service.
import fs from "node:fs";
import path from "node:path";
import { parentPort } from "node:worker_threads";
import { initPhoton, PhotonImage, resize, SamplingFilter } from "@cf-wasm/photon/others";
import photonWasm from "@cf-wasm/photon/photon.wasm" with { type: "file" };
import libheif, { type HeifLibrary } from "libheif-js/libheif-wasm/libheif.js";
import heifWasm from "libheif-js/libheif-wasm/libheif.wasm" with { type: "file" };

/** A photo to draw smaller. */
export interface PictureJob {
    id: number;
    file: string;
    /** a square of this many pixels, cut from its middle; or all of it, no longer than this on either side */
    shape: "square" | "whole";
    edge: number;
    /** how its pixels are turned, as EXIF numbers it */
    orientation: number;
}
/** The JPEG, or why there is none. */
export type PictureAnswer = { id: number; jpeg: Uint8Array<ArrayBuffer> } | { id: number; error: string };

const JPEG_QUALITY = 82;

/** built, an asset is named by its path from this file; run from source, by its whole path */
const asset = (file: string) => fs.readFileSync(path.resolve(import.meta.dirname, file));

initPhoton.sync({ module: new WebAssembly.Module(asset(photonWasm)) });
let heif: HeifLibrary | null = null;

const port = parentPort;
if (!port) throw new Error("This draws pictures for Drive's service, which starts it.");
port.on("message", async (job: PictureJob) => {
    let answer: PictureAnswer;
    try {
        answer = { id: job.id, jpeg: await draw(job) };
    } catch (err) {
        // the service hears why, and starts a new thread for the next
        answer = { id: job.id, error: err instanceof Error ? err.message : String(err) };
    }
    port.postMessage(answer, "jpeg" in answer ? [answer.jpeg.buffer] : []);
});

const isHeif = (data: Buffer) => data.toString("latin1", 4, 8) === "ftyp";

async function decode(data: Buffer): Promise<PhotonImage> {
    if (!isHeif(data)) return PhotonImage.new_from_byteslice(data);
    heif ??= libheif({ wasmBinary: asset(heifWasm) });
    const images = new heif.HeifDecoder().decode(data);
    const image = images[0];
    if (!image) throw new Error("It holds no picture.");
    try {
        const width = image.get_width();
        const height = image.get_height();
        const pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
        const drawn = await new Promise((resolve) => image.display(pixels, resolve));
        if (!drawn) throw new Error("It couldn't be decoded.");
        return new PhotonImage(new Uint8Array(pixels.data.buffer), width, height);
    } finally {
        for (const one of images) one.free();
    }
}

async function draw({ file, shape, edge, orientation }: PictureJob): Promise<Uint8Array<ArrayBuffer>> {
    const whole = await decode(fs.readFileSync(file));
    let small: PhotonImage;
    let width = whole.get_width();
    let height = whole.get_height();
    try {
        // a square is as wide as the photo's shorter side; a photo is never drawn bigger than it is
        const scale = Math.min(1, edge / (shape === "square" ? Math.min(width, height) : Math.max(width, height)));
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
        small = resize(whole, width, height, SamplingFilter.Triangle);
    } finally {
        whole.free();
    }
    let pixels: Uint8Array;
    try {
        pixels = small.get_raw_pixels();
    } finally {
        small.free();
    }
    const side = Math.min(width, height);
    const cut = shape === "square" ? { x: (width - side) >> 1, y: (height - side) >> 1, width: side, height: side } : { x: 0, y: 0, width, height };
    const upright = new PhotonImage(...turn(pixels, width, cut, orientation));
    try {
        return Uint8Array.from(upright.get_bytes_jpeg(JPEG_QUALITY));
    } finally {
        upright.free();
    }
}

/** Cuts a part out of a picture and stands it upright, on white where it's see-through: a JPEG has no see-through. */
export function turn(pixels: Uint8Array, width: number, cut: { x: number; y: number; width: number; height: number }, orientation: number): [Uint8Array, number, number] {
    const onSide = orientation >= 5;
    const [w, h] = onSide ? [cut.height, cut.width] : [cut.width, cut.height];
    const out = new Uint8Array(w * h * 4);
    // EXIF's eight turns: whether it's mirrored across and down once its sides are where they go
    const acrossBack = orientation === 2 || orientation === 3 || orientation === 7 || orientation === 8;
    const downBack = orientation === 3 || orientation === 4 || orientation === 6 || orientation === 7;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let [fromX, fromY] = onSide ? [y, x] : [x, y];
            if (acrossBack) fromX = cut.width - 1 - fromX;
            if (downBack) fromY = cut.height - 1 - fromY;
            const from = ((fromY + cut.y) * width + fromX + cut.x) * 4;
            const to = (y * w + x) * 4;
            const alpha = pixels[from + 3]! / 255;
            for (let c = 0; c < 3; c++) out[to + c] = pixels[from + c]! * alpha + 255 * (1 - alpha);
            out[to + 3] = 255;
        }
    }
    return [out, w, h];
}
