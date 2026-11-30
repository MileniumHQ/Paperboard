// The computers this one is paired with, both ways: each holds the other's
// certificate, and a token the other issued. Kept in local/peers.json, with
// the goodbyes still to be said: a removed computer loses its access here at
// once, and is asked to forget this one whenever it can be reached, for a week.
import { EventEmitter } from "events";
import * as path from "path";
import * as crypto from "crypto";
import type { PeerIntroduction, PeerRecord } from "@mileniumhq/paperapi/protocol";
import { readStateFileSync, unrefTimer, writeJsonAtomicSync } from "../core/storage";
import { ErrorCode } from "../core/protocol";
import { getNetworkIp } from "../core/util";
import { logger } from "../core/logger";
import { certFingerprint } from "../security/pinnedTls";
import type { AuthorizedToken, PaperCraneAuth } from "../security/auth";
import { isLoopbackHost } from "../system/discovery";
import { computerHostname, mdnsHostName } from "../server/hostname";
import { Refusal } from "../rpc/errors";
import { askPeer, PeerRefusal, type PeerEndpoint } from "./askPeer";
import type { NetworkPort } from "./networkPort";
import { errorMessage } from "@mileniumhq/paperapi/errors";

/** a peer, and the token it lets itself in with here */
interface StoredPeer extends PeerRecord {
    issued: string;
}

interface Goodbye extends PeerEndpoint {
    /** when asking stops */
    until: number;
}

const GOODBYE_FOR_MS = 7 * 24 * 60 * 60_000;
const GOODBYE_EVERY_MS = 60_000;
const OVER_MAX = 200;
const CODE_FOR_MS = 10 * 60_000;

export interface PeersOptions {
    /** local/ */
    dir: string;
    auth: PaperCraneAuth;
    network: NetworkPort;
    now?: () => number;
    /** how often a removed computer is looked for (tests shorten it) */
    goodbyeEveryMs?: number;
}

/** Emits "change" when the peers changed. */
export class Peers extends EventEmitter {
    private peers: StoredPeer[];
    private goodbyes: Goodbye[];
    private shown: { code: string; timer: ReturnType<typeof setTimeout> } | null = null;
    private letIn: string | null = null;
    // the certificates of peers that are over, so the app drops exactly those:
    // a list that lost some (a damaged file) never takes pairings with it
    private over: string[];
    private timer: ReturnType<typeof setTimeout> | null = null;
    private saying = false;
    private stopped = false;
    private readonly file: string;
    private readonly now: () => number;

    constructor(private readonly options: PeersOptions) {
        super();
        this.file = path.join(options.dir, "peers.json");
        this.now = options.now ?? Date.now;
        const kept = readStateFileSync<{ peers?: StoredPeer[]; goodbyes?: Goodbye[]; over?: string[] }>(this.file, {}, "peers");
        this.peers = kept.peers ?? [];
        this.goodbyes = kept.goodbyes ?? [];
        this.over = kept.over ?? [];
        options.auth.on("revoked", this.onRevoked);
        options.auth.on("paired", this.onPaired);
        options.auth.on("pairingCancelled", this.codeOver);
    }

    /** the daemon runs: the network port it had opens again, and unsaid goodbyes are said */
    async start(): Promise<void> {
        this.sayGoodbyes();
        if (!this.options.network.isKept()) return;
        if (this.inUse()) await this.options.network.open();
        else await this.options.network.close();
    }

    stop(): void {
        this.stopped = true;
        this.options.auth.off("revoked", this.onRevoked);
        this.options.auth.off("paired", this.onPaired);
        this.options.auth.off("pairingCancelled", this.codeOver);
        if (this.shown) clearTimeout(this.shown.timer);
        this.shown = null;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.options.network.stop();
    }

    /** every peer, and the certificate fingerprints of those that are over */
    list(): { peers: PeerRecord[]; over: string[] } {
        return { peers: this.peers.map(({ issued: _issued, ...peer }) => peer), over: this.over };
    }

    // ── adding one, from here ──

    /** Opens this computer to the network, and says how the other reaches it. Nothing is trusted until keep(). */
    async invite(): Promise<PeerIntroduction> {
        const { port, cert } = await this.options.network.open();
        const address = getNetworkIp();
        return {
            name: computerHostname() || "Paperboard",
            host: mdnsHostName() ?? address,
            address,
            port,
            cert,
            token: "pc_" + crypto.randomBytes(24).toString("hex"),
        };
    }

    /** The other computer took the introduction: both trust each other from here. */
    keep(peer: PeerRecord, issued: string): void {
        this.put({ ...peer, issued });
    }

    /** Pairing stopped: whatever the other computer already let in, it is asked to take back. */
    async abandon(other: PeerEndpoint | undefined): Promise<void> {
        if (other) this.bid(other);
        await this.closeUnused();
    }

    // ── being added, from the other computer ──

    /** Opens this computer to the network and shows a code for another one to enter, for a while. */
    async showCode(): Promise<{ code: string; name: string; address: string; until: number }> {
        const { port } = await this.options.network.open();
        const code = this.options.auth.startPairing();
        const until = this.now() + CODE_FOR_MS;
        if (this.shown) clearTimeout(this.shown.timer);
        const timer = setTimeout(() => this.hideCode(), CODE_FOR_MS);
        unrefTimer(timer);
        this.shown = { code, timer };
        this.letIn = null;
        return { code, name: computerHostname() || "Paperboard", address: `${getNetworkIp()}:${port}`, until };
    }

    /** whether the code still waits, and who entered it when it doesn't */
    codeStatus(): { waiting: boolean; paired: string | null } {
        return { waiting: this.shown !== null, paired: this.letIn };
    }

    hideCode(): void {
        // another code shows by now (papercrane pair): that one isn't this one's to end
        if (this.shown && this.options.auth.getPairingCode() === this.shown.code) this.options.auth.cancelPairing();
        else this.codeOver();
    }

    private readonly onPaired = (entry: AuthorizedToken) => {
        if (this.shown) this.letIn = entry.clientName ?? "a computer";
        this.codeOver();
    };

    // its code was entered, hidden, or ended by wrong guesses: nobody else is waited for
    private readonly codeOver = () => {
        if (!this.shown) return;
        clearTimeout(this.shown.timer);
        this.shown = null;
        this.closeUnused().catch((err) => logger.error("[peers] the network port did not close:", err));
    };

    /** A computer that just paired here says how to reach it back; issued is the token it paired for. */
    introduce(from: PeerIntroduction, issued: string, remoteAddress: string): void {
        // where it was seen calling from beats what it says of itself
        const seen = remoteAddress.replace(/^::ffff:/i, "");
        const address = seen && !isLoopbackHost(seen) ? seen : from.address;
        this.put({
            ...from,
            id: `peer-${certFingerprint(from.cert).replace(/[^a-fA-F0-9]/g, "").slice(0, 16).toLowerCase()}`,
            ...(address && address !== from.host ? { address } : { address: undefined }),
            issued,
        });
    }

    /** Whether the computer holding this token answers when called back, or why it doesn't. */
    async callBack(issued: string): Promise<{ reachable: boolean; error?: string }> {
        const peer = this.peers.find((p) => p.issued === issued);
        if (!peer) throw new Refusal("This computer isn't paired both ways", ErrorCode.NOT_FOUND);
        try {
            await askPeer(peer, "auth:verify");
            return { reachable: true };
        } catch (err) {
            return { reachable: false, error: errorMessage(err) };
        }
    }

    /** A peer asked to be forgotten: it already forgot this computer. */
    leave(issued: string): void {
        const peer = this.peers.find((p) => p.issued === issued);
        if (peer) this.drop(peer);
    }

    // ── removing one, from here ──

    /** Removed at once, whatever the other computer says; it hears of it when it can. */
    async forget(computer: PeerEndpoint): Promise<void> {
        const fingerprint = certFingerprint(computer.cert);
        const peer = this.peers.find((p) => certFingerprint(p.cert) === fingerprint);
        if (peer) {
            this.drop(peer);
            this.options.auth.revokeToken(peer.issued);
        }
        this.bid(computer);
        await this.closeUnused();
    }

    /** A peer answers somewhere new. */
    moved(cert: string, where: { host: string; address?: string; port: number }): void {
        const fingerprint = certFingerprint(cert);
        const peer = this.peers.find((p) => certFingerprint(p.cert) === fingerprint);
        if (!peer) return;
        this.save(this.peers.map((p) => (p === peer ? { ...p, host: where.host, address: where.address, port: where.port } : p)), this.goodbyes);
    }

    // a token was revoked here (the terminal screen, say): its computer is told too
    private readonly onRevoked = (entry: AuthorizedToken) => {
        const peer = this.peers.find((p) => p.issued === entry.token);
        if (peer) {
            this.drop(peer);
            this.bid(peer);
        }
        if (!entry.panelId) {
            this.closeUnused().catch((err) => logger.error("[peers] the network port did not close:", err));
        }
    };

    // the last computer is gone: this one listens to itself again
    private async closeUnused(): Promise<void> {
        if (!this.inUse()) await this.options.network.close();
    }

    private inUse(): boolean {
        return this.shown !== null || this.peers.length > 0 || this.options.auth.hasPairedClients();
    }

    private put(peer: StoredPeer): void {
        const fingerprint = certFingerprint(peer.cert);
        const own = this.options.network.current();
        if (own && certFingerprint(own.cert) === fingerprint) throw new Refusal("A computer can't be paired with itself");
        const before = this.peers.find((p) => certFingerprint(p.cert) === fingerprint);
        const next = [...this.peers.filter((p) => p !== before), before ? { ...peer, id: before.id } : peer];
        if (!this.options.auth.matchToken(peer.issued)) this.options.auth.grant(peer.issued, peer.name);
        try {
            this.save(next, this.goodbyes, this.over.filter((print) => print !== fingerprint));
        } catch (err) {
            this.options.auth.revokeToken(peer.issued);
            throw err;
        }
        // paired again: what it was let in with before is over
        if (before && before.issued !== peer.issued) this.options.auth.revokeToken(before.issued);
        this.emit("change");
    }

    private drop(peer: StoredPeer): void {
        this.save(this.peers.filter((p) => p !== peer), this.goodbyes, [...this.over, certFingerprint(peer.cert)].slice(-OVER_MAX));
        this.emit("change");
    }

    private bid({ host, address, port, cert, token }: PeerEndpoint): void {
        this.save(this.peers, [...this.goodbyes, { host, address, port, cert, token, until: this.now() + GOODBYE_FOR_MS }]);
        this.sayGoodbyes();
    }

    private save(peers: StoredPeer[], goodbyes: Goodbye[], over = this.over): void {
        writeJsonAtomicSync(this.file, { peers, goodbyes, over }, { mode: 0o600 });
        this.over = over;
        this.peers = peers;
        this.goodbyes = goodbyes;
    }

    private sayGoodbyes(): void {
        if (this.saying || this.stopped || this.goodbyes.length === 0) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.saying = true;
        const asked = this.goodbyes;
        void Promise.all(asked.map((goodbye) => this.say(goodbye))).then((said) => {
            this.saying = false;
            if (this.stopped) return;
            const over = new Set(asked.filter((goodbye, i) => said[i] || goodbye.until <= this.now()));
            if (over.size) {
                try { this.save(this.peers, this.goodbyes.filter((goodbye) => !over.has(goodbye))); }
                catch (err) { logger.warn("[peers] a said goodbye wasn't saved, so it is said again:", err); }
            }
            if (this.goodbyes.some((goodbye) => !asked.includes(goodbye))) return this.sayGoodbyes();
            if (this.goodbyes.length === 0) return;
            this.timer = setTimeout(() => this.sayGoodbyes(), this.options.goodbyeEveryMs ?? GOODBYE_EVERY_MS);
            unrefTimer(this.timer);
        });
    }

    private async say(goodbye: Goodbye): Promise<boolean> {
        try {
            await askPeer(goodbye, "auth:revoke-self");
            return true;
        } catch (err) {
            // it doesn't know the token: it forgot this computer already
            if (err instanceof PeerRefusal && err.code === ErrorCode.AUTH_REQUIRED) return true;
            logger.debug(`[peers] ${goodbye.host} hasn't been told it is removed:`, errorMessage(err));
            return false;
        }
    }
}
