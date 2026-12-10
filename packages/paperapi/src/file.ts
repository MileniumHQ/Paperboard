import { RPC_ROUTES } from "./ipc";
import { fileDownloadParams } from "./transport/params";
import { followProgress } from "./progress";
import { newClientId } from "./channels";
import { requirePanelId } from "./panelIdentity";
import { importFile, importFiles, importFolder, exportFile, type ExportFileOptions, type ImportFileOptions } from "./fileTransfer";

export { FileTransferError, type FileTransferErrorCode, type FileTypeFilter, type ImportFileOptions, type ImportFileResult, type ImportFilesResult, type ImportFolderResult, type ImportedFile, type ExportFileOptions, type ExportFileResult } from "./fileTransfer";

// every file call names the panel whose storage it touches: a document's own
// identity is ambient, never a claim to a panel's files
const owner = (appId: unknown): string => requirePanelId(appId);

export interface ListedFileEntry {
    name: string;
    kind: "file" | "folder";
    /** a file's bytes; 0 for a folder */
    size: number;
    /** ms since the epoch */
    modified: number;
}

export interface FileDownloadProgress {
    downloadId: string;
    stage: "starting" | "downloading" | "verifying" | "completed" | "error";
    percent: number;
    bytesLoaded?: number;
    bytesTotal?: number;
    message?: string;
}

export interface FileDownloadOptions {
    url: string;
    targetPath: string;
    appId: string;
    sha1?: string;
    sha256?: string;
    /** any other algorithm is refused before the download starts */
    checksum?: {
        algorithm: "sha1" | "sha256" | "sha512";
        value: string;
    };
    onProgress?: (progress: FileDownloadProgress) => void;
    /** stops the download when it aborts; nothing of it is kept */
    signal?: AbortSignal;
}

// panel file storage and downloads, on one computer (the page's own when none is named)
export const createFileApi = (scope?: string) => ({
    download: async (opts: FileDownloadOptions): Promise<string> => {
        const appId = owner(opts.appId);

        const downloadId = newClientId("file");

        const off = opts.onProgress ? followProgress(`file-progress:${downloadId}`, opts.onProgress, scope) : undefined;

        try {
            return await RPC_ROUTES["file-download"].call(scope, fileDownloadParams({ ...opts, appId, downloadId }), opts.signal);
        } catch (err) {
            off?.();
            throw err;
        }
    },

    getPath: (targetPath: string, appId: string): Promise<string> =>
        RPC_ROUTES["file-get-path"].call(scope, { targetPath, appId: owner(appId) }),

    exists: (targetPath: string, appId: string): Promise<boolean> =>
        RPC_ROUTES["file-exists"].call(scope, { targetPath, appId: owner(appId) }),

    write: (targetPath: string, content: string, appId: string): Promise<string> =>
        RPC_ROUTES["file-write"].call(scope, { targetPath, content, appId: owner(appId) }),

    read: (targetPath: string, appId: string): Promise<string | null> =>
        RPC_ROUTES["file-read"].call(scope, { targetPath, appId: owner(appId) }),

    /** deletes a file, or with `folders` a folder and all it holds too; false when there is none */
    delete: (targetPath: string, appId: string, options?: { folders?: boolean }): Promise<boolean> =>
        RPC_ROUTES["file-delete"].call(scope, { targetPath, appId: owner(appId), ...options }),

    /** what a folder holds, in no order; "" is the storage itself. Links aren't listed. */
    list: (targetPath: string, appId: string): Promise<ListedFileEntry[]> =>
        RPC_ROUTES["file-list"].call(scope, { targetPath, appId: owner(appId) }),

    /** makes a folder and the ones it is in; one that's there already is refused */
    createFolder: (targetPath: string, appId: string): Promise<string> =>
        RPC_ROUTES["file-create-folder"].call(scope, { targetPath, appId: owner(appId) }),

    /** moves or renames a file or folder; a name that's taken is refused */
    move: (targetPath: string, to: string, appId: string): Promise<string> =>
        RPC_ROUTES["file-move"].call(scope, { targetPath, to, appId: owner(appId) }),

    clear: (appId: string): Promise<boolean> =>
        RPC_ROUTES["file-clear"].call(scope, { appId: owner(appId) }),

    /** asks the user where to save a copy of sourcePath from the panel's storage */
    exportFile: (sourcePath: string, appId: string, options?: ExportFileOptions) => exportFile(sourcePath, appId, options, scope),

    /** asks the user for a file and copies it into targetPath in the panel's storage */
    importFile: (targetPath: string, appId: string, options?: ImportFileOptions) => importFile(targetPath, appId, options, scope),

    /** asks the user for one or more files and copies each into the folder targetDir in the panel's storage */
    importFiles: (targetDir: string, appId: string, options?: ImportFileOptions) => importFiles(targetDir, appId, options, scope),

    /** asks the user for a folder and copies it, with everything in it, into targetDir in the panel's storage */
    importFolder: (targetDir: string, appId: string) => importFolder(targetDir, appId, scope),
});

export const fileApi = createFileApi();

export const files = fileApi;
