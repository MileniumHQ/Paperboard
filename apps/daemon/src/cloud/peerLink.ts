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
    /** peers Cloud took, by the hash of the token each joined with; their link is made as it's handed over */
    private readonly ready = new Map<string, string>();
    private readonly enrolling = new Set<string>();
    /** when each peer's join may be tried again, after Cloud refused it */
    private readonly refused = new Map<string, { hash: string; until: number }>();
    private adopting = false;

    constructor(private readonly opts: CloudPeerLinkerOptions) {}

    /** What this computer tells a peer in a sync. */
    say(peerId: string): PeerCloudTalk {
        const join = this.opts.trustStore.joinRequest();
        if (join) return { join: { ...join, ...this.opts.ownFacts() } };
        const hash = this.ready.get(peerId);
        const link = hash && this.opts.trustStore.handover(peerId, hash);
        return link ? { link } : {};
    }

    /** What a peer told this computer in a sync. */
    hear(peerId: string, talk: PeerCloudTalk, linked: boolean): void {
        if (talk.link) void this.adopt(talk.link);
        if (linked || !talk.join) {
            if (linked) {
                this.ready.delete(peerId);
                this.refused.delete(peerId);
            }
            return;
        }
        if (this.ready.get(peerId) === talk.join.daemonTokenHash) return;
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
        const refused = this.refused.get(peerId);
        if (this.enrolling.has(key) || (refused?.hash === join.daemonTokenHash && refused.until > Date.now())) return;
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
            if (!res.ok) {
                const text = await res.text();
                this.refused.set(peerId, { hash: join.daemonTokenHash, until: Date.now() + RETRY_MS });
                // unlinked by hand: it stays off until the owner signs in again, which is asked again later
                if (res.status === 409 && (JSON.parse(text) as { error?: string }).error === "computer_unlinked") return;
                throw new Error(`Cloud answered ${res.status}: ${text.slice(0, 300)}`);
            }
            // unlinked or linked again meanwhile (the token stays the same, even on another account): the next sync asks again
            const now = trustStore.getLink();
            if (now?.linkedAt !== link.linkedAt || now.accountId !== link.accountId || now.cloudOrigin !== link.cloudOrigin) return;
            this.ready.set(peerId, join.daemonTokenHash);
            this.refused.delete(peerId);
            this.opts.onReady(peerId);
        } catch (err) {
            // quiet: a background link with no one to tell; it's tried again later, and the account shows the computer as not linked
            this.refused.set(peerId, { hash: join.daemonTokenHash, until: Date.now() + RETRY_MS });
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
