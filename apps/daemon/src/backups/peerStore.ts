// Backup files on another paired computer, in its own backups folder. Its
// daemon is asked for what is there over the connection computers have
// anyway; the files themselves travel over its WebDAV, to the address that
// answered. A computer that is off fails as one that couldn't be reached:
// nothing goes anywhere else.
import { PeerRefusal } from "../peers/askPeer";
import type { Peers } from "../peers/peers";
import { Refusal } from "../rpc/errors";
import { pinnedTlsOptions } from "../security/pinnedTls";
import { expectOk, httpRequest, type HttpRequestInit } from "./http";
import type { BackupStore, BytesProgress, FileSlice, StoredFile } from "./types";
import { t } from "../lang";

/** what a computer answers of its own folder */
export interface StoredAnswer {
    files: StoredFile[];
    available: number | null;
}

export class PeerBackupStore implements BackupStore {
    constructor(
        private readonly peers: Pick<Peers, "askComputer">,
        private readonly computerId: string,
        private readonly name: string,
    ) {}

    private async ask(action: string, params: Record<string, unknown>) {
        try {
            return await this.peers.askComputer(this.computerId, action, params);
        } catch (err) {
            // it answered, and said why not
            if (err instanceof PeerRefusal || err instanceof Refusal) throw new Error(t("backups.peer.said", { computer: this.name, reason: err.message }), { cause: err });
            throw new Error(t("backups.peer.unreachable", { computer: this.name }), { cause: err });
        }
    }

    private async stored(prefix: string): Promise<StoredAnswer> {
        return (await this.ask("backup:stored", { prefix })).answer as StoredAnswer;
    }

    private async transfer(where: { host: string; port: number; cert: string; token: string }, name: string, init: HttpRequestInit) {
        const host = where.host.includes(":") && !where.host.startsWith("[") ? `[${where.host}]` : where.host;
        return httpRequest(`https://${host}:${where.port}/dav/backups/panels/${name.split("/").map(encodeURIComponent).join("/")}`, {
            ...init,
            headers: { Authorization: `Bearer ${where.token}`, ...init.headers },
            tls: pinnedTlsOptions(where.cert),
            timeoutMs: 120_000,
        });
    }

    async check(): Promise<void> {
        await this.stored("");
    }

    async available(): Promise<number | null> {
        return (await this.stored("")).available;
    }

    async list(prefix: string): Promise<StoredFile[]> {
        return (await this.stored(prefix)).files;
    }

    async put(name: string, from: FileSlice, onProgress?: BytesProgress, signal?: AbortSignal): Promise<void> {
        const where = await this.ask("backup:stored-folder", { name });
        expectOk(await this.transfer(where, name, { method: "PUT", bodyFile: from, onProgress, signal }), t("backups.steps.sendPeer", { computer: this.name }));
    }

    async get(name: string, destPath: string, maxBytes: number, onProgress?: BytesProgress): Promise<void> {
        const where = await this.ask("backup:stored-folder", { name });
        expectOk(await this.transfer(where, name, { toFile: destPath, maxFileBytes: maxBytes, onProgress }), t("backups.steps.getPeer", { computer: this.name }));
    }

    async remove(name: string): Promise<void> {
        await this.ask("backup:stored-remove", { name });
    }
}
