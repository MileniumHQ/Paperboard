// Backup files in a "Paperboard Backups" folder inside the app's own folder in
// Dropbox (under Apps), which is all its sign-in sees. A file's name is its path there.
import { assertSecureUrl, expectOk, type HttpRequestInit, type HttpResult } from "./http";
import { accessToken, patiently } from "./cloudToken";
import { CLOUD_FOLDER_NAME, type BackupStore, type BytesProgress, type FileSlice, type StoredFile } from "./types";
import { t } from "../lang";

export interface DropboxEndpoints {
    tokenUrl: string;
    apiBase: string;
    contentBase: string;
}

export const DROPBOX_ENDPOINTS: DropboxEndpoints = {
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    apiBase: "https://api.dropboxapi.com/2",
    contentBase: "https://content.dropboxapi.com/2",
};

export interface DropboxSettings {
    clientId: string;
    /** the account the sign-in is for, so signing in again can't change whose it is */
    accountId: string;
}

export interface DropboxCredentials {
    refreshToken: string;
}

const PAGES_MAX = 100;
const ROOT = `/${CLOUD_FOLDER_NAME}`;
const at = (name: string) => `${ROOT}/${name}`;
const PIECE_BYTES = 64 * 1024 * 1024;

/** an argument as a header holds it: ASCII */
const asHeader = (arg: unknown) => JSON.stringify(arg).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
/** Dropbox answers 409 with what went wrong, such as path/not_found */
const isMissing = (res: HttpResult) => res.status === 409 && /"error_summary":\s*"(path|path_lookup)\/not_found/.test(res.body.toString("utf8"));

export class DropboxBackupStore implements BackupStore {
    constructor(
        private readonly locationId: string,
        private readonly settings: DropboxSettings,
        private readonly credentials: DropboxCredentials,
        private readonly endpoints: DropboxEndpoints = DROPBOX_ENDPOINTS,
        private readonly pieceBytes = PIECE_BYTES,
    ) {
        for (const url of [endpoints.tokenUrl, endpoints.apiBase, endpoints.contentBase]) assertSecureUrl(url, t("backups.addresses.dropboxEndpoint"));
    }

    private async send(url: string, init: HttpRequestInit): Promise<HttpResult> {
        const token = await accessToken({
            locationId: this.locationId,
            service: "Dropbox",
            tokenUrl: this.endpoints.tokenUrl,
            form: { client_id: this.settings.clientId, refresh_token: this.credentials.refreshToken },
        });
        return patiently(url, { method: "POST", ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
    }

    /** a call that takes JSON and answers JSON */
    private call(path: string, arg: unknown): Promise<HttpResult> {
        return this.send(`${this.endpoints.apiBase}${path}`, arg === null ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(arg) });
    }

    /** a call about bytes */
    private content(path: string, arg: unknown, init: HttpRequestInit = {}): Promise<HttpResult> {
        return this.send(`${this.endpoints.contentBase}${path}`, { body: init.bodyFile ? undefined : "", ...init, headers: { "Content-Type": "application/octet-stream", "Dropbox-API-Arg": asHeader(arg) } });
    }

    async accountId(): Promise<string> {
        const id = JSON.parse(expectOk(await this.call("/users/get_current_account", null), t("backups.steps.reachDropbox")).body.toString("utf8")).account_id;
        if (typeof id !== "string" || !id) throw new Error(t("backups.cloud.dropboxNoAccount"));
        return id;
    }

    async check(): Promise<void> {
        if ((await this.accountId()) !== this.settings.accountId) throw new Error(t("backups.cloud.dropboxOtherAccount"));
    }

    async available(): Promise<number | null> {
        const space = JSON.parse(expectOk(await this.call("/users/get_space_usage", null), t("backups.steps.readDropboxStorage")).body.toString("utf8"));
        const { allocated, used } = space.allocation ?? {};
        // a team's members share what all of them have used
        return typeof allocated === "number" && allocated > 0 ? Math.max(0, allocated - Number(used ?? space.used ?? 0)) : null;
    }

    async list(prefix: string): Promise<StoredFile[]> {
        const folder = prefix.slice(0, Math.max(0, prefix.lastIndexOf("/")));
        const found: StoredFile[] = [];
        let res = await this.call("/files/list_folder", { path: folder === "" ? ROOT : at(folder), recursive: true, limit: 2000 });
        for (let page = 1; ; page++) {
            if (isMissing(res)) return [];
            const body = JSON.parse(expectOk(res, t("backups.steps.listDropbox")).body.toString("utf8"));
            for (const entry of Array.isArray(body.entries) ? body.entries : []) {
                // cut by length: Dropbox may show a folder in another case than it was made in
                const name = String(entry.path_display ?? "").slice(ROOT.length + 1);
                if (entry[".tag"] === "file" && name.startsWith(prefix)) found.push({ name, size: Number(entry.size) || 0 });
            }
            if (body.has_more !== true) return found;
            // pruning and usage from part of a listing would be wrong, so none is used
            if (page === PAGES_MAX) throw new Error(t("backups.cloud.dropboxTooLong", { max: PAGES_MAX }));
            res = await this.call("/files/list_folder/continue", { cursor: body.cursor });
        }
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
        const commit = { path: at(name), mode: "overwrite", mute: true };
        const piece = (sent: number) => ({ path: from.path, start: from.start + sent, size: Math.min(this.pieceBytes, from.size - sent) });
        const send = async (path: string, arg: unknown, sent: number) => expectOk(
            await this.content(path, arg, { bodyFile: piece(sent), timeoutMs: 120_000, onProgress: onProgress && ((done) => onProgress(sent + done)), signal }),
            t("backups.steps.uploadDropbox"),
        );
        if (from.size <= this.pieceBytes) {
            await send("/files/upload", commit, 0);
            return;
        }
        const started = await send("/files/upload_session/start", {}, 0);
        const session_id = JSON.parse(started.body.toString("utf8")).session_id;
        if (typeof session_id !== "string") throw new Error(t("backups.cloud.dropboxNoSession"));
        let sent = this.pieceBytes;
        for (; from.size - sent > this.pieceBytes; sent += this.pieceBytes) await send("/files/upload_session/append_v2", { cursor: { session_id, offset: sent } }, sent);
        await send("/files/upload_session/finish", { cursor: { session_id, offset: sent }, commit }, sent);
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        const res = await this.content("/files/download", { path: at(name) }, { toFile: destPath, maxFileBytes: maxBytes, timeoutMs: 120_000, onProgress });
        if (isMissing(res)) throw new Error(t("backups.cloud.notInDropbox", { name }));
        expectOk(res, t("backups.steps.downloadDropbox"));
    }

    async remove(name: string): Promise<void> {
        const res = await this.call("/files/delete_v2", { path: at(name) });
        if (!isMissing(res)) expectOk(res, t("backups.steps.deleteDropbox"));
    }
}
