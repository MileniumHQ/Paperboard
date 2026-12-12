// Backup files in Paperboard's own folder in OneDrive (Apps/Paperboard), the
// only one its sign-in sees. A file's name is its path there. Microsoft hands
// out a new refresh token with every access token, good for 90 days.
import { assertSecureUrl, expectOk, httpRequest, type HttpRequestInit, type HttpResult } from "./http";
import { accessToken, patiently } from "./cloudToken";
import { isRecord } from "../core/storage";
import type { BackupStore, BytesProgress, FileSlice, StoredFile } from "./types";
import { t } from "../lang";

export interface OneDriveEndpoints {
    tokenUrl: string;
    apiBase: string;
}

export const MICROSOFT_ENDPOINTS: OneDriveEndpoints = {
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    apiBase: "https://graph.microsoft.com/v1.0",
};

export interface OneDriveSettings {
    clientId: string;
    /** the drive the sign-in is for, so signing in again can't change whose it is */
    driveId: string;
}

export interface OneDriveCredentials {
    refreshToken: string;
    onRefreshToken: (token: string) => void;
}

const ROOT = "/me/drive/special/approot";
const PAGES_MAX = 100;
// Microsoft takes pieces that are multiples of 320 KiB, at most 60 MiB each
const PIECE_BYTES = 100 * 320 * 1024;

const encoded = (name: string) => name.split("/").map(encodeURIComponent).join("/");
const at = (name: string) => (name === "" ? ROOT : `${ROOT}:/${encoded(name)}:`);

export class OneDriveBackupStore implements BackupStore {
    constructor(
        private readonly locationId: string,
        private readonly settings: OneDriveSettings,
        private readonly credentials: OneDriveCredentials,
        private readonly endpoints: OneDriveEndpoints = MICROSOFT_ENDPOINTS,
        private readonly pieceBytes = PIECE_BYTES,
    ) {
        for (const url of [endpoints.tokenUrl, endpoints.apiBase]) assertSecureUrl(url, t("backups.addresses.microsoftEndpoint"));
    }

    private async api(path: string, init: HttpRequestInit = {}): Promise<HttpResult> {
        const token = await accessToken({
            locationId: this.locationId,
            service: "Microsoft",
            tokenUrl: this.endpoints.tokenUrl,
            form: { client_id: this.settings.clientId, refresh_token: this.credentials.refreshToken },
            onRefreshToken: this.credentials.onRefreshToken,
        });
        return patiently(path.startsWith("http") ? path : `${this.endpoints.apiBase}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
    }

    private async json(path: string, what: string): Promise<unknown> {
        return JSON.parse(expectOk(await this.api(path), what).body.toString("utf8"));
    }

    /** the drive Paperboard's folder is in */
    async driveId(): Promise<string> {
        const body = await this.json(ROOT, t("backups.steps.reachOnedriveFolder"));
        const id = isRecord(body) && isRecord(body.parentReference) ? body.parentReference.driveId : undefined;
        if (typeof id !== "string" || !id) throw new Error(t("backups.cloud.onedriveNoAccount"));
        return id;
    }

    async check(): Promise<void> {
        if ((await this.driveId()) !== this.settings.driveId) throw new Error(t("backups.cloud.onedriveOtherAccount"));
    }

    async available(): Promise<number | null> {
        const res = await this.api("/me/drive?$select=quota");
        // an account that keeps its space to itself has its folder anyway
        if (res.status === 403) return null;
        const left = JSON.parse(expectOk(res, t("backups.steps.readOnedriveStorage")).body.toString("utf8")).quota?.remaining;
        return typeof left === "number" ? left : null;
    }

    private async children(folder: string): Promise<{ name: string; size: number; folder: boolean }[]> {
        const out: { name: string; size: number; folder: boolean }[] = [];
        let next: string | null = `${at(folder)}/children?$select=name,size,folder&$top=999`;
        for (let page = 0; next; page++) {
            // pruning and usage from part of a listing would be wrong, so none is used
            if (page === PAGES_MAX) throw new Error(t("backups.cloud.onedriveTooLong", { max: PAGES_MAX }));
            const res = await this.api(next);
            if (res.status === 404) return out;
            const body = JSON.parse(expectOk(res, t("backups.steps.listOnedrive")).body.toString("utf8"));
            for (const item of Array.isArray(body.value) ? body.value : []) out.push({ name: String(item.name), size: Number(item.size) || 0, folder: item.folder !== undefined });
            next = typeof body["@odata.nextLink"] === "string" ? body["@odata.nextLink"] : null;
            if (next && !next.startsWith(this.endpoints.apiBase)) throw new Error(t("backups.cloud.onedriveElsewhere"));
        }
        return out;
    }

    async list(prefix: string): Promise<StoredFile[]> {
        const found: StoredFile[] = [];
        const folders = [prefix.slice(0, Math.max(0, prefix.lastIndexOf("/")))];
        for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
            for (const item of await this.children(folder)) {
                const name = folder === "" ? item.name : `${folder}/${item.name}`;
                if (item.folder) {
                    if (name.startsWith(prefix) || prefix.startsWith(`${name}/`)) folders.push(name);
                } else if (name.startsWith(prefix)) found.push({ name, size: item.size });
            }
        }
        return found;
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
        // an upload session can't be of nothing
        if (from.size === 0) {
            expectOk(await this.api(`${at(name)}/content`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: "" }), t("backups.steps.uploadOnedrive"));
            return;
        }
        const session = expectOk(
            await this.api(`${at(name)}/createUploadSession`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }),
            }),
            t("backups.steps.startOnedriveUpload"),
        );
        const uploadUrl = JSON.parse(session.body.toString("utf8")).uploadUrl;
        if (typeof uploadUrl !== "string") throw new Error(t("backups.cloud.onedriveNoSession"));
        assertSecureUrl(uploadUrl, t("backups.addresses.onedriveUpload"));
        try {
            for (let sent = 0; sent < from.size; sent += this.pieceBytes) {
                const size = Math.min(this.pieceBytes, from.size - sent);
                expectOk(
                    // the address is its own sign-in
                    await patiently(uploadUrl, {
                        method: "PUT",
                        headers: { "Content-Range": `bytes ${sent}-${sent + size - 1}/${from.size}` },
                        bodyFile: { path: from.path, start: from.start + sent, size },
                        timeoutMs: 120_000,
                        onProgress: onProgress && ((done) => onProgress(sent + done)),
                        signal,
                    }),
                    t("backups.steps.uploadOnedrive"),
                );
            }
        } catch (err) {
            // quiet: OneDrive drops an unfinished upload by itself in days; the failure is thrown
            await httpRequest(uploadUrl, { method: "DELETE" }).catch(() => null);
            throw err;
        }
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        const init = { toFile: destPath, maxFileBytes: maxBytes, timeoutMs: 120_000, onProgress };
        const res = await this.api(`${at(name)}/content`, init);
        if (res.status === 404) throw new Error(t("backups.cloud.notInOnedrive", { name }));
        const there = res.headers.location;
        if (res.status !== 302 || typeof there !== "string") {
            expectOk(res, t("backups.steps.downloadOnedrive"));
            return;
        }
        assertSecureUrl(there, t("backups.addresses.onedriveDownload"));
        expectOk(await patiently(there, init), t("backups.steps.downloadOnedrive"));
    }

    async remove(name: string): Promise<void> {
        const res = await this.api(at(name).slice(0, -1), { method: "DELETE" });
        if (res.status !== 404) expectOk(res, t("backups.steps.deleteOnedrive"));
    }
}
