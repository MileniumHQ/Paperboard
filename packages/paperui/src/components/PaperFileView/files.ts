// What PaperFileView says about an entry: its symbol and colour, what kind
// of file it is, its size and when it changed. Pure, so it's tested without
// a DOM. The kinds PaperPreview has a viewer for come from its own helpers,
// so a file's symbol here and in its preview never disagree.

import { formatBytes } from "../../utils/bytes";
import { previewExtension, previewIcon, previewKind, previewKindLabel, type PaperPreviewKind } from "../PaperPreview/kinds";
import type { PaperFileViewEntry, PaperFileViewFiles, PaperFileViewSort } from "./types";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

export interface PaperFileViewKind {
    /** a Material Symbols name */
    icon: string;
    /** the PaperUI colour the symbol is drawn in */
    tone: string;
    /** what it's called in the Kind column */
    label: string;
}

const TONES: Record<PaperPreviewKind, string> = {
    image: "extra-2",
    video: "extra-1",
    audio: "extra-3",
    pdf: "danger",
    model: "warning",
    markdown: "text-muted",
    code: "primary",
    text: "text-muted",
    table: "success",
    font: "primary",
};

// files PaperPreview shows only as a card, which people still know on sight
const OTHERS: [string[], () => PaperFileViewKind][] = [
    [["zip", "tar", "gz", "tgz", "7z", "rar", "xz", "bz2"], () => ({ icon: "folder_zip", tone: "warning", label: t("fileView.kinds.archive") })],
    [["doc", "docx", "odt", "pages", "rtf"], () => ({ icon: "description", tone: "primary", label: t("fileView.kinds.document") })],
    [["xls", "xlsx", "ods", "numbers"], () => ({ icon: "table_view", tone: "success", label: t("fileView.kinds.spreadsheet") })],
    [["ppt", "pptx", "odp", "key"], () => ({ icon: "slideshow", tone: "warning", label: t("fileView.kinds.presentation") })],
    [["heic", "heif", "tif", "tiff", "psd", "raw", "cr2", "nef", "arw", "dng"], () => ({ icon: "image", tone: "extra-2", label: t("fileView.kinds.image") })],
];

/** The symbol, colour and kind name of an entry. */
export function paperFileViewKind(entry: Pick<PaperFileViewEntry, "name" | "kind">): PaperFileViewKind {
    if (entry.kind === "folder") return { icon: "folder", tone: "primary", label: t("fileView.kinds.folder") };
    const kind = previewKind(entry.name);
    if (kind) return { icon: previewIcon(kind), tone: TONES[kind], label: previewKindLabel(kind, entry.name) };
    const ext = previewExtension(entry.name);
    for (const [exts, known] of OTHERS) if (exts.includes(ext)) return known();
    return { icon: previewIcon(null), tone: "text-muted", label: previewKindLabel(null, entry.name) };
}

/** The extension drawn on a file's sheet; "" for a name without one. */
export function paperFileViewExtension(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

/** A file's size, or how many items a folder holds; "—" when it isn't known. */
export function paperFileViewSize(entry: PaperFileViewEntry): string {
    if (entry.kind === "folder" && entry.count !== undefined) return t("fileView.items", { count: entry.count });
    return entry.size === undefined || (entry.kind === "folder" && entry.size === 0) ? "—" : formatBytes(entry.size);
}

export interface PaperFileViewDateOptions {
    /** what "today" is measured from */
    now?: Date;
    /** the time of day on every date, not only today's and yesterday's: "Nov 3 at 9:41 AM" */
    withTime?: boolean;
    /** written to go inside a sentence ("Last backed up today at 4:52 PM"), not to start one */
    inSentence?: boolean;
}

/** When an entry changed, the way a person says it: "Today at 4:52 PM", "Nov 3", "Mar 2, 2024". */
export function paperFileViewDate(ms: number | undefined, options: PaperFileViewDateOptions = {}): string {
    if (ms === undefined) return "—";
    const now = options.now ?? new Date();
    const date = new Date(ms);
    const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const time = date.toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" });
    const days = Math.round((day(now) - day(date)) / 86_400_000);
    if (days === 0) return options.inSentence ? t("fileView.inSentence.today", { time }) : t("fileView.today", { time });
    if (days === 1) return options.inSentence ? t("fileView.inSentence.yesterday", { time }) : t("fileView.yesterday", { time });
    const said = date.toLocaleDateString(currentLanguage(), {
        month: "short",
        day: "numeric",
        year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
    });
    if (!options.withTime) return said;
    return options.inSentence ? t("fileView.inSentence.dateAt", { date: said, time }) : t("fileView.dateAt", { date: said, time });
}

const byName = (a: PaperFileViewEntry, b: PaperFileViewEntry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

const sizeOf = (entry: PaperFileViewEntry) => (entry.kind === "folder" ? (entry.count ?? entry.size ?? 0) : (entry.size ?? 0));

/** Entries in the order the view shows them: folders first, then by the sort, then by name. */
export function sortPaperFileViewEntries(entries: readonly PaperFileViewEntry[], sort: PaperFileViewSort): PaperFileViewEntry[] {
    const by = (a: PaperFileViewEntry, b: PaperFileViewEntry): number => {
        if (sort.key === "modified") return (a.modified ?? 0) - (b.modified ?? 0);
        if (sort.key === "size") return sizeOf(a) - sizeOf(b);
        if (sort.key === "kind") return paperFileViewKind(a).label.localeCompare(paperFileViewKind(b).label);
        return 0;
    };
    return [...entries].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
        return sort.dir * (by(a, b) || byName(a, b));
    });
}

/** The folder an entry is in; "" for one at the root. */
export const paperFileViewParent = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** Whether `path` is `folder` or anything inside it. */
export const paperFileViewInside = (path: string, folder: string): boolean => folder === "" || path === folder || path.startsWith(`${folder}/`);

/** The files a person picked: each with its path in the folder they picked, when they picked one. */
export function paperFileViewPicked(list: Iterable<File>): PaperFileViewFiles {
    const files = [...list].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
    const folders = new Set<string>();
    for (const { path } of files) {
        const parts = path.split("/").slice(0, -1);
        parts.forEach((_, i) => folders.add(parts.slice(0, i + 1).join("/")));
    }
    return { files, folders: [...folders] };
}

/** The files and folders a drop carried. What it is of must be read while the drop is handled, so this is called then. */
export function readPaperFileViewDrop(data: DataTransfer): Promise<PaperFileViewFiles> | null {
    const items = [...data.items].filter((item) => item.kind === "file").map((item) => ({ entry: item.webkitGetAsEntry?.() ?? null, file: item.getAsFile() }));
    if (items.length === 0) return null;
    const found: PaperFileViewFiles = { files: [], folders: [] };
    const read = async (entry: FileSystemEntry, path: string): Promise<void> => {
        if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
            found.files.push({ file, path });
            return;
        }
        found.folders.push(path);
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        // a browser gives a folder's entries some at a time, and none once it is through
        for (;;) {
            const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
            if (some.length === 0) return;
            for (const inside of some) await read(inside, `${path}/${inside.name}`);
        }
    };
    return (async () => {
        for (const { entry, file } of items) {
            if (entry) await read(entry, entry.name);
            else if (file) found.files.push({ file, path: file.name });
        }
        return found;
    })();
}
