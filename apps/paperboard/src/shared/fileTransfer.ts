// The save and open dialogs a panel asks the shell for. The shell fills in
// computerId and panelId from the frame that asked; the panel only names a
// path (in its own file storage, or for an export onComputer, anywhere on
// that computer) and how the dialog should look. Electron
// main and the browser-mode host both parse with this one function.
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import type { FileTypeFilter } from "@mileniumhq/paperapi";

/** what an import asks the user to pick: one file (path is the file), several files, or a folder (path is the folder to copy them into) */
export type PanelImportSelection = "file" | "files" | "folder";

export interface ImportedPanelFile {
    name: string;
    bytes: number;
}

export interface PanelFileTransferRequest {
    computerId: string;
    panelId: string;
    /** a path in the panel's own file storage on that computer, or, with onComputer, an absolute path anywhere on it */
    path: string;
    /** export only: path names a file anywhere on the computer, not in the panel's storage */
    onComputer: boolean;
    /** import only */
    selection: PanelImportSelection;
    /** import only: a file already at path is never replaced */
    exclusive: boolean;
    /** save only: the file name the dialog starts with */
    suggestedName?: string;
    filters: FileTypeFilter[];
}

export type PanelFileTransferFailure = "invalid-request" | "busy" | "not-found" | "exists" | "too-large" | "unreachable" | "unsupported" | "failed";

export type PanelFileTransferResult =
    | { status: "exported"; name: string; bytes: number }
    | { status: "imported"; name: string; bytes: number; files?: ImportedPanelFile[] }
    | { status: "canceled" }
    | { status: "failed"; code: PanelFileTransferFailure; message: string };

export class PanelFileTransferError extends Error {
    constructor(
        readonly code: PanelFileTransferFailure,
        message: string,
    ) {
        super(message);
    }
}

export const PANEL_FILE_PATH_MAX = 1024;

/**
 * Whether a path is absolute on any computer's system, which can differ
 * from this one's: "/home/x", "C:\\x", "\\\\server\\share".
 */
function isAbsoluteAnywhere(p: string): boolean {
    return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/** A name from the user's disk that may become one path segment in a panel's storage. */
export function isImportableName(name: string): boolean {
    return name !== "" && name !== "." && name !== ".." && name.length <= NAME_MAX && !/[\\/\0]/.test(name);
}
const NAME_MAX = 255;
const FILTERS_MAX = 16;
const EXTENSIONS_MAX = 32;
const EXTENSION_RE = /^[A-Za-z0-9]{1,16}$/;

function invalid(message: string): never {
    throw new PanelFileTransferError("invalid-request", message);
}

/** one field of an IPC call's arguments, whatever shape they came in */
function field(args: unknown, key: string): unknown {
    return args && typeof args === "object" ? (args as Record<string, unknown>)[key] : undefined;
}

function parseFilters(raw: unknown): FileTypeFilter[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > FILTERS_MAX) invalid(`filters must be a list of at most ${FILTERS_MAX}`);
    return raw.map((filter) => {
        const name = field(filter, "name");
        const extensions = field(filter, "extensions");
        if (typeof name !== "string" || !name.trim() || name.length > NAME_MAX) invalid("Each filter needs a name");
        if (!Array.isArray(extensions) || extensions.length === 0 || extensions.length > EXTENSIONS_MAX) {
            invalid(`Filter "${name}" needs between 1 and ${EXTENSIONS_MAX} extensions`);
        }
        for (const ext of extensions) {
            if (typeof ext !== "string" || !EXTENSION_RE.test(ext)) {
                invalid(`Filter "${name}" has an invalid extension; use letters and digits without the dot`);
            }
        }
        return { name, extensions: [...extensions] as string[] };
    });
}

/** The one shape check for a dialog request; throws PanelFileTransferError. */
export function parsePanelFileTransferRequest(args: unknown): PanelFileTransferRequest {
    const computerId = field(args, "computerId");
    const panelId = field(args, "panelId");
    const path = field(args, "path");
    const suggestedName = field(args, "suggestedName");
    const selection = field(args, "selection") ?? "file";
    const onComputer = field(args, "onComputer") ?? false;
    const exclusive = field(args, "exclusive") ?? false;
    // which computers exist is the connection pool's answer, not a pattern's
    if (typeof computerId !== "string" || !computerId || computerId.length > 128) invalid("Invalid computer id");
    if (!isPanelId(panelId)) invalid("Invalid panel id");
    if (typeof path !== "string" || !path.trim() || path.length > PANEL_FILE_PATH_MAX || path.includes("\0")) {
        invalid(`path must be a file path in the panel's storage, at most ${PANEL_FILE_PATH_MAX} characters`);
    }
    if (typeof onComputer !== "boolean") invalid("onComputer must be true or false");
    if (typeof exclusive !== "boolean") invalid("exclusive must be true or false");
    if (onComputer && !isAbsoluteAnywhere(path as string)) invalid("A file anywhere on the computer is named by its absolute path");
    if (selection !== "file" && selection !== "files" && selection !== "folder") invalid("selection must be file, files or folder");
    if (
        suggestedName !== undefined &&
        (typeof suggestedName !== "string" || !suggestedName.trim() || suggestedName.length > NAME_MAX || /[\\/\0]/.test(suggestedName))
    ) {
        invalid("suggestedName must be a file name without slashes");
    }
    return {
        computerId,
        panelId,
        path,
        onComputer,
        selection,
        exclusive,
        ...(suggestedName !== undefined ? { suggestedName: suggestedName as string } : {}),
        filters: parseFilters(field(args, "filters")),
    };
}

export function failedResult(err: unknown): PanelFileTransferResult {
    if (err instanceof PanelFileTransferError) return { status: "failed", code: err.code, message: err.message };
    return { status: "failed", code: "failed", message: errorMessage(err) };
}
