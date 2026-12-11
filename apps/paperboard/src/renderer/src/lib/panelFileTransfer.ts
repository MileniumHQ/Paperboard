// A panel frame asks for a save or open dialog with
// { type: "paperboard:file-transfer", generation, requestId, kind, panelId, path, ... }.
// The shell answers on the same frame with "paperboard:file-transfer-result".
// Identity comes from the frame the message arrived on; the panelId the
// panel names must agree with it. The request's fields are checked once,
// by the host that runs the dialog (src/shared/fileTransfer.ts).
import {
    isImportableName,
    PanelFileTransferError,
    type ImportedPanelFile,
    type PanelFileTransferResult,
} from "../../../shared/fileTransfer";
import type { FileTypeFilter } from "@mileniumhq/paperapi";
import { isBrowserShell, logToMain, shellIpc } from "./shell";
import { bridgeHeaders, bridgeKey } from "./browserBridge";
import { BRIDGE_KEY_PARAM } from "../../../shared/browserBridgeKey";
import { errorMessage } from "@mileniumhq/paperapi";
import { showError } from "@mileniumhq/paperui";
import { computerNamed } from "./sharedComputer";
import { t } from "../../../shared/lang";

export const FILE_TRANSFER_REQUEST = "paperboard:file-transfer";
export const FILE_TRANSFER_RESULT = "paperboard:file-transfer-result";

export interface PanelFileTransferMessage {
    kind: "export" | "import";
    requestId: string;
    panelId: unknown;
    path: unknown;
    suggestedName?: unknown;
    filters?: unknown;
    selection?: unknown;
    onComputer?: unknown;
    /** whose storage, when it isn't the computer the frame is on */
    computerId?: unknown;
}

/** routing fields only; null for anything that is not a dialog request */
export function parseFileTransferMessage(data: unknown): PanelFileTransferMessage | null {
    if (!data || typeof data !== "object") return null;
    const message = data as Record<string, unknown>;
    if (message.type !== FILE_TRANSFER_REQUEST) return null;
    if (message.kind !== "export" && message.kind !== "import") return null;
    if (typeof message.requestId !== "string" || !message.requestId || message.requestId.length > 128) return null;
    return {
        kind: message.kind,
        requestId: message.requestId,
        panelId: message.panelId,
        path: message.path,
        suggestedName: message.suggestedName,
        filters: message.filters,
        selection: message.selection,
        onComputer: message.onComputer,
        computerId: message.computerId,
    };
}

function failed(code: Extract<PanelFileTransferResult, { status: "failed" }>["code"], message: string): PanelFileTransferResult {
    return { status: "failed", code, message };
}

export async function runPanelFileTransfer(
    computerId: string,
    framePanelId: string,
    message: PanelFileTransferMessage,
): Promise<PanelFileTransferResult> {
    if (message.panelId !== framePanelId) {
        return failed("invalid-request", t("backupLocationRequest.wrongPanel"));
    }
    let on: string;
    try {
        on = (await computerNamed(message.computerId, computerId)).id;
    } catch (err) {
        return failed("unreachable", errorMessage(err));
    }
    const request = {
        computerId: on,
        panelId: framePanelId,
        path: message.path,
        suggestedName: message.suggestedName,
        filters: message.filters,
        selection: message.selection,
        onComputer: message.onComputer,
    };
    try {
        if (!isBrowserShell()) {
            return await shellIpc().invoke(
                message.kind === "export" ? "panel-file-export" : "panel-file-import",
                request,
            );
        }
        return message.kind === "export" ? await browserSave(request) : await browserOpen(request);
    } catch (err) {
        logToMain("error", "A panel's file transfer failed:", err);
        return failed("failed", errorMessage(err));
    }
}

// ── browser mode: the browser's own pickers, bytes through the host ──

async function failureFrom(res: Response): Promise<PanelFileTransferResult> {
    try {
        const body = (await res.json()) as PanelFileTransferResult;
        if (body?.status === "failed") return body;
    } catch (err) {
        logToMain("error", "The host's answer to a refused file transfer was unreadable:", err);
    }
    return failed("failed", t("fileTransfer.refused", { status: res.status }));
}

function pickerTypes(filters: unknown): { description: string; accept: Record<string, string[]> }[] | undefined {
    if (!Array.isArray(filters)) return undefined;
    return (filters as FileTypeFilter[]).map((f) => ({
        description: String(f?.name ?? ""),
        accept: { "application/octet-stream": (Array.isArray(f?.extensions) ? f.extensions : []).map((ext) => `.${ext}`) },
    }));
}

type SaveHandle = { name: string; createWritable(): Promise<WritableStream<Uint8Array>> };
type SavePicker = (options: { suggestedName?: string; types?: ReturnType<typeof pickerTypes> }) => Promise<SaveHandle>;

async function browserSave(request: Record<string, unknown>): Promise<PanelFileTransferResult> {
    const showSaveFilePicker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    // the file is checked before the picker opens, and read only once
    // there is a place for it: a read left waiting on the picker would
    // outlive the daemon's idle timeout
    const stat = await fetch("/_shell/panel-file/stat", {
        method: "POST",
        headers: await bridgeHeaders(),
        body: JSON.stringify(request),
    });
    if (!stat.ok) return failureFrom(stat);
    const path = typeof request.path === "string" ? request.path : "";
    const suggestedName = typeof request.suggestedName === "string" ? request.suggestedName : (path.split(/[\\/]/).pop() ?? "");
    // the browser downloads it when it can't ask where to save, or can't
    // anymore: it asks only soon after a click, and the file may have taken longer
    if (!showSaveFilePicker || !navigator.userActivation.isActive) {
        const { size } = (await stat.json()) as { size: number };
        browserDownload({ ...request, suggestedName });
        return { status: "exported", name: suggestedName, bytes: size };
    }
    let handle: SaveHandle;
    try {
        handle = await showSaveFilePicker({
            suggestedName,
            types: pickerTypes(request.filters),
        });
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return { status: "canceled" };
        throw err;
    }
    const res = await fetch("/_shell/panel-file/read", {
        method: "POST",
        headers: await bridgeHeaders(),
        body: JSON.stringify(request),
    });
    if (!res.ok || !res.body) return failureFrom(res);
    // a writable commits on close; an aborted pipe leaves the old file
    let bytes = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            bytes += chunk.byteLength;
            controller.enqueue(chunk);
        },
    });
    await res.body.pipeThrough(counter).pipeTo(await handle.createWritable());
    return { status: "exported", name: handle.name, bytes };
}

/** Why the host refused a download, as its page says it: the same JSON failureFrom reads, or plain text. */
function refusalIn(page: string): string {
    try {
        const body = JSON.parse(page) as PanelFileTransferResult;
        if (body?.status === "failed") return body.message;
    } catch (err) {
        // quiet: plain text is shown as it is
        void err;
    }
    return page;
}

/** by then a download has started, or never will */
const DOWNLOAD_STARTS_MS = 10 * 60_000;

/** Has the browser download a file. A form asks, since only the shell's own page can send one the host takes. */
function browserDownload(request: Record<string, unknown>): void {
    // a frame of its own: one that goes takes a download that hasn't started with it
    const frame = document.createElement("iframe");
    frame.name = `panel-file-download-${crypto.randomUUID()}`;
    frame.hidden = true;
    // a download opens nothing: what loads is why there is none
    frame.addEventListener("load", () => {
        const why = frame.contentDocument?.body?.textContent?.trim();
        if (why) showError(t("fileTransfer.downloadFailed"), refusalIn(why));
    });
    setTimeout(() => frame.remove(), DOWNLOAD_STARTS_MS);
    const form = document.createElement("form");
    form.method = "post";
    form.action = "/_shell/panel-file/download";
    form.target = frame.name;
    form.hidden = true;
    const field = document.createElement("input");
    field.name = "request";
    field.value = JSON.stringify(request);
    const key = document.createElement("input");
    key.name = BRIDGE_KEY_PARAM;
    key.value = bridgeKey() ?? "";
    form.append(field, key);
    document.body.append(frame, form);
    form.submit();
    form.remove();
}

// <input type=file> works in every browser and reports a cancel
function pickFiles(filters: unknown, mode: "file" | "files" | "folder"): Promise<File[] | null> {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        if (mode === "folder") input.webkitdirectory = true;
        else {
            input.multiple = mode === "files";
            const types = pickerTypes(filters);
            if (types) input.accept = types.flatMap((t) => Object.values(t.accept).flat()).join(",");
        }
        input.addEventListener("change", () => resolve(input.files?.length ? [...input.files] : null), { once: true });
        input.addEventListener("cancel", () => resolve(null), { once: true });
        input.click();
    });
}

/** a file of a panel's storage, for the shell's own file window in the browser */
export interface PanelFile {
    computerId: string;
    panelId: string;
    path: string;
}

async function orThrow(result: PanelFileTransferResult | Promise<PanelFileTransferResult>): Promise<Exclude<PanelFileTransferResult, { status: "failed" }>> {
    const done = await result;
    if (done.status === "failed") throw new PanelFileTransferError(done.code, done.message);
    return done;
}

export async function readPanelFile(file: PanelFile, signal?: AbortSignal): Promise<Blob> {
    const res = await fetch("/_shell/panel-file/read", { method: "POST", headers: await bridgeHeaders(), body: JSON.stringify(file), signal });
    if (!res.ok) await orThrow(failureFrom(res));
    return res.blob();
}

/** false when the person chose no place for it */
export const downloadPanelFile = async (file: PanelFile) => (await orThrow(browserSave({ ...file }))).status !== "canceled";
/** Makes a new file; false when one has that name by then, and it is left as it is. */
export async function uploadPanelFile(to: PanelFile, file: File, signal: AbortSignal): Promise<boolean> {
    try {
        await orThrow(writeToHost({ ...to, exclusive: true }, file, signal));
        return true;
    } catch (err) {
        if (err instanceof PanelFileTransferError && err.code === "exists") return false;
        throw err;
    }
}

async function writeToHost(request: Record<string, unknown>, file: File, signal?: AbortSignal): Promise<PanelFileTransferResult> {
    const res = await fetch(`/_shell/panel-file/write?request=${encodeURIComponent(JSON.stringify(request))}`, {
        method: "POST",
        headers: await bridgeHeaders("application/octet-stream"),
        body: file,
        signal,
    });
    if (!res.ok) return failureFrom(res);
    return (await res.json()) as PanelFileTransferResult;
}

function refused(message: string): PanelFileTransferResult {
    return failed("failed", message);
}

async function browserOpen(request: Record<string, unknown>): Promise<PanelFileTransferResult> {
    const selection = request.selection === "files" || request.selection === "folder" ? request.selection : "file";
    const picked = await pickFiles(request.filters, selection);
    if (!picked) return { status: "canceled" };
    if (selection === "file") {
        const result = await writeToHost(request, picked[0]!);
        return result.status === "imported" ? { ...result, name: picked[0]!.name } : result;
    }

    // a folder arrives as files named by their path below it
    const folder = selection === "folder" ? picked[0]!.webkitRelativePath.split("/")[0]! : "";
    const planned = picked.map((file) => ({
        file,
        name: selection === "folder" ? file.webkitRelativePath.split("/").slice(1).join("/") : file.name,
    }));
    if (selection === "folder" && !isImportableName(folder)) return refused(t("fileTransfer.badName", { name: folder }));
    const seen = new Set<string>();
    for (const item of planned) {
        if (!item.name.split("/").every(isImportableName)) return refused(t("fileTransfer.badName", { name: item.name }));
        if (seen.has(item.name)) return refused(t("fileTransfer.sameName", { name: item.name }));
        seen.add(item.name);
    }

    const base = String(request.path).replace(/\/+$/, "") + (selection === "folder" ? `/${folder}` : "");
    const files: ImportedPanelFile[] = [];
    let bytes = 0;
    for (const item of planned) {
        const result = await writeToHost({ ...request, path: `${base}/${item.name}` }, item.file);
        if (result.status === "failed") {
            return { ...result, message: files.length ? t("fileTransfer.failedAfter", { name: item.name, reason: result.message, count: files.length }) : t("fileTransfer.failed", { name: item.name, reason: result.message }) };
        }
        files.push({ name: item.name, bytes: item.file.size });
        bytes += item.file.size;
    }
    const name = selection === "folder" ? folder : files.length === 1 ? files[0]!.name : t("fileTransfer.files", { count: files.length });
    return { status: "imported", name, bytes, files };
}
