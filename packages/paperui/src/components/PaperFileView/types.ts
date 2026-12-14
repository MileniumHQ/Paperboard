import type { JSX } from "solid-js";
import type { PaperSymbol } from "../../symbols";

/** One file or folder, as the host lists it. */
export interface PaperFileViewEntry {
    name: string;
    /** "/"-joined from the host's root; "" is the root itself */
    path: string;
    kind: "file" | "folder";
    /** a file's size in bytes */
    size?: number;
    /** when it last changed, in ms since the epoch */
    modified?: number;
    /** a folder's item count, shown in place of a size */
    count?: number;
    /** what its folder is called, for a view of entries from many: shown in place of its kind */
    where?: string;
    /** a small mark on its symbol, with what it means; its tone is "success" unless it says another */
    badge?: { icon: string; label: string; tone?: "success" | "warning" | "danger" };
    /** a symbol (Material icon, emoji or monogram) drawn in place of its folder, for a folder that is a place of its own (a computer, a disk) */
    icon?: PaperSymbol;
    /** drawn on a folder in place of the symbol its name gives it (a photo on Pictures): an SVG in currentColor */
    folderSymbol?: () => JSX.Element;
    /** shown, and nothing more: it can't be chosen, opened, dragged or dropped into, and has no menu */
    disabled?: boolean;
}

export type PaperFileViewMode = "icons" | "list";
export type PaperFileViewSortKey = "name" | "modified" | "size" | "kind";

export interface PaperFileViewSort {
    key: PaperFileViewSortKey;
    /** 1 ascending, -1 descending; folders come first either way */
    dir: 1 | -1;
}

/** Entries being dragged, and the source of the view they are dragged from. */
export interface PaperFileViewDrag {
    from: string;
    paths: readonly string[];
}

export type PaperFileViewDropEffect = "move" | "copy";

/** A file from the computer, and where it goes: its name, or a path under a folder it came in. */
export interface PaperFileViewFile {
    file: File;
    path: string;
}

/** Files from the computer, and the folders they came in, each after the one it is in. */
export interface PaperFileViewFiles {
    files: PaperFileViewFile[];
    folders: string[];
}

/** What was let go over a folder: entries dragged from a view on the page, or files and folders from the computer. */
export type PaperFileViewDrop =
    | { kind: "entries"; from: string; paths: string[]; folder: string; effect: PaperFileViewDropEffect }
    | ({ kind: "files"; folder: string } & PaperFileViewFiles);

/**
 * What letting a drag go over a folder would do, or null to refuse it.
 * `asked` is what the keys held ask for: Alt (or Ctrl, off a Mac) copies,
 * and ⌘ (Shift, off a Mac) moves.
 */
export type PaperFileViewDropRule = (drag: PaperFileViewDrag, folder: string, asked: PaperFileViewDropEffect | null) => PaperFileViewDropEffect | null;

export interface PaperFileViewThumbnailOptions {
    /** the picture's longer edge, in device pixels */
    size: number;
    /** the box it's drawn in, in CSS pixels: a list row's is small, an icon's large */
    edge: number;
    /** aborted when the entry leaves the view or changes */
    signal: AbortSignal;
}

export interface PaperFileViewRef {
    /** lists the folder again, or every folder the view has open */
    reload: (folder?: string) => Promise<void>;
    /** starts renaming an entry in place */
    rename: (path: string) => void;
    /** an entry the view has listed */
    entry: (path: string) => PaperFileViewEntry | undefined;
    /** the entries on screen, in the order the arrows walk them */
    entries: () => PaperFileViewEntry[];
    focus: () => void;
    /** moves the choice by one file, for keys the host keeps, such as arrows under a preview */
    step: (delta: 1 | -1) => void;
}

export interface PaperFileViewProps {
    /** the folder shown */
    folder: string;
    /** lists a folder; a rejection is shown in place, with Try again */
    list: (folder: string) => Promise<PaperFileViewEntry[]>;
    mode?: PaperFileViewMode;
    /** paths, in the order they were chosen */
    selection: readonly string[];
    onSelectionChange: (paths: string[]) => void;
    /** Enter, a double click, a tap, or a drag held over a folder */
    onOpen: (entry: PaperFileViewEntry) => void;
    /** Space */
    onQuickLook?: (entry: PaperFileViewEntry) => void;
    /** turns on F2 and the slow second click on a chosen name */
    onRename?: (entry: PaperFileViewEntry, name: string) => void | Promise<void>;
    /** Delete, or ⌘⌫ on a Mac, with the chosen entries */
    onDelete?: (entries: PaperFileViewEntry[]) => void;
    /** turns on dragging entries onto folders, and dropping files from the computer */
    onDrop?: (drop: PaperFileViewDrop) => void;
    /** what a drop of entries does; by default it moves them, unless the keys ask for a copy */
    dropRule?: PaperFileViewDropRule;
    /** whether entries can be dragged out of the view; by default they can when the view takes drops */
    draggable?: boolean;
    /** names these files among the views on the page, so a drop says where its entries come from; "" by default */
    source?: string;
    /** a right click or a long press; entry is null for the empty space */
    onContextMenu?: (event: MouseEvent, entry: PaperFileViewEntry | null) => void;
    /**
     * A small picture of a file, drawn in place of its symbol: asked only
     * once the entry is near the screen, and resolving null for a file with
     * none. A rejection is shown on the entry's symbol.
     */
    thumbnail?: (entry: PaperFileViewEntry, options: PaperFileViewThumbnailOptions) => Promise<Blob | null>;
    /** folders don't open in place in the list, for a view that isn't of one folder */
    flat?: boolean;
    /** in the list, every folder opens in place as it is listed, down to the last; one a person closes stays closed */
    openFolders?: boolean;
    /** entries drawn faded, such as ones cut to be pasted elsewhere */
    faded?: readonly string[];
    /** what the list's date is called; "Modified", in the person's language, by default */
    dateLabel?: string;
    sort?: PaperFileViewSort;
    onSortChange?: (sort: PaperFileViewSort) => void;
    /** the icon's edge in px, in icons; 72 by default */
    iconSize?: number;
    /** what an empty folder shows; a quiet "This folder is empty", in the person's language, by default */
    empty?: JSX.Element;
    "aria-label": string;
    ref?: (view: PaperFileViewRef) => void;
    class?: string;
}
