// Backup files in a "Paperboard Backups" folder Paperboard created in Google
// Drive (the drive.file scope sees only files this app made), each under its
// whole name. Access tokens come from the stored refresh token.
//
// A backup from before v0.5 is one file, its archive, with the record in its
// description: it is shown as the two files it would be at any other location.
import * as crypto from "crypto";
import * as fs from "fs";
import { logger } from "../core/logger";
import { assertSecureUrl, expectOk, httpRequest } from "./http";
import { parseBackupRecord, targetFolder, type BackupStore, type BytesProgress, type FileSlice, type StoredFile } from "./types";
import { panelFilesDirName } from "../core/storage";

export interface DriveEndpoints {
    tokenUrl: string;
    apiBase: string;
    uploadBase: string;
}

export const GOOGLE_ENDPOINTS: DriveEndpoints = {
    tokenUrl: "https://oauth2.googleapis.com/token",
    apiBase: "https://www.googleapis.com/drive/v3",
    uploadBase: "https://www.googleapis.com/upload/drive/v3",
};

export const DRIVE_FOLDER_NAME = "Paperboard Backups";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const LIST_PAGES_MAX = 20;

export interface DriveSettings {
    clientId: string;
    folderId: string;
}

export interface DriveCredentials {
    clientSecret: string;
    refreshToken: string;
}

// access tokens per destination; one entry per configured destination,
// dropped when the destination is removed
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export function forgetDriveToken(locationId: string): void {
    tokenCache.delete(locationId);
}

function quote(value: string): string {
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

const OLD_NAME = /\/(\d{8}-\d{6}-[0-9a-f]{6})(\.json|\.pbbackup)$/;

/** a backup from before v0.5, as the record and archive any other location would hold */
function oldNames(file: { size?: unknown; description?: unknown; appProperties: Record<string, unknown> }, listedDir: string): StoredFile[] {
    const text = String(file.description ?? "");
    let base: string;
    try {
        const record = parseBackupRecord(JSON.parse(text));
        if (!record) throw new Error("it is not a backup's record");
        base = `${panelFilesDirName(record.panelId)}/${targetFolder(record.target)}/${record.id}`;
    } catch (err) {
        // quiet: it is listed under the name its properties say, and reading it there fails the listing
        logger.warn("[backups] a Google Drive backup has no readable record:", err);
        const { pbPanel, pbTarget, pbBackup } = file.appProperties;
        const ours = crypto.createHash("sha256").update(listedDir).digest("hex").slice(0, 40) === pbPanel;
        if (!ours) return [];
        base = `${listedDir}/${String(pbTarget)}/${String(pbBackup)}`;
    }
    return [{ name: `${base}.json`, size: Buffer.byteLength(text) }, { name: `${base}.pbbackup`, size: Number(file.size) || 0 }];
}

export class DriveBackupStore implements BackupStore {
    constructor(
        private readonly locationId: string,
        private readonly settings: DriveSettings,
        private readonly credentials: DriveCredentials,
        private readonly endpoints: DriveEndpoints = GOOGLE_ENDPOINTS,
    ) {
        for (const url of [endpoints.tokenUrl, endpoints.apiBase, endpoints.uploadBase]) assertSecureUrl(url, "A Google endpoint");
    }

    private async accessToken(): Promise<string> {
        const cached = tokenCache.get(this.locationId);
        if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
        const res = await httpRequest(this.endpoints.tokenUrl, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: this.settings.clientId,
                client_secret: this.credentials.clientSecret,
                refresh_token: this.credentials.refreshToken,
                grant_type: "refresh_token",
            }).toString(),
            maxBytes: 64 * 1024,
        });
        if (res.status === 400 || res.status === 401) {
            throw new Error("Google refused the saved sign-in. Reconnect this backup location in Settings › Computers, under Backups");
        }
        const body = JSON.parse(expectOk(res, "Refreshing the Google sign-in").body.toString("utf8"));
        if (typeof body.access_token !== "string") throw new Error("Google sent no access token");
        tokenCache.set(this.locationId, { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000 });
        return body.access_token;
    }

    private async api(path: string, init: Parameters<typeof httpRequest>[1] = {}, base = this.endpoints.apiBase) {
        const token = await this.accessToken();
        return httpRequest(`${base}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
    }

    private async files(query: string, fields: string): Promise<any[]> {
        const out: any[] = [];
        let pageToken = "";
        for (let page = 0; page < LIST_PAGES_MAX; page++) {
            const params = new URLSearchParams({ q: query, fields: `nextPageToken, files(${fields})`, pageSize: "1000", spaces: "drive" });
            if (pageToken) params.set("pageToken", pageToken);
            const body = JSON.parse(expectOk(await this.api(`/files?${params}`), "Listing Google Drive").body.toString("utf8"));
            out.push(...(Array.isArray(body.files) ? body.files : []));
            pageToken = typeof body.nextPageToken === "string" ? body.nextPageToken : "";
            if (!pageToken) return out;
        }
        // pruning and usage from part of a listing would be wrong, so none is used
        throw new Error(`The Google Drive folder lists more than ${LIST_PAGES_MAX} pages; Paperboard stops there rather than work from part of it`);
    }

    private inFolder(): string {
        return `${quote(this.settings.folderId)} in parents and trashed = false`;
    }

    /** what files named this have for an id: one, unless an upload was cut off after Google kept it */
    private async idsOf(name: string): Promise<string[]> {
        const old = OLD_NAME.exec(name);
        const named = this.files(`${this.inFolder()} and name = ${quote(name)}`, "id, name");
        const both = old
            ? [named, this.files(`${this.inFolder()} and name = ${quote(`${old[1]}.pbbackup`)} and appProperties has { key='pbFormat' and value='2' }`, "id, name")]
            : [named];
        return (await Promise.all(both)).flat().map((file) => String(file.id));
    }

    /** creates the folder a new Drive location writes into; resolves with its id */
    async createFolder(): Promise<string> {
        const res = await this.api("/files?fields=id", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: FOLDER_MIME }),
        });
        const id = JSON.parse(expectOk(res, "Creating the Google Drive folder").body.toString("utf8")).id;
        if (typeof id !== "string") throw new Error("Google Drive did not return the new folder");
        return id;
    }

    async check(): Promise<void> {
        const res = await this.api(`/files/${encodeURIComponent(this.settings.folderId)}?fields=id,trashed`);
        const body = JSON.parse(expectOk(res, "Reaching the Google Drive folder").body.toString("utf8"));
        if (body.trashed) throw new Error(`The "${DRIVE_FOLDER_NAME}" folder is in the Google Drive trash`);
    }

    async available(): Promise<number | null> {
        const about = JSON.parse(expectOk(await this.api("/about?fields=storageQuota"), "Reading Google Drive storage").body.toString("utf8"));
        const limit = Number(about.storageQuota?.limit);
        const usage = Number(about.storageQuota?.usage ?? 0);
        return Number.isFinite(limit) ? Math.max(0, limit - usage) : null;
    }

    async list(prefix: string): Promise<StoredFile[]> {
        const found = new Map<string, StoredFile>();
        for (const file of await this.files(this.inFolder(), "id, name, size, description, appProperties")) {
            const names = file.appProperties?.pbFormat === "2" ? oldNames(file, prefix.split("/")[0]!) : [{ name: String(file.name), size: Number(file.size) || 0 }];
            for (const stored of names) if (stored.name.startsWith(prefix)) found.set(stored.name, stored);
        }
        return [...found.values()];
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress): Promise<void> {
        const session = expectOk(
            await this.api(
                "/files?uploadType=resumable",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                        "X-Upload-Content-Type": "application/octet-stream",
                        "X-Upload-Content-Length": String(from.size),
                    },
                    body: JSON.stringify({ name, parents: [this.settings.folderId], mimeType: "application/octet-stream" }),
                },
                this.endpoints.uploadBase,
            ),
            "Starting the Google Drive upload",
        );
        const location = session.headers.location;
        if (typeof location !== "string") throw new Error("Google Drive did not start an upload session");
        assertSecureUrl(location, "The Google Drive upload address");
        expectOk(
            await httpRequest(location, {
                method: "PUT",
                headers: { "Content-Type": "application/octet-stream" },
                bodyFile: from,
                timeoutMs: 120_000,
                onProgress,
            }),
            "Uploading to Google Drive",
        );
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        const [id] = await this.idsOf(name);
        if (!id) throw new Error(`${name} is not in Google Drive`);
        // a backup from before v0.5 keeps its record in its archive's description
        if (OLD_NAME.exec(name)?.[2] === ".json") {
            const res = expectOk(await this.api(`/files/${encodeURIComponent(id)}?fields=id,name,description,appProperties`), "Reading a backup record");
            const file = JSON.parse(res.body.toString("utf8"));
            if (file.appProperties?.pbFormat === "2") {
                await fs.promises.writeFile(destPath, String(file.description ?? ""), { flag: "wx", mode: 0o600 });
                return;
            }
        }
        expectOk(
            await this.api(`/files/${encodeURIComponent(id)}?alt=media`, { toFile: destPath, maxFileBytes: maxBytes, timeoutMs: 120_000, onProgress }),
            "Downloading from Google Drive",
        );
    }

    async remove(name: string): Promise<void> {
        for (const id of await this.idsOf(name)) {
            const res = await this.api(`/files/${encodeURIComponent(id)}`, { method: "DELETE" });
            if (res.status !== 404) expectOk(res, "Deleting from Google Drive");
        }
    }
}
