// Draws photos smaller, on a thread the service starts (lib/pictures.ts). It
// is built beside the service.
import fs from "node:fs";
import { PhotonImage } from "@cf-wasm/photon/others";
import { drawPixels } from "./lib/pixels";
import { serveJobs } from "./lib/thread";

/** A photo to draw smaller, as a JPEG. */
export interface PictureJob {
    file: string;
    /** a square of this many pixels, cut from its middle; or all of it, no longer than this on either side */
    shape: "square" | "whole";
    edge: number;
    /** how its pixels are turned, as EXIF numbers it */
    orientation: number;
}

const JPEG_QUALITY = 82;

serveJobs(async ({ file, shape, edge, orientation }: PictureJob) => {
    const { data, width, height } = await drawPixels(
        fs.readFileSync(file),
        orientation,
        (whole) => {
            // a square is as wide as the photo's shorter side; a photo is never drawn bigger than it is
            const scale = Math.min(1, edge / Math[shape === "square" ? "min" : "max"](whole.width, whole.height));
            return { width: Math.max(1, Math.round(whole.width * scale)), height: Math.max(1, Math.round(whole.height * scale)) };
        },
        shape === "square",
    );
    const upright = new PhotonImage(data, width, height);
    try {
        return Uint8Array.from(upright.get_bytes_jpeg(JPEG_QUALITY));
    } finally {
        upright.free();
    }
});
