// Publishes the SigLIP 2 model Drive searches photos by description with.
// bun run update:siglip2 -- --dry-run prints without writing.
// Google's model, Apache-2.0. The two halves come as ONNX from
// onnx-community's conversion, the tokenizer from Google's own repository,
// each at a pinned commit of Hugging Face. They hold weights and a word list,
// no code.
// Trust: each file is pinned below by the sha256 Hugging Face lists for it,
// taken after running the files; any change refuses the record.
// A photo and a search only meet in the same model, and Drive keeps what it
// described: another model needs packages of other names, never a new version
// of these. The names, files and sizes are also in Drive's
// src/lib/searchModel.ts.
import { fetchHashed } from "./lib/download";
import { runUpdater, settle } from "./lib/cli";
import { assertValidRecord, PLATFORM_KEYS, type PackageRecord } from "./lib/records";

const ONNX = "onnx-community/siglip2-base-patch32-256-ONNX/resolve/7efccb86b5b6601bfe9e14326e1c11b40b68d44c";
const GOOGLE = "google/siglip2-base-patch32-256/resolve/94dffa8cb1179de3e03f091dbc3917e5d5a9ae84";

export const SIGLIP2_FILES = [
    // 4-bit: the 8-bit build finds about half as many photos right
    { name: "siglip2-base-patch32-256-vision", version: "1.0.0", from: `${ONNX}/onnx/vision_model_q4.onnx`, file: "vision.onnx", sha256: "9e82237d9a1d89948502aff9df02129c28698d793e01f15f62e2267682615499" },
    { name: "siglip2-base-patch32-256-text", version: "1.0.0", from: `${ONNX}/onnx/text_model_q4f16.onnx`, file: "text.onnx", sha256: "e18f7ad811ff36a73dd349d3e5f8a820852256df40a895fa165ec45b664fadad" },
    { name: "siglip2-tokenizer", version: "1.0.0", from: `${GOOGLE}/tokenizer.model`, file: "tokenizer.model", sha256: "61a7b147390c64585d6c3543dd6fc636906c9af3865a5548f27f31aee1d4c8e2" },
] as const;
type Siglip2File = (typeof SIGLIP2_FILES)[number];

export const siglip2Url = ({ from }: Siglip2File) => `https://huggingface.co/${from}`;

export function buildSiglip2Record(file: Siglip2File, download: { sha256: string; size: number }): PackageRecord {
    if (download.sha256 !== file.sha256) throw new Error(`${file.name}: sha256 differs from reviewed pin (${download.sha256})`);
    // the same file for every computer
    const platform = { url: siglip2Url(file), ...download, recipe: { unpack: "file" as const, take: { [`bin/${file.file}`]: "file" } } };
    const record: PackageRecord = { name: file.name, version: file.version, platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, platform])) };
    assertValidRecord(record);
    return record;
}

export async function buildLatestSiglip2Record(file: Siglip2File, fetchFn: typeof fetch = fetch): Promise<PackageRecord> {
    return buildSiglip2Record(file, await fetchHashed(siglip2Url(file), fetchFn, 15 * 60_000));
}

if (import.meta.main) {
    runUpdater(() => Promise.all(SIGLIP2_FILES.map((file) => settle(file.name, () => buildLatestSiglip2Record(file)))));
}
