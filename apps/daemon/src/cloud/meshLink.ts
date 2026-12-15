// Has Cloud list every computer of the mesh while it is linked, each with the
// mesh key's certificate for its identity key, and take off the ones removed.
// Cloud's answer grants nothing and takes nothing: a refusal is tried again
// later, and never changes what this computer trusts.
import { cloudError, decode, readJsonResponse, type ComputerListing } from "@mileniumhq/paperapi/cloud/trust";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { CloudFacts } from "../peers/cloudLine";
import { computerIdOf, type CloudTrustStore, type LinkView } from "./trustStore";

const CLOUD_TIMEOUT_MS = 20_000;
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
const ERROR_BODY_MAX = 16 * 1024;

/** a computer of the list, this one too, as the mesh link reads it */
/** how the Cloud calls go out; tests point it at a fake Cloud */
export type CloudFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface MeshComputer {
    name: string;
    cloud?: CloudFacts;
    gone: boolean;
}

export interface CloudMeshLinkOptions {
    trustStore: CloudTrustStore;
    /** every computer the list has had, this one included */
    computers(): MeshComputer[];
    fetchImpl?: CloudFetch;
}

export class CloudMeshLink {
    private running = false;
    private current: Promise<void> | null = null;
    private again = false;
    private retry: ReturnType<typeof setTimeout> | null = null;
    private retryMs = RETRY_FIRST_MS;
    /** why the last pass failed, until one goes through */
    private failure: Error | null = null;
    /** what Cloud last took, so the same listing isn't sent again */
    private sent = "";

    constructor(private readonly opts: CloudMeshLinkOptions) {}

    start(): void {
        this.running = true;
        void this.check();
    }

    stop(): void {
        this.running = false;
        this.sent = "";
        if (this.retry) clearTimeout(this.retry);
        this.retry = null;
    }

    /** Lists the mesh as it stands; resolves once a pass that began after the call is done. */
    check(): Promise<void> {
        if (!this.running) return Promise.resolve();
        if (this.current) {
            this.again = true;
            return this.current;
        }
        this.current = this.loop().finally(() => {
            this.current = null;
        });
        return this.current;
    }

    /** Why the mesh couldn't be listed last, or null. */
    lastFailure(): Error | null {
        return this.failure;
    }

    private async loop(): Promise<void> {
        do {
            this.again = false;
            try {
                await this.pass();
                this.failure = null;
                this.retryMs = RETRY_FIRST_MS;
            } catch (err) {
                // quiet: no one to tell from the background; it's tried again soon, and the account shows the computer as offline meanwhile
                this.failure = err instanceof Error ? err : new Error(String(err));
                logger.warn("[CloudMeshLink] Cloud didn't list this mesh's computers:", this.failure.message);
                this.retryLater();
            }
        } while (this.again && this.running);
    }

    private retryLater(): void {
        if (this.retry || !this.running) return;
        this.retry = setTimeout(() => {
            this.retry = null;
            void this.check();
        }, this.retryMs);
        unrefTimer(this.retry);
        this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
    }

    /** what Cloud lists this computer with, for the desktop to link it under the owner's account */
    async ownListing(): Promise<ComputerListing> {
        const link = await this.opts.trustStore.link();
        if (!link) throw new Error("This computer isn't linked");
        const own = (await this.listings(link)).computers.find((c) => c.computerId === link.computerId);
        if (!own) throw new Error("This computer's Cloud identity isn't ready yet");
        return own;
    }

    private async listings(link: LinkView): Promise<{ computers: ComputerListing[]; removed: string[] }> {
        const { trustStore } = this.opts;
        const ownId = link.computerId;
        const computers: ComputerListing[] = [];
        const removed: string[] = [];
        for (const computer of this.opts.computers()) {
            if (!computer.cloud) continue;
            const computerId = await computerIdOf(computer.cloud.identityPublicKey);
            if (computer.gone) {
                if (computerId !== ownId) removed.push(computerId);
                continue;
            }
            computers.push({
                computerId,
                linkId: await trustStore.linkIdFor(computerId),
                identityPublicKey: computer.cloud.identityPublicKey,
                meshId: link.meshId,
                meshPublicKey: link.meshPublicKey,
                memberCert: await trustStore.memberCert(computerId, computer.cloud.identityPublicKey),
                daemonTokenHash: computerId === ownId ? trustStore.daemonTokenHash() : computer.cloud.daemonTokenHash,
                controllerCount: link.controllers.length,
                name: computer.name.slice(0, 80),
                os: computer.cloud.os.slice(0, 32),
                arch: computer.cloud.arch.slice(0, 32),
                daemonVersion: computer.cloud.daemonVersion.slice(0, 32),
            });
        }
        return { computers, removed: removed.filter((id) => !computers.some((c) => c.computerId === id)) };
    }

    private async pass(): Promise<void> {
        const { trustStore } = this.opts;
        const link = await trustStore.link();
        // a passkey endorses a rotated mesh before Cloud knows it
        if (!link || !link.endorsed) return;
        const { computers, removed } = await this.listings(link);
        computers.sort((a, b) => (a.computerId < b.computerId ? -1 : 1));
        removed.sort();
        const body = JSON.stringify({ computers, removed });
        const sending = `${link.target.cloudOrigin}\n${link.meshId}\n${body}`;
        if (sending === this.sent) return;

        const res = await (this.opts.fetchImpl ?? fetch)(`${link.target.cloudOrigin}/v1/meshes/${encodeURIComponent(link.meshId)}/computers`, {
            method: "POST",
            redirect: "error",
            headers: { Authorization: `Bearer ${trustStore.daemonToken()}`, "Content-Type": "application/json" },
            body,
            signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
        });
        if (!res.ok) throw await cloudRefusal(res);
        // what Cloud answers is only an echo: nothing here reads it
        await res.body?.cancel();
        this.sent = sending;
    }
}

/** an Error saying what Cloud refused, from its answer as far as it can be read */
export async function cloudRefusal(res: Response): Promise<Error> {
    let said = "";
    try {
        said = `: ${decode(cloudError, await readJsonResponse(res, ERROR_BODY_MAX), "error").error}`;
    } catch {
        // quiet: an answer that isn't Cloud's error shape is said by its status alone
    }
    return new Error(`Paperboard Cloud answered ${res.status}${said}`);
}
