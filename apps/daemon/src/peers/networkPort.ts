// The port other computers reach this daemon at, when it was started for
// this computer only (the app's own daemon). It opens beside the loopback
// listener while the daemon runs, once the person adds a computer, and its
// port is kept in local/network.json: the file is their say-so, so the port
// opens again on the next start. A daemon that already listens on the
// network has nothing to open.
import * as fs from "fs";
import * as https from "https";
import * as path from "path";
import { isRecord, readStateFileSync, writeJsonAtomicSync } from "../core/storage";
import { logger } from "../core/logger";
import { listenHost } from "../core/util";
import { createHostAuthorityCheck } from "../server/hostAuthority";
import { advertisePaperCrane, type AdvertisementHandle } from "../system/discovery";
import { certFingerprint } from "../security/pinnedTls";
import { loadOrCreateTlsIdentity } from "../security/tlsIdentity";
import { errorCode } from "@mileniumhq/paperapi/errors";
import type { PaperSymbol } from "@mileniumhq/paperapi";

export const NETWORK_HOST = "::";

export interface NetworkAddress {
    port: number;
    cert: string;
}

export interface NetworkPortOptions {
    /** local/ */
    dir: string;
    /** the port it asks for first */
    preferredPort: number;
    /** serves the daemon on a listener */
    serve: (listener: https.Server, allowsHost: (authority: string | undefined) => boolean) => void;
    /** the daemon's own network address, when it was started on the network */
    own: () => NetworkAddress | null;
    /** why this daemon never opens to the network, when it doesn't */
    refusal: string | null;
    /** the symbol announced on the network, or null to skip advertising */
    advertise: PaperSymbol | null;
    /** the address other computers use changed; null: none */
    onChange: (address: NetworkAddress | null) => void;
}

export class NetworkPort {
    private listener: https.Server | null = null;
    private address: NetworkAddress | null = null;
    private advertisement: AdvertisementHandle | null = null;
    // opening and closing one after the other, in the order they were asked for
    private queue: Promise<unknown> = Promise.resolve();
    private stopped = false;
    private readonly file: string;

    constructor(private readonly options: NetworkPortOptions) {
        this.file = path.join(options.dir, "network.json");
    }

    /** where other computers reach this one, or null while they can't */
    current(): NetworkAddress | null {
        return this.options.own() ?? this.address;
    }

    /** the person said so on an earlier run */
    isKept(): boolean {
        return fs.existsSync(this.file);
    }

    setIcon(icon: PaperSymbol): void {
        if (this.options.advertise === null) return;
        this.options.advertise = icon;
        this.advertisement?.setIcon(icon);
    }

    open(): Promise<NetworkAddress> {
        return this.next(async () => {
            const open = this.current();
            if (open) return open;
            if (this.options.refusal) throw new Error(this.options.refusal);
            if (this.stopped) throw new Error("Paperboard Server is stopping");
            const identity = loadOrCreateTlsIdentity(this.options.dir);
            const kept = readStateFileSync<{ port?: unknown }>(this.file, {}, "network port", isRecord).port;
            const wanted = typeof kept === "number" && Number.isInteger(kept) && kept > 0 && kept <= 65535 ? kept : this.options.preferredPort;
            const listener = await this.listen(identity, wanted);
            const port = (listener.address() as { port: number }).port;
            try {
                writeJsonAtomicSync(this.file, { port }, { mode: 0o600 });
            } catch (err) {
                listener.close();
                throw err;
            }
            this.listener = listener;
            this.address = { port, cert: identity.cert };
            if (this.options.advertise) {
                this.advertisement = advertisePaperCrane({ port, host: NETWORK_HOST, fingerprint: certFingerprint(identity.cert), icon: this.options.advertise });
            }
            logger.info(`[Paperboard Server] other computers can reach this one on port ${port}`);
            this.options.onChange(this.address);
            return this.address;
        });
    }

    /** back to this computer only, unless it is used again once what was asked for before is done */
    close(inUse: () => boolean = () => false): Promise<void> {
        return this.next(async () => {
            if (inUse()) return;
            fs.rmSync(this.file, { force: true });
            if (!this.listener) return;
            this.shut();
            logger.info("[Paperboard Server] only this computer can reach this daemon again");
            this.options.onChange(null);
        });
    }

    /** the daemon ends; the port opens again on its next start */
    stop(): void {
        this.stopped = true;
        this.shut();
    }

    private shut(): void {
        this.advertisement?.stop();
        this.advertisement = null;
        this.listener?.close();
        this.listener?.closeAllConnections();
        this.listener = null;
        this.address = null;
    }

    private async listen(identity: { key: string; cert: string }, wanted: number): Promise<https.Server> {
        try {
            return await this.listenOn(identity, wanted);
        } catch (err) {
            // Windows answers EACCES for the ranges Hyper-V and WSL set aside, chosen anew at each boot
            if (errorCode(err) !== "EADDRINUSE" && errorCode(err) !== "EACCES") throw err;
            // another program has it; paired computers find the new port over mDNS
            logger.warn(`[Paperboard Server] port ${wanted} is taken; other computers reach this one on another`);
            return this.listenOn(identity, 0);
        }
    }

    private listenOn(identity: { key: string; cert: string }, port: number): Promise<https.Server> {
        const listener = https.createServer({ key: identity.key, cert: identity.cert });
        // read anew each time: a laptop's addresses change under it
        this.options.serve(listener, (authority) => createHostAuthorityCheck(NETWORK_HOST)(authority));
        return new Promise((resolve, reject) => {
            listener.once("error", reject);
            listener.listen(port, listenHost(NETWORK_HOST), () => {
                listener.off("error", reject);
                listener.on("error", (err) => logger.error("[Paperboard Server] the network port failed:", err));
                if (this.stopped) {
                    listener.close();
                    reject(new Error("Paperboard Server is stopping"));
                } else resolve(listener);
            });
        });
    }

    private next<T>(run: () => Promise<T>): Promise<T> {
        const result = this.queue.then(run);
        // quiet: each caller hears its own failure; the next one still runs
        this.queue = result.catch(() => undefined);
        return result;
    }
}
