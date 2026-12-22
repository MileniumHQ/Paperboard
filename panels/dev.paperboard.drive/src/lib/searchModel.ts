// The model that puts photos and words side by side: Google's SigLIP 2
// (base, patch32, 256 pixels), which knows many languages. Each computer
// downloads it when search by description is turned on. Photos and words have
// to be read by the same one, so another model gets packages of other names.

/** Its packages in Paperboard's registry, the file each holds, and how many bytes that is (services/origami/scripts/update-siglip2.ts). */
export const MODEL_PACKAGES = {
    photos: { name: "siglip2-base-patch32-256-vision", file: "vision.onnx", bytes: 69_938_403 },
    words: { name: "siglip2-base-patch32-256-text", file: "text.onnx", bytes: 442_779_433 },
    pieces: { name: "siglip2-tokenizer", file: "tokenizer.model", bytes: 4_241_003 },
} as const;

/** Where each file of the model is on this computer. */
export type ModelFiles = Record<keyof typeof MODEL_PACKAGES, string>;

export const MODEL_BYTES = Object.values(MODEL_PACKAGES).reduce((sum, { bytes }) => sum + bytes, 0);

/** The numbers a photo or some words are described by. */
export const DIMENSIONS = 768;
/** the photo it looks at is a square of this many pixels, however long its sides were */
export const PHOTO_EDGE = 256;
/** it reads this many pieces of words, and no more */
export const MOST_PIECES = 64;

/** What the thread is asked (describeWorker.ts): to describe a photo's file, or some words, with the model in these files. */
export type DescribeJob = { model: ModelFiles } & ({ photo: string; orientation: number } | { words: string });

/** What a failure of the thread is about, when it's the photo's and not the model's: it can't be read just now, or it holds no picture. */
export const UNREAD = "unread";
export const NO_PICTURE = "no-picture";
