// All the models photos are recognized with, and what the thread that runs
// them (recognizeWorker.ts) is asked.
import { FACE_PACKAGES, type FaceModelFiles } from "./faceModel";
import { MODEL_PACKAGES, type ModelFiles } from "./searchModel";

/** Their packages in Paperboard's registry, each with the file it holds and how many bytes that is. */
export const PACKAGES = { ...FACE_PACKAGES, ...MODEL_PACKAGES } as const;
export const PACKAGES_BYTES = Object.values(PACKAGES).reduce((sum, { bytes }) => sum + bytes, 0);

/** Where each file is on this computer. */
export type RecognizeFiles = FaceModelFiles & ModelFiles;

/** To look at a photo's file, or to describe some words, with the models in these files. */
export type RecognizeJob = { files: RecognizeFiles } & ({ photo: string; orientation: number } | { words: string });

/** What a failure of the thread is about, when it's the photo's and not the models': it can't be read just now, or it holds no picture. */
export const UNREAD = "unread";
export const NO_PICTURE = "no-picture";
