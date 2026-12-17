// Has Cloud list every paired computer while this one is linked and its
// relay is up (DaemonCloud starts and stops it with the relay), each with
// this computer's certificate that it is paired (COMPUTER_CERT_MS, renewed
// while both are listed), and take off the ones removed. A browser trusts a
// computer a passkey's link touch didn't cover through such a certificate
// from one it did.
// Cloud's answer grants nothing and takes nothing: a refusal is tried again
// later, and never changes what this computer trusts.
import { certifyComputer, cloudError, COMPUTER_CERT_MS, computerIdOf, computerName, cutText, decode, list, object, readJsonResponse, text, type ComputerListing } from "@mileniumhq/paperapi/cloud/trust";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { CloudFacts } from "../peers/cloudLine";
import { type CloudTrustStore, linkIdOf, type LinkView } from "./trustStore";

const CLOUD_TIMEOUT_MS = 20_000;
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
// certificates run to the end of a day, so the listing changes once a day and is sent again then
const DAY_MS = 24 * 60 * 60 * 1000;
const RENEW_EVERY_MS = 60 * 60 * 1000;
const ERROR_BODY_MAX = 16 * 1024;
const ANSWER_MAX_BYTES = 4 * 1024 * 1024;
// the computers Cloud kept as they were, listed with another token than the one this computer sent: read only to say so
const listedAnswer = object({ computers: (value) => value, refused: list(text(128), 2000) });

/** how the Cloud calls go out; tests point it at a fake Cloud */
export type CloudFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** a computer of the list, this one too, as the mesh link reads it */
export interface MeshComputer {
    name: string;
    cloud?: CloudFacts;
    /** its life as a member (Peers.cloudComputers): what a certificate for it names */
    life: number;
    gone: boolean;
}

export interface CloudMeshLinkOptions {
    trustStore: CloudTrustStore;
    /** this computer as it stands, paired or not */
    own(): Promise<{ name: string; cloud: CloudFacts }>;
    /** every computer the paired list has had; this one's own line there is passed over */
    computers(): MeshComputer[];
    fetchImpl?: CloudFetch;
}

export class CloudMeshLink {
    private running = false;
    private current: Promise<void> | null = null;
    private again = false;
    private retry: ReturnType<typeof setTimeout> | null = null;
    private renew: ReturnType<typeof setInterval> | null = null;
    private retryMs = RETRY_FIRST_MS;
    /** why the last pass failed, until one goes through */
    private failure: Error | null = null;
    /** what Cloud last took, so the same listing isn't sent again */
    private sent = "";

    constructor(private readonly opts: CloudMeshLinkOptions) {}

    start(): void {
        this.running = true;
        if (!this.renew) {
            this.renew = setInterval(() => void this.check(), RENEW_EVERY_MS);
            unrefTimer(this.renew);
        }
        void this.check();
    }

    stop(): void {
        this.running = false;
        this.sent = "";
        if (this.retry) clearTimeout(this.retry);
        this.retry = null;
        if (this.renew) clearInterval(this.renew);
        this.renew = null;
    }

    /** Lists the paired computers as they stand; resolves once a pass that began after the call is done. */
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

    /** Why the computers couldn't be listed last, or null. */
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
                logger.warn("[CloudMeshLink] Cloud didn't list the paired computers:", this.failure.message);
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
        const self = await this.opts.own();
        return this.listing(link, link.computerId, self.name, self.cloud);
    }

    private async listings(link: LinkView): Promise<{ computers: ComputerListing[]; removed: string[] }> {
        const ownId = link.computerId;
        const self = await this.opts.own();
        const computers: ComputerListing[] = [await this.listing(link, ownId, self.name, self.cloud)];
        const removed: string[] = [];
        const identity = await this.opts.trustStore.getIdentityKeyPair();
        const expiresAt = Math.floor(Date.now() / DAY_MS) * DAY_MS + COMPUTER_CERT_MS;
        for (const computer of this.opts.computers()) {
            if (!computer.cloud) continue;
            const computerId = await computerIdOf(computer.cloud.identityPublicKey);
            if (computerId === ownId) continue;
            if (computer.gone) {
                removed.push(computerId);
                continue;
            }
            const cert = await certifyComputer({ identityKey: identity.privateKey, issuer: identity.publicKeyBase64Url, subjectKey: computer.cloud.identityPublicKey, life: computer.life, expiresAt });
            computers.push({ ...(await this.listing(link, computerId, computer.name, computer.cloud)), cert });
        }
        return { computers, removed: removed.filter((id) => !computers.some((c) => c.computerId === id)) };
    }

    private async listing(link: LinkView, computerId: string, name: string, cloud: CloudFacts): Promise<ComputerListing> {
        return {
            computerId,
            linkId: await linkIdOf(link.meshId, computerId),
            identityPublicKey: cloud.identityPublicKey,
            meshId: link.meshId,
            daemonTokenHash: cloud.daemonTokenHash,
            controllerCount: link.passkeys.length,
            name: computerName(cutText(name, 80), "name"),
            os: cloud.os.slice(0, 32),
            arch: cloud.arch.slice(0, 32),
            daemonVersion: cloud.daemonVersion.slice(0, 32),
        };
    }

    private async pass(): Promise<void> {
        const { trustStore } = this.opts;
        const link = await trustStore.link();
        if (!link) return;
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
        // what Cloud answers grants nothing: only the computers it didn't list are said
        const { refused } = decode(listedAnswer, await readJsonResponse(res, ANSWER_MAX_BYTES), "listed");
        if (refused.length > 0) {
            const names = computers.filter((c) => refused.includes(c.computerId)).map((c) => c.name);
            logger.warn(`[CloudMeshLink] Cloud didn't list ${names.join(", ") || refused.join(", ")}: it knows them by another token, until they sign in themselves`);
        }
        this.sent = sending;
    }
}

/** Cloud turned a request down; the status says how */
export class CloudRefused extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
        this.name = "CloudRefused";
    }
}

/** an Error saying what Cloud refused, from its answer as far as it can be read */
export async function cloudRefusal(res: Response): Promise<CloudRefused> {
    let said = "";
    try {
        said = `: ${decode(cloudError, await readJsonResponse(res, ERROR_BODY_MAX), "error").error}`;
    } catch {
        // quiet: an answer that isn't Cloud's error shape is said by its status alone
    }
    return new CloudRefused(res.status, `Paperboard Cloud answered ${res.status}${said}`);
}
