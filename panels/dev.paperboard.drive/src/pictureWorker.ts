// Draws photos smaller, on a thread the service starts (lib/pictures.ts). It
// is built beside the service.
import fs from "node:fs";
import { PhotonImage } from "@cf-wasm/photon/others";
import { drawPixels, type Pixels, type Size } from "./lib/pixels";
import { serveJobs } from "./lib/thread";

/** Where something is in a photo, in parts of it from 0 to 1. */
export interface Part {
    left: number;
    top: number;
    width: number;
    height: number;
}

/** A photo to draw smaller, as a JPEG. */
export type PictureJob = {
    file: string;
    /** the most pixels of a side */
    edge: number;
    /** how its pixels are turned, as EXIF numbers it */
    orientation: number;
    /** a square cut from its middle, all of it, or a square around a part of it */
} & ({ shape: "square" | "whole" } | { shape: "part"; part: Part });

/** how much of what's around a part shows with it */
const AROUND = 1.7;

const JPEG_QUALITY = 82;

serveJobs(async ({ file, edge, orientation, ...job }: PictureJob) => {
    // what's cut out has to be that big: a photo is never drawn bigger than it is
    const sideOf = (whole: Size) => {
        if (job.shape !== "part") return Math[job.shape === "square" ? "min" : "max"](whole.width, whole.height);
        const [width, height] = orientation >= 5 ? [whole.height, whole.width] : [whole.width, whole.height];
        return Math.min(width, height, Math.max(job.part.width * width, job.part.height * height) * AROUND);
    };
    const drawn = await drawPixels(
        fs.readFileSync(file),
        orientation,
        (whole) => {
            const scale = Math.min(1, edge / sideOf(whole));
            return { width: Math.max(1, Math.round(whole.width * scale)), height: Math.max(1, Math.round(whole.height * scale)) };
        },
        job.shape === "square",
    );
    const { data, width, height } = job.shape === "part" ? around(drawn, job.part) : drawn;
    const upright = new PhotonImage(data, width, height);
    try {
        return Uint8Array.from(upright.get_bytes_jpeg(JPEG_QUALITY));
    } finally {
        upright.free();
    }
});

/** A square around a part of a picture, moved to be all inside it. */
function around({ data, width, height }: Pixels, part: Part): Pixels {
    const side = Math.max(1, Math.round(Math.min(width, height, Math.max(part.width * width, part.height * height) * AROUND)));
    const from = (middle: number, whole: number) => Math.round(Math.min(whole - side, Math.max(0, middle - side / 2)));
    const left = from((part.left + part.width / 2) * width, width);
    const top = from((part.top + part.height / 2) * height, height);
    const out = new Uint8Array(side * side * 4);
    for (let y = 0; y < side; y++) out.set(data.subarray(((top + y) * width + left) * 4, ((top + y) * width + left + side) * 4), y * side * 4);
    return { data: out, width: side, height: side };
}
