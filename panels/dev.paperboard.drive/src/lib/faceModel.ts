// The models that find people and pets in photos and tell them apart. Each
// computer downloads them when that is turned on. What one describes only
// compares with its own, so another model gets a package of another name.

/** Their packages in Paperboard's registry, the file each holds, and how many bytes that is (services/origami/scripts/update-face-models.ts). */
export const FACE_PACKAGES = {
    findFaces: { name: "yunet-face-detector", file: "model.onnx", bytes: 232_589 },
    tellFaces: { name: "sface-face-recognition", file: "model.onnx", bytes: 38_696_353 },
    findPets: { name: "yolox-s-object-detector", file: "model.onnx", bytes: 35_858_002 },
    tellPets: { name: "dinov2-small-pet-recognition", file: "model.onnx", bytes: 89_227_604 },
} as const;

/** Where each model is on this computer. */
export type FaceModelFiles = Record<keyof typeof FACE_PACKAGES, string>;

export const FACE_BYTES = Object.values(FACE_PACKAGES).reduce((sum, { bytes }) => sum + bytes, 0);

/** the picture of a photo that's looked through is at most this long on its longer side; a smaller photo stays as it is */
export const FACE_EDGE = 1280;
/** how sure the detectors must be */
export const LEAST_FACE_SURE = 0.75;
export const LEAST_PET_SURE = 0.6;
/** a face whose longer side, or a pet whose shorter side, has fewer pixels of that picture than this can't be told apart */
export const LEAST_FACE_SIDE = 40;
export const LEAST_PET_SIDE = 64;
/** the most people, and the most pets, taken from one photo: the surest ones */
export const MOST_FACES = 32;

/** how many numbers a person's face is described by, and a pet */
export const FACE_NUMBERS = 128;
export const PET_NUMBERS = 512;
