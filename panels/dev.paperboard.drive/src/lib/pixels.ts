// A photo's pixels, drawn smaller and standing upright. The decoders are
// WebAssembly, so they draw the same on every computer, whether Node or Bun
// runs the service. A big photo takes a good part of a second: only the
// threads import this.
import fs from "node:fs";
import path from "node:path";
import { initPhoton, PhotonImage, resize, SamplingFilter } from "@cf-wasm/photon/others";
import photonWasm from "@cf-wasm/photon/photon.wasm" with { type: "file" };
import libheif, { type HeifLibrary } from "libheif-js/libheif-wasm/libheif.js";
import heifWasm from "libheif-js/libheif-wasm/libheif.wasm" with { type: "file" };

/** Reads an asset: built, it's named by its path from the script; run from source, by its whole path. */
export const readAsset = (file: string) => fs.readFileSync(path.resolve(import.meta.dirname, file));

initPhoton.sync({ module: new WebAssembly.Module(readAsset(photonWasm)) });
let heif: HeifLibrary | null = null;

export interface Size {
    width: number;
    height: number;
}
/** Red, green, blue and an alpha that's always full, for each pixel. */
export interface Pixels extends Size {
    data: Uint8Array;
}

const isHeif = (data: Buffer) => data.toString("latin1", 4, 8) === "ftyp";

async function decode(data: Buffer): Promise<PhotonImage> {
    if (!isHeif(data)) return PhotonImage.new_from_byteslice(data);
    heif ??= libheif({ wasmBinary: readAsset(heifWasm) });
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

/**
 * Draws a photo at the size `sizeOf` gives for its own, and cuts a square
 * from the middle of that when it's `square`. `orientation` is how its pixels
 * are turned, as EXIF numbers it.
 */
export async function drawPixels(photo: Buffer, orientation: number, sizeOf: (whole: Size) => Size, square: boolean): Promise<Pixels> {
    const whole = await decode(photo);
    let small: PhotonImage;
    let size: Size;
    try {
        size = sizeOf({ width: whole.get_width(), height: whole.get_height() });
        small = resize(whole, size.width, size.height, SamplingFilter.Triangle);
    } finally {
        whole.free();
    }
    let pixels: Uint8Array;
    try {
        pixels = small.get_raw_pixels();
    } finally {
        small.free();
    }
    const { width, height } = size;
    const side = Math.min(width, height);
    const cut = square ? { x: (width - side) >> 1, y: (height - side) >> 1, width: side, height: side } : { x: 0, y: 0, width, height };
    return turn(pixels, width, cut, orientation);
}

/** An upright picture, drawn smaller. */
export function shrink({ data, width, height }: Pixels, to: Size): Pixels {
    const whole = new PhotonImage(data, width, height);
    try {
        const small = resize(whole, to.width, to.height, SamplingFilter.Triangle);
        try {
            return { data: small.get_raw_pixels(), ...to };
        } finally {
            small.free();
        }
    } finally {
        whole.free();
    }
}

/** Cuts a part out of a picture and stands it upright, on white where it's see-through: a photo has no see-through. */
function turn(pixels: Uint8Array, width: number, cut: Size & { x: number; y: number }, orientation: number): Pixels {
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
    return { data: out, width: w, height: h };
}
