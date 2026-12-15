// Has Cloud list every computer of the mesh while it is linked and this
// computer's relay is up (DaemonCloud starts and stops it with the relay),
// each with the mesh key's certificate for its identity key, and take off the
// ones removed. After an unpair, the computer that rotated the mesh also
// leaves the new mesh with Cloud for each computer that stays, sealed to its
// published seal key (the door's sealMeshRotation), so computers that meet
// only through Cloud move too.
// Cloud's answer grants nothing and takes nothing: a refusal is tried again
// later, and never changes what this computer trusts.
import { cloudError, computerIdOf, computerName, cutText, decode, list, object, readJsonResponse, text, type ComputerListing, type SealedRotation, Verified } from "@mileniumhq/paperapi/cloud/trust";
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { CloudFacts } from "../peers/cloudLine";
import type { CloudTrustStore, LinkView } from "./trustStore";

const CLOUD_TIMEOUT_MS = 20_000;
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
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
    gone: boolean;
}

export interface CloudMeshLinkOptions {
    trustStore: CloudTrustStore;
    /** this computer as it stands, paired or not */
    own(): Promise<{ name: string; cloud: CloudFacts }>;
    /** every computer the paired list has had; this one's own line there is passed over */
    computers(): MeshComputer[];
    /**
     * the computers taken out of the list: a sealed rotation carries their lines (the trust store's takeRotation),
     * so one that moves to the new mesh drops them first. Those that stay reach it with the mesh's own sync.
     */
    members(): unknown;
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
    /** the rotation sealed to each computer, and what it was sealed from: it is sealed again only when that changed */
    private sealed = new Map<string, { from: string; rotation: SealedRotation }>();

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
        return (await this.listings(link)).own;
    }

    private async listings(link: LinkView): Promise<{ own: ComputerListing; computers: ComputerListing[]; removed: string[]; sealTo: Map<string, string> }> {
        const ownId = link.computerId;
        const self = await this.opts.own();
        const own = await this.listing(link, ownId, self.name, self.cloud);
        const computers: ComputerListing[] = [own];
        const removed: string[] = [];
        const sealTo = new Map<string, string>();
        for (const computer of this.opts.computers()) {
            if (!computer.cloud) continue;
            const computerId = await computerIdOf(computer.cloud.identityPublicKey);
            if (computerId === ownId) continue;
            if (computer.gone) {
                removed.push(computerId);
                continue;
            }
            computers.push(await this.listing(link, computerId, computer.name, computer.cloud));
            sealTo.set(computerId, computer.cloud.sealPublicKey);
        }
        return { own, computers, removed: removed.filter((id) => !computers.some((c) => c.computerId === id)), sealTo };
    }

    /** a rotated mesh, sealed to each computer listed with it; none until a passkey endorsed it here */
    private async rotations(link: LinkView, sealTo: Map<string, string>): Promise<Array<{ computerId: string; rotation: SealedRotation }>> {
        const record = Verified.expect(link.record, "link_record");
        if (record.record.lineage.length === 0) return [];
        const sealed: Array<{ computerId: string; rotation: SealedRotation }> = [];
        const members = this.opts.members();
        const mesh = `${link.meshId}\n${JSON.stringify(record)}\n${JSON.stringify(members)}`;
        const kept = new Map<string, { from: string; rotation: SealedRotation }>();
        for (const [computerId, to] of [...sealTo].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const from = `${to}\n${mesh}`;
            const before = this.sealed.get(computerId);
            const rotation = before?.from === from ? before.rotation : await this.opts.trustStore.sealRotation(to, members);
            if (!rotation) return [];
            kept.set(computerId, { from, rotation });
            sealed.push({ computerId, rotation });
        }
        this.sealed = kept;
        return sealed;
    }

    private async listing(link: LinkView, computerId: string, name: string, cloud: CloudFacts): Promise<ComputerListing> {
        const { trustStore } = this.opts;
        const listedName = computerName(cutText(name, 80), "name");
        return {
            computerId,
            linkId: await trustStore.linkIdFor(computerId),
            identityPublicKey: cloud.identityPublicKey,
            meshId: link.meshId,
            meshPublicKey: link.meshPublicKey,
            memberCert: await trustStore.memberCert(computerId, cloud.identityPublicKey, listedName),
            daemonTokenHash: cloud.daemonTokenHash,
            controllerCount: link.controllers.length,
            name: listedName,
            os: cloud.os.slice(0, 32),
            arch: cloud.arch.slice(0, 32),
            daemonVersion: cloud.daemonVersion.slice(0, 32),
        };
    }

    private async pass(): Promise<void> {
        const { trustStore } = this.opts;
        const link = await trustStore.link();
        // a passkey endorses a rotated mesh before Cloud knows it
        if (!link || !link.endorsed) return;
        const { computers, removed, sealTo } = await this.listings(link);
        computers.sort((a, b) => (a.computerId < b.computerId ? -1 : 1));
        removed.sort();
        // each seal is fresh, so the listing and who it's sealed to say whether anything is new
        // the mesh's signed record, so browsers can tell a mesh an unpair replaced
        const record = Verified.expect(link.record, "link_record");
        const sending = `${link.target.cloudOrigin}\n${link.meshId}\n${JSON.stringify({ computers, removed, record, sealTo: [...sealTo].sort() })}`;
        if (sending === this.sent) return;
        const body = JSON.stringify({ computers, removed, record, rotations: await this.rotations(link, sealTo) });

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
