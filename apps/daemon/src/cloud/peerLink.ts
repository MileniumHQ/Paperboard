// Links every computer paired with a linked one, so signing in on one links
// them all, and a computer that pairs or comes online later follows without
// a button. An unlinked computer asks in each peer sync (join); a linked peer
// has Cloud list it in the same account and mesh, then hands it its link,
// which the unlinked computer takes itself (CloudTrustStore.adoptPeerLink).
import type { PeerCloudJoin, PeerCloudLink } from "@mileniumhq/paperapi/protocol";
import { logger } from "../core/logger";
import type { PeerCloudTalk } from "../peers/peers";
import type { CloudTrustStore } from "./trustStore";

/** how long a join Cloud refused waits before it's tried again */
const RETRY_MS = 10 * 60_000;
const CLOUD_TIMEOUT_MS = 20_000;

export interface CloudPeerLinkerOptions {
    trustStore: CloudTrustStore;
    /** this computer's id, as its peers know it */
    ownId(): string;
    /** what Cloud lists this computer as, once a peer links it */
    ownFacts(): { name: string; os: string; arch: string; daemonVersion: string };
    /** a peer's link is ready: tell it now rather than at the next round */
    onReady(peerId: string): void;
    /** this computer took a peer's link */
    onLinked(): void;
    fetchImpl?: typeof fetch;
}

export class CloudPeerLinker {
    /** links ready for peers, each answering the join it was made for */
    private readonly ready = new Map<string, PeerCloudLink>();
    private readonly enrolling = new Set<string>();
    private readonly refused = new Map<string, number>();
    private adopting = false;

    constructor(private readonly opts: CloudPeerLinkerOptions) {}

    /** What this computer tells a peer in a sync. */
    say(peerId: string): PeerCloudTalk {
        const join = this.opts.trustStore.joinRequest();
        if (join) return { join: { ...join, ...this.opts.ownFacts() } };
        const link = this.ready.get(peerId);
        return link ? { link } : {};
    }

    /** What a peer told this computer in a sync. */
    hear(peerId: string, talk: PeerCloudTalk, linked: boolean): void {
        if (talk.link) void this.adopt(talk.link);
        if (linked || !talk.join) {
            if (linked) this.ready.delete(peerId);
            return;
        }
        if (this.ready.get(peerId)?.daemonTokenHash === talk.join.daemonTokenHash) return;
        this.ready.delete(peerId);
        void this.enroll(peerId, talk.join);
    }

    /** This computer's link changed: what it had ready or refused was for the old one. */
    reset(): void {
        this.ready.clear();
        this.refused.clear();
    }

    private async enroll(peerId: string, join: PeerCloudJoin): Promise<void> {
        const key = `${peerId}\n${join.daemonTokenHash}`;
        if (this.enrolling.has(key) || (this.refused.get(key) ?? 0) > Date.now()) return;
        const { trustStore } = this.opts;
        const link = trustStore.getLink();
        if (!link || !trustStore.isLinked()) return;
        this.enrolling.add(key);
        try {
            const res = await (this.opts.fetchImpl ?? fetch)(`${link.cloudOrigin}/v1/computers/enroll`, {
                method: "POST",
                headers: { Authorization: `Bearer ${link.daemonToken}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                    computerId: peerId,
                    name: join.name,
                    os: join.os,
                    arch: join.arch,
                    daemonVersion: join.daemonVersion,
                    identityPublicKey: join.identityPublicKey,
                    daemonTokenHash: join.daemonTokenHash,
                    pinnedPasskeyCount: trustStore.getPinnedPasskeyIds().length,
                }),
                signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
            });
            if (!res.ok) throw new Error(`Cloud answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
            // relinked or unlinked meanwhile: the next sync asks again
            if (trustStore.getLink()?.daemonToken !== link.daemonToken) return;
            const handover = trustStore.handover(peerId, join.daemonTokenHash);
            if (!handover) return;
            this.ready.set(peerId, handover);
            this.refused.delete(key);
            this.opts.onReady(peerId);
        } catch (err) {
            // quiet: a background link with no one to tell; it's tried again later, and the account shows the computer as not linked
            this.refused.set(key, Date.now() + RETRY_MS);
            logger.warn(`[CloudPeerLink] Cloud didn't link paired computer ${peerId}:`, err instanceof Error ? err.message : err);
        } finally {
            this.enrolling.delete(key);
        }
    }

    private async adopt(peerLink: PeerCloudLink): Promise<void> {
        // a second peer's link, or one that came while this computer linked itself
        if (this.adopting || this.opts.trustStore.getLink()) return;
        this.adopting = true;
        try {
            await this.opts.trustStore.adoptPeerLink(this.opts.ownId(), peerLink);
            this.reset();
            this.opts.onLinked();
        } catch (err) {
            // quiet: nothing changed here; the peer offers its link again at the next sync, and the account shows this computer as not linked
            logger.warn("[CloudPeerLink] didn't take a paired computer's link:", err instanceof Error ? err.message : err);
        } finally {
            this.adopting = false;
        }
    }
}
