// Publishes the models Drive finds people and pets in photos with, and tells
// them apart by. bun run update:face-models -- --dry-run prints without writing.
// YuNet (MIT) finds faces and SFace (Apache-2.0) tells them apart; YOLOX-s
// (Apache-2.0) finds cats and dogs, all three from OpenCV's model zoo.
// open-noodle's pet-recognition-small (Apache-2.0: DINOv2-small with a
// projection trained on CC0 and CC BY photos) tells pets apart. Each comes as
// ONNX from Hugging Face at a pinned commit, weights and no code.
// Trust: each file is pinned below by the sha256 Hugging Face lists for it,
// taken after running the files; any change refuses the record.
// What Drive described with one model only compares with the same model:
// another needs a package of another name, never a new version of these. The
// names, files and sizes are also in Drive's src/lib/faceModel.ts.
import { fetchHashed } from "./lib/download";
import { runUpdater, settle } from "./lib/cli";
import { assertValidRecord, PLATFORM_KEYS, type PackageRecord } from "./lib/records";

const YUNET = "opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310";
const SFACE = "opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524";
const YOLOX = "opencv/object_detection_yolox/resolve/78c368f74ce73ee28fc7a1be418a598c71b58b52";
const PETS = "open-noodle/pet-recognition-small/resolve/9dd4c915be29a81b116b3e30eb996c59d0e7ede0";

export const FACE_MODEL_FILES = [
    { name: "yunet-face-detector", version: "1.0.0", from: `${YUNET}/face_detection_yunet_2023mar.onnx`, file: "model.onnx", sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4" },
    { name: "sface-face-recognition", version: "1.0.0", from: `${SFACE}/face_recognition_sface_2021dec.onnx`, file: "model.onnx", sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79" },
    { name: "yolox-s-object-detector", version: "1.0.0", from: `${YOLOX}/object_detection_yolox_2022nov.onnx`, file: "model.onnx", sha256: "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063" },
    { name: "dinov2-small-pet-recognition", version: "1.0.0", from: `${PETS}/recognition/model.onnx`, file: "model.onnx", sha256: "6a5e2373ab348bed588cef4072f3914ca9c8bacde3e8d0651019e8dad86b24ba" },
] as const;
type FaceModelFile = (typeof FACE_MODEL_FILES)[number];

export const faceModelUrl = ({ from }: FaceModelFile) => `https://huggingface.co/${from}`;

export function buildFaceModelRecord(file: FaceModelFile, download: { sha256: string; size: number }): PackageRecord {
    if (download.sha256 !== file.sha256) throw new Error(`${file.name}: sha256 differs from reviewed pin (${download.sha256})`);
    // the same file for every computer
    const platform = { url: faceModelUrl(file), ...download, recipe: { unpack: "file" as const, take: { [`bin/${file.file}`]: "file" } } };
    const record: PackageRecord = { name: file.name, version: file.version, platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, platform])) };
    assertValidRecord(record);
    return record;
}

export async function buildLatestFaceModelRecord(file: FaceModelFile, fetchFn: typeof fetch = fetch): Promise<PackageRecord> {
    return buildFaceModelRecord(file, await fetchHashed(faceModelUrl(file), fetchFn, 15 * 60_000));
}

if (import.meta.main) {
    runUpdater(() => Promise.all(FACE_MODEL_FILES.map((file) => settle(file.name, () => buildLatestFaceModelRecord(file)))));
}
