import { paperFileViewParent } from "../../../PaperFileView/files";
import type { PaperFileViewEntry } from "../../../PaperFileView/types";
import type { ArchiveListing } from "./types";
import { t } from "../../../../lang";

/**
 * A listing as folders of entries for PaperFileView, keyed by the folder's
 * path ("" is the top): a folder an entry sits in is made when the archive
 * has no entry of its own for it, and an archive that lists the same path
 * twice shows it once, as its last entry says.
 */
export function archiveFolders(listing: ArchiveListing): Map<string, PaperFileViewEntry[]> {
    const found = new Map<string, PaperFileViewEntry>();
    const folder = (path: string, modified?: number) => {
        const parts = path.split("/");
        const known = found.get(path);
        if (known) {
            if (modified !== undefined) known.modified = modified;
            return;
        }
        if (parts.length > 1) folder(parts.slice(0, -1).join("/"));
        found.set(path, { name: parts[parts.length - 1], path, kind: "folder", modified });
    };
    for (const entry of listing.entries) {
        // a name's empty and "." parts are only slashes in the way
        const path = entry.name.split("/").filter((part) => part !== "" && part !== ".").join("/");
        if (!path) continue;
        const modified = entry.modified?.getTime();
        if (entry.folder) {
            folder(path, modified);
            continue;
        }
        const parts = path.split("/");
        if (parts.length > 1) folder(parts.slice(0, -1).join("/"));
        found.set(path, {
            name: parts[parts.length - 1],
            path,
            kind: "file",
            size: entry.size,
            modified,
            badge: entry.encrypted
                ? { icon: "lock", label: t("preview.archive.encrypted"), tone: "warning" }
                : entry.link !== undefined
                  ? { icon: "link", label: t("preview.archive.link", { target: entry.link }), tone: "success" }
                  : undefined,
        });
    }
    const folders = new Map<string, PaperFileViewEntry[]>([["", []]]);
    for (const entry of found.values()) {
        const parent = paperFileViewParent(entry.path);
        folders.set(parent, [...(folders.get(parent) ?? []), entry]);
        if (entry.kind === "folder" && !folders.has(entry.path)) folders.set(entry.path, []);
    }
    for (const entry of found.values()) if (entry.kind === "folder") entry.count = folders.get(entry.path)!.length;
    return folders;
}
