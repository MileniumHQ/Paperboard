// What the Drop files widget hands Drive as it opens it: the files dropped
// or picked, and the folders they came in. A handoff arrives as anything a
// structured clone carries, so Drive checks it is that before adding it.
import type { PaperFileViewFiles } from "@mileniumhq/paperui";

export function isHandedFiles(handoff: unknown): handoff is PaperFileViewFiles {
    if (typeof handoff !== "object" || handoff === null) return false;
    const { files, folders } = handoff as { files?: unknown; folders?: unknown };
    return (
        Array.isArray(files) &&
        files.every((entry: { file?: unknown; path?: unknown } | null) => entry !== null && typeof entry === "object" && entry.file instanceof File && typeof entry.path === "string") &&
        Array.isArray(folders) &&
        folders.every((folder) => typeof folder === "string")
    );
}
