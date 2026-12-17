import * as path from "path";
import * as crypto from "crypto";
import { isIP } from "node:net";
import { EventEmitter } from "events";
import { readStateFileSync, writeFileAtomicSync } from "../core/storage";
import { getLocalDir } from "../core/paths";
import { ShownCode } from "./pairingCode";
import { secretsMatch } from "./secretCompare";
import { requirePanelId } from "@mileniumhq/paperapi/panelIdentity";
import { sanitizeId, unrefTimer } from "../core/storage";
import { logger } from "../core/logger";
import { t } from "../lang";

export interface AuthorizedToken {
    token: string;
    clientName?: string;
    pairedAt: string;
    lastSeenAt?: string;
    // panel scope claim: identity is granted at issuance, never parsed from
    // a URL or trusted from a caller parameter. Absent = full-authority
    // master/host token (pre-scoped-token flows).
    panelId?: string;
    // relay-only principal: a panel served FROM this computer id. The
    // credential authenticates a socket that may only open a tunnel to that
    // one computer; every local RPC is refused. Remote-served panel pages get
    // this, never the local panel token for the same id (which would hand a
    // remote computer this machine's process, file and vault reach).
    relayTo?: string;
    // the host token that minted this credential over auth:panel-token. It
    // lives and dies with that host: revoking the host revokes it. Absent =
    // the daemon's own credential for the panel (service spawn), which a
    // host never owns.
    issuedBy?: string;
    // a computer that pairs both ways: Peers grants it for a listed computer
    // and takes it back once that computer is no longer listed
    peer?: true;
    // what a code let in lasts until (ISO): the computer that entered it
    // joins by then, and signs in as the list has it from there. Saved with
    // the token, so a daemon that ends in between doesn't keep it.
    until?: string;
}

/** A pairing half done: the code was answered, and not yet proven. */
export interface PairingProof {
    response: string;
    /** how long the caller waits if the code turns out wrong */
    waitSeconds: number;
    code: string;
    proven: (finish: string) => boolean;
}

/** how long what a code let in lasts, unless it is given back first */
export const CODE_LETS_IN_MS = 10 * 60_000;

const BASE_LOCKOUT_MS = 5_000;
const ESCALATED_LOCKOUT_MS = 30_000;
const LOCKOUT_ESCALATION_THRESHOLD = 3;
// A peer cannot spend the whole session budget, even after waiting out its
// lockouts. The larger global cap still stops distributed guessing.
const MAX_PAIRING_FAILURES_PER_ADDRESS = 10;
export const MAX_PAIRING_FAILURES = 100;

// Transport callers supply the actual peer address, never a message field.
// Native IPv6 shares a /64; mapped IPv4 must retain its IPv4 identity rather
// than putting every IPv4 caller into the same ::ffff:0:0/64 bucket.
function pairingAddressKey(address: string): string {
    const ip = address.split("%", 1)[0];
    if (isIP(ip) === 4) return ip;
    if (isIP(ip) !== 6) return "unknown";
    const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    const [head, tail] = canonical.split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const parts = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
    const words = parts.map((part) => parseInt(part, 16));
    if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
        return `${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`;
    }
    return `${words.slice(0, 4).map((word) => word.toString(16)).join(":")}::/64`;
}

// token vault cap: refusals for NEW pairing only, never automatic eviction
// of already-trusted credentials
const MAX_TOKENS = 200;
const MAX_PANEL_TOKENS = 10_000;

function relayKey(computerId: string, panelId: string): string {
    return `${computerId}\n${panelId}`;
}

function hostMintedKey(issuedBy: string, computerId: string | undefined, panelId: string): string {
    return `${issuedBy}\n${computerId ?? ""}\n${panelId}`;
}

// pairing auth and token store
export class PaperCraneAuth extends EventEmitter {
    private tokensFile: string;
    private pairingCode: string | null = null;
    private pairingActive: boolean = false;
    private shown: { code: string; certificate: string; made: Promise<ShownCode> } | null = null;
    // Only counted guesses create entries. Thus the map has no more
    // than MAX_PAIRING_FAILURES entries before the global cap clears it;
    // never evict a peer and hand it a fresh guessing budget mid-session.
    private pairingAttempts = new Map<string, { failures: number; lockedUntil: number }>();
    private sessionFailures: number = 0;
    private authorizedTokens: Map<string, AuthorizedToken> = new Map();
    // per-token lookup index keyed by the token's SHA-256 digest. Lookup
    // is O(1) without leaking per-token timing (the digest of the PRESENTED
    // token is the only per-request work); the compare itself stays
    // constant-time (one secretsMatch against the found entry). Rebuilt
    // whenever the vault mutates; teardown = map replaced, no timers.
    private tokenIndex: Map<string, AuthorizedToken> = new Map();
    private panelTokenIndex = new Map<string, AuthorizedToken>();
    private relayTokenIndex = new Map<string, AuthorizedToken>();
    // host-minted credentials, one per (host, computer, panel)
    private hostMintedIndex = new Map<string, AuthorizedToken>();
    public noAuth: boolean = false;

    // injectable clock for testable lockouts
    private now: () => number;

    // what a code let in, taken back at its `until`
    private ending = new Map<string, ReturnType<typeof setTimeout>>();

    private tokensDirty = false;
    private lastSeenFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly lastSeenFlushMs = 60_000;

    constructor(noAuth = false, dataDir?: string, now?: () => number) {
        super();
        this.noAuth = noAuth;
        this.tokensFile = path.join(dataDir || getLocalDir(), "authorized_tokens.json");

        this.now = now || (() => Date.now());
        this.loadTokens();
    }

    private tokenHash(token: string): string {
        // sha256 of the raw token bytes; the digest exists only in memory
        // beside the tokens themselves (same trust domain)
        return crypto.createHash("sha256").update(token, "utf8").digest("hex");
    }

    private rebuildIndex(): void {
        const index = new Map<string, AuthorizedToken>();
        for (const entry of this.authorizedTokens.values()) {
            index.set(this.tokenHash(entry.token), entry);
        }
        this.tokenIndex = index;
        const entries = [...this.authorizedTokens.values()];
        this.panelTokenIndex = new Map(
            entries.filter((entry) => entry.panelId && !entry.relayTo && !entry.issuedBy).map((entry) => [entry.panelId!, entry]),
        );
        this.relayTokenIndex = new Map(
            entries.filter((entry) => entry.panelId && entry.relayTo && !entry.issuedBy).map((entry) => [relayKey(entry.relayTo!, entry.panelId!), entry]),
        );
        this.hostMintedIndex = new Map(
            entries.filter((entry) => entry.panelId && entry.issuedBy).map((entry) => [hostMintedKey(entry.issuedBy!, entry.relayTo, entry.panelId!), entry]),
        );
    }

    // identity index lookup: hash the presented token, one Map probe, then
    // exactly ONE constant-time secretsMatch against the found entry, so the
    // per-request work does not scale with vault size
    public matchToken(token?: unknown): AuthorizedToken | null {
        const entry = this.findToken(token);
        return entry && !this.isHeld(entry) ? entry : null;
    }

    // another computer's token, or one it was given for a panel, while this daemon starts
    private isHeld(entry: AuthorizedToken): boolean {
        if (!this.peersHeld) return false;
        const issuer = entry.issuedBy === undefined ? entry : this.authorizedTokens.get(entry.issuedBy);
        return issuer?.peer === true;
    }

    private findToken(token?: unknown): AuthorizedToken | null {
        if (typeof token !== "string" || !token) return null;
        const entry = this.tokenIndex.get(this.tokenHash(token));
        if (entry && !this.isOver(entry) && secretsMatch(entry.token, token)) {
            return entry;
        }
        return null;
    }

    // Another computer's token, and those it was given, let nothing in while this daemon starts: it
    // first hears from the others whether one was removed while it was off.
    private peersHeld: { over: Promise<void>; release: () => void } | null = null;

    public holdPeers(): void {
        if (this.peersHeld) return;
        const { promise: over, resolve: release } = Promise.withResolvers<void>();
        this.peersHeld = { over, release };
    }

    public releasePeers(): void {
        this.peersHeld?.release();
        this.peersHeld = null;
    }

    /** resolves once the other computers' tokens let them in again (at once when they aren't held) */
    public async peersLetIn(): Promise<void> {
        await this.peersHeld?.over;
    }

    /** a computer's token (or one it was given) that would let it in once this daemon has heard from the others */
    public isHeldPeer(token?: unknown): boolean {
        const entry = this.findToken(token);
        return entry !== null && this.isHeld(entry);
    }

    /** waits, when this token is held, until it's let in or taken back */
    public async peerLetIn(token?: unknown): Promise<void> {
        if (this.isHeldPeer(token)) await this.peersHeld!.over;
    }

    /** whether this exact token was let in, held or not */
    public hasToken(token: string): boolean {
        return this.authorizedTokens.has(token);
    }

    private isOver(entry: AuthorizedToken): boolean {
        return entry.until !== undefined && !(Date.parse(entry.until) > this.now());
    }

    // random 6-digit code via crypto
    private generatePairingCode(): string {
        return crypto.randomInt(100000, 1000000).toString();
    }

    // registers a known token programmatically for the local host.
    // panelId grants a scope claim at issuance: the vault and per-panel
    // resources derive the caller's panel from this claim, not from a
    // caller-supplied parameter.
    public injectToken(token: string, clientName = "local", panelId?: string): void {
        if (this.authorizedTokens.has(token)) return;
        if (panelId) requirePanelId(panelId);
        // Host tokens represent the current daemon session, not another
        // paired device on every restart. Old host sessions are revoked.
        if (!panelId && clientName === "host") {
            for (const entry of [...this.authorizedTokens.values()]) {
                if (!entry.panelId && entry.clientName === "host") this.revokeToken(entry.token);
            }
        }
        const entry: AuthorizedToken = {
            token,
            clientName,
            pairedAt: new Date().toISOString(),
            lastSeenAt: new Date().toISOString(),
            ...(panelId ? { panelId } : {}),
        };
        this.authorizedTokens.set(token, entry);
        this.saveTokens();
    }

    // mints (or reuses) the panel-scoped token for one panel id. Without
    // issuedBy this is the daemon's own credential: one live token per panel
    // id, bounded by the panel count, never by the pairing budget, so a
    // thousand panels cannot evict user pairings. With issuedBy (the host
    // token asking over auth:panel-token) the credential is that host's own
    // and is revoked with it; two hosts never share one.
    public issuePanelToken(panelId: string, issuedBy?: string): string {
        requirePanelId(panelId);
        return this.mint("pcp_", panelId, undefined, issuedBy);
    }

    // mints (or reuses) the relay-only credential for a panel served from
    // another computer. Bounded like panel tokens: one per (computer, panel),
    // or per (host, computer, panel) when a host asks.
    public issueRelayToken(panelId: string, computerId: string, issuedBy?: string): string {
        requirePanelId(panelId);
        const computer = sanitizeId(computerId);
        if (!computer || computer === "local") throw new Error(`Invalid relay computer id: ${JSON.stringify(computerId)}`);
        return this.mint("pcr_", panelId, computer, issuedBy);
    }

    private mint(prefix: "pcp_" | "pcr_", panelId: string, relayTo: string | undefined, issuedBy: string | undefined): string {
        let index: Map<string, AuthorizedToken>;
        let key: string;
        if (issuedBy) {
            if (!this.authorizedTokens.has(issuedBy)) throw new Error("Issuing host is not authorized");
            index = this.hostMintedIndex;
            key = hostMintedKey(issuedBy, relayTo, panelId);
        } else if (relayTo) {
            index = this.relayTokenIndex;
            key = relayKey(relayTo, panelId);
        } else {
            index = this.panelTokenIndex;
            key = panelId;
        }
        const existing = index.get(key);
        if (existing) return existing.token;
        if (index.size >= MAX_PANEL_TOKENS) throw new Error(relayTo ? "Relay credential store is full" : "Panel credential store is full");
        const token = prefix + crypto.randomBytes(24).toString("hex");
        const entry: AuthorizedToken = {
            token,
            clientName: relayTo ? `panel-relay:${relayTo}:${panelId}` : `panel-service:${panelId}`,
            pairedAt: new Date().toISOString(),
            lastSeenAt: new Date().toISOString(),
            panelId,
            ...(relayTo ? { relayTo } : {}),
            ...(issuedBy ? { issuedBy } : {}),
        };
        this.authorizedTokens.set(token, entry);
        this.saveTokens();
        return token;
    }

    /** a computer that lets itself in with a token made for it (pairing both ways) */
    public grant(token: string, clientName: string): void {
        if (this.pairedClients().length >= MAX_TOKENS) throw new Error(t("pairing.vaultFull", { max: MAX_TOKENS }));
        const at = new Date().toISOString();
        this.authorizedTokens.set(token, { token, clientName, pairedAt: at, lastSeenAt: at, peer: true });
        this.saveTokens();
    }

    /** the tokens grant() let in */
    public peerGrants(): string[] {
        return [...this.authorizedTokens.values()].filter((entry) => entry.peer).map((entry) => entry.token);
    }

    private pairedClients(): AuthorizedToken[] {
        return [...this.authorizedTokens.values()].filter((entry) => !entry.panelId && entry.clientName !== "host");
    }

    /** some computer is let in here */
    public hasPairedClients(): boolean {
        return this.pairedClients().length > 0;
    }

    public startPairing(): string {
        this.pairingCode = this.generatePairingCode();
        this.pairingActive = true;
        this.resetPairingAttempts();
        this.emit("pairingStarted", this.pairingCode);
        return this.pairingCode;
    }

    public cancelPairing(reason: "cancelled" | "too-many-failures" = "cancelled"): void {
        this.pairingActive = false;
        this.pairingCode = null;
        this.resetPairingAttempts();
        this.emit("pairingCancelled", reason);
    }

    public isPairingActive(): boolean {
        return this.pairingActive;
    }

    public getPairingCode(): string | null {
        return this.pairingCode;
    }

    public getAuthorizedClients(): AuthorizedToken[] {
        return Array.from(this.authorizedTokens.values());
    }

    private loadTokens() {
        // a corrupt store is quarantined, never read as "no paired devices"
        // and overwritten by the next host-token save
        const list = readStateFileSync<AuthorizedToken[]>(this.tokensFile, [], "paired token store");
        if (Array.isArray(list)) {
            // what a code let in is over by now: left out with what it
            // minted, and the next save drops them
            const kept = list.filter((item) => item?.token && !this.isOver(item));
            const tokens = new Set(kept.map((item) => item.token));
            for (const item of kept) {
                if (item.issuedBy === undefined || tokens.has(item.issuedBy)) this.authorizedTokens.set(item.token, item);
            }
        }
        this.rebuildIndex();
        for (const entry of this.authorizedTokens.values()) this.endAtUntil(entry);
    }

    // a token with an end is taken back then, with what it minted, and its sockets close
    private endAtUntil(entry: AuthorizedToken): void {
        if (entry.until === undefined) return;
        const timer = setTimeout(() => {
            this.ending.delete(entry.token);
            try { this.revokeToken(entry.token); }
            catch (err) { logger.error("[auth] what a pairing code let in wasn't taken back:", err); }
        }, Math.max(0, Date.parse(entry.until) - this.now()));
        unrefTimer(timer);
        this.ending.set(entry.token, timer);
    }

    private saveTokens() {
        this.tokensDirty = false;
        if (this.lastSeenFlushTimer) {
            clearTimeout(this.lastSeenFlushTimer);
            this.lastSeenFlushTimer = null;
        }
        try {
            // no eviction: every stored token is live user trust. Bounded:
            // pair refuses past MAX_TOKENS, mint reuses one panel or relay
            // token per claim, and a host session replaces the last (injectToken)
            const list = Array.from(this.authorizedTokens.values());
            writeFileAtomicSync(this.tokensFile, JSON.stringify(list, null, 2), {
                mode: 0o600,
            });
        } catch (err) {
            logger.error("[auth] token store write failed:", err);
            this.authorizedTokens = new Map([...this.tokenIndex.values()].map((entry) => [entry.token, entry]));
            this.tokensDirty = true;
            throw err;
        }
        // keep the hash index in lockstep with the vault
        this.rebuildIndex();
    }

    // lastSeenAt is commit-marked, not write-through: verifying a token in
    // memory sets the dirty flag and schedules one throttled flush, so a hot
    // verify loop never hammers the vault file
    private markTokensDirty(): void {
        this.tokensDirty = true;
        if (this.lastSeenFlushTimer) return;
        this.lastSeenFlushTimer = setTimeout(() => {
            this.lastSeenFlushTimer = null;
            try { this.flushTokenStore(); }
            catch (err) { logger.error("[auth] deferred token metadata save failed:", err); }
        }, this.lastSeenFlushMs);
        unrefTimer(this.lastSeenFlushTimer);
    }

    public get isTokensDirty(): boolean {
        return this.tokensDirty;
    }

    // flush now instead of waiting on the throttled timer (also cancels it)
    public flushTokenStore(): void {
        if (this.lastSeenFlushTimer) {
            clearTimeout(this.lastSeenFlushTimer);
            this.lastSeenFlushTimer = null;
        }
        if (this.tokensDirty) {
            this.tokensDirty = false;
            this.saveTokens();
        }
    }

    public dispose(): void {
        this.resetPairingAttempts();
        for (const timer of this.ending.values()) clearTimeout(timer);
        this.ending.clear();
        if (this.lastSeenFlushTimer) {
            clearTimeout(this.lastSeenFlushTimer);
            this.lastSeenFlushTimer = null;
        }
        if (this.tokensDirty) this.saveTokens();
    }

    private resetPairingAttempts(): void {
        this.pairingAttempts.clear();
        this.sessionFailures = 0;
        this.shown = null;
    }

    public isLocked(peerAddress = "unknown"): { locked: boolean; remainingSeconds: number } {
        const now = this.now();
        const lockedUntil = this.pairingAttempts.get(pairingAddressKey(peerAddress))?.lockedUntil ?? 0;
        if (now < lockedUntil) {
            const remainingSeconds = Math.ceil((lockedUntil - now) / 1000);
            return { locked: true, remainingSeconds };
        }
        return { locked: false, remainingSeconds: 0 };
    }

    /**
     * The first half of pairing: answers a computer's proof that it knows the
     * code. It counts as a wrong guess until the second half (pair) proves it
     * right, because the other side already knows from the answer whether its
     * guess was.
     */
    public async beginPairing(request: unknown, certificate: string, peerAddress = "unknown"): Promise<PairingProof | { error: string }> {
        if (!this.pairingActive || !this.pairingCode) return { error: t("pairing.notPairing") };
        const addressKey = pairingAddressKey(peerAddress);
        const attempt = this.pairingAttempts.get(addressKey) ?? { failures: 0, lockedUntil: 0 };
        if (attempt.failures >= MAX_PAIRING_FAILURES_PER_ADDRESS) {
            return { error: t("pairing.tooManyFromAddress") };
        }
        const { locked, remainingSeconds } = this.isLocked(peerAddress);
        if (locked) return { error: t("pairing.locked", { seconds: remainingSeconds }) };
        if (this.sessionFailures >= MAX_PAIRING_FAILURES) {
            this.cancelPairing("too-many-failures");
            return { error: t("pairing.tooMany") };
        }
        attempt.failures++;
        this.sessionFailures++;
        // short penalty first, long on clear brute-forcing
        const lockoutMs = attempt.failures >= LOCKOUT_ESCALATION_THRESHOLD ? ESCALATED_LOCKOUT_MS : BASE_LOCKOUT_MS;
        attempt.lockedUntil = this.now() + lockoutMs;
        this.pairingAttempts.set(addressKey, attempt);

        const code = this.pairingCode;
        const shown = await this.shownCode(code, certificate);
        try {
            const { response, proven } = shown.answer(String(request));
            return { response, waitSeconds: Math.round(lockoutMs / 1000), code, proven };
        } catch (err) {
            logger.debug("[auth] a pairing request was no proof:", err);
            return { error: t("pairing.unreadable") };
        }
    }

    // one record per code and certificate, made on the first attempt
    private shownCode(code: string, certificate: string): Promise<ShownCode> {
        if (this.shown?.code !== code || this.shown.certificate !== certificate) {
            this.shown = { code, certificate, made: ShownCode.create(code, certificate) };
        }
        return this.shown.made;
    }

    /** The second half: the proof holds, and the computer is let in. */
    public pair(proof: PairingProof, finish: unknown, clientName?: string): { token: string } | { error: string } {
        // another code, or none, shows by now
        if (!this.pairingActive || this.pairingCode !== proof.code) return { error: t("pairing.notPairing") };
        if (!proof.proven(String(finish))) return { error: t("pairing.wrongCode") };
        if (this.pairedClients().length >= MAX_TOKENS) {
            return { error: t("pairing.vaultFull", { max: MAX_TOKENS }) };
        }

        const token = "pc_" + crypto.randomBytes(24).toString("hex");
        const entry: AuthorizedToken = {
            token,
            clientName: clientName || "Paperboard Client",
            pairedAt: new Date().toISOString(),
            lastSeenAt: new Date().toISOString(),
            until: new Date(this.now() + CODE_LETS_IN_MS).toISOString(),
        };

        this.authorizedTokens.set(token, entry);
        this.saveTokens();
        this.endAtUntil(entry);

        this.pairingActive = false;
        this.pairingCode = null;
        this.resetPairingAttempts();
        this.emit("paired", entry);

        return { token };
    }

    public verifyToken(token?: string): boolean {
        if (this.noAuth) return true;
        return this.resolveToken(token) !== null;
    }

    /** HTTP host surfaces must not mistake a valid panel token for a host. */
    public verifyHostToken(token?: string): boolean {
        if (this.noAuth) return Boolean(token);
        const entry = this.matchToken(token);
        return entry !== null && entry.panelId === undefined;
    }

    // identity lookup: returns the stored entry (claims included) instead
    // of a bare boolean, so RPC handlers derive the caller's panel from
    // the credential instead of trusting a parameter. noAuth mode returns
    // null = unconstrained caller (local dev only, never panel equipment).
    public resolveToken(token?: string): AuthorizedToken | null {
        if (this.noAuth) return null;
        const entry = this.matchToken(token);
        if (entry) {
            entry.lastSeenAt = new Date().toISOString();
            this.markTokensDirty();
            return entry;
        }
        return null;
    }

    public revokeToken(token: string): boolean {
        const entry = this.authorizedTokens.get(token);
        const deleted = this.authorizedTokens.delete(token);
        if (!deleted) return false;
        // credentials this token minted go with it, in the same write
        const derived = [...this.authorizedTokens.values()].filter((candidate) => candidate.issuedBy === token);
        for (const candidate of derived) this.authorizedTokens.delete(candidate.token);
        clearTimeout(this.ending.get(token));
        this.ending.delete(token);
        this.saveTokens();
        if (entry) this.emit("revoked", entry);
        for (const candidate of derived) this.emit("revoked", candidate);
        return true;
    }

    // revokes every token carrying the panel's scope claim. Called on panel
    // uninstall: a removed panel's credential must stop authenticating the
    // moment the panel is gone, not linger in the vault.
    public revokePanelTokens(panelId: string): number {
        let revoked = 0;
        for (const [token, entry] of this.authorizedTokens.entries()) {
            if (entry.panelId === panelId) {
                this.authorizedTokens.delete(token);
                revoked++;
            }
        }
        if (revoked > 0) {
            this.saveTokens();
        }
        // Scoped relay sockets have a host issuer, not a stored panel token.
        this.emit("panel-revoked", panelId, revoked);
        return revoked;
    }
}
