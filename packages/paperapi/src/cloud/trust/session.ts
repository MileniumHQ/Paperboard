// A remote session, end to end: the handshake messages Cloud relays, the
// hybrid ML-KEM-768 + X25519 exchange with fresh keys on both sides, and the
// one `Session` object that carries messages. Keys exist only inside a
// session, and only after the door has verified its digest; a session hands
// nothing to its `dispatch` before the peer's encrypted ready, and the first
// bad frame closes it for good.
import { base64UrlDecode, base64UrlEncode, concatBytes } from "../webauthn";
import { b64, b64_32, CloudContractError, type Codec, decode, int, list, object, oneOf, optional, parseJson, text, type Untrusted, untrusted } from "./codec";
import { type BrowserPass, browserKey, browserPass, browserSignature, credentialId, ed25519Signature, id, type ListedComputer, type Member, members, type UnlockRecord, webAuthnAssertion } from "./contract";
import {
    createBrowserKey,
    issueBrowserPass,
    type LinkTrust,
    recordUnlock,
    membersDigest,
    type RelyingParty,
    sessionDigest,
    type SessionTranscript,
    sessionTouch,
    signSessionHello,
    signSessionWithBrowserKey,
    Verified,
    type VerifiedComputer,
    type VerifiedSession,
    verifyComputer,
    verifyPassComputer,
    verifySessionPass,
    verifySessionTouch,
} from "./door";
import { ml_kem768, x25519Pair, x25519Shared } from "./hybrid";

/** the largest encrypted frame either side accepts, before base64url */
export const SESSION_MAX_FRAME_BYTES = 1024 * 1024;
/** a frame that starts with this holds bytes, which a computer from v0.6 talks in; any other holds JSON */
const BYTES = 0;
/** how long a session may go without an authenticated heartbeat */
export const SESSION_IDLE_MS = 45_000;

const x25519 = b64_32;
const mlKemPublicKey = b64(1184);
const mlKemCiphertext = b64(1088);

/** client → daemon: opens a session */
export const sessionHello = object({ type: oneOf("session:hello"), computerId: id, x25519, mlKem: mlKemPublicKey });

/**
 * daemon → client: its half and its paired list, signed by its identity key;
 * `controllerIds` is only a hint for the passkey prompt
 */
export const sessionDaemonHello = object({
    type: oneOf("session:daemon_hello"),
    daemonNonce: b64_32,
    x25519,
    mlKemCiphertext,
    members,
    signature: ed25519Signature,
    controllerIds: list(credentialId, 32),
});

/** client → daemon: the passkey touch over the session, with the browser key it asks a pass for; or a pass, and its browser key's signature */
const touchAuth = object({ type: oneOf("session:auth"), assertion: webAuthnAssertion, browserKey });
const passAuth = object({ type: oneOf("session:auth"), pass: browserPass, signature: browserSignature });
export const sessionAuth: Codec<ReturnType<typeof touchAuth> | ReturnType<typeof passAuth>> = (value, path) =>
    value !== null && typeof value === "object" && "pass" in value ? passAuth(value, path) : touchAuth(value, path);

/** either way, in the clear: a hint only, never a reason to change anything */
export const sessionRefused = object({ type: oneOf("session:refused"), code: text(64) });

/** either way once keyed: one encrypted message, numbered per direction from 0 */
export const sessionFrame = object({
    type: oneOf("session:frame"),
    seq: int(0),
    ciphertext: b64([17, SESSION_MAX_FRAME_BYTES + 16]),
});

/** inside the first frame each way: nothing is dispatched before both have one; a daemon's carries the pass a touch got */
const sessionReady = object({ kind: oneOf("ready"), pass: optional(browserPass) });
/** what a frame holds after the ready: a heartbeat (at least every SESSION_IDLE_MS / 3) or a message */
type SessionInner = { kind: "heartbeat"; at: number } | { kind: "message"; body: unknown };
const sessionInner: Codec<SessionInner> = (value, path) => {
    const kind = value !== null && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;
    if (kind === "heartbeat") return object({ kind: oneOf("heartbeat"), at: int(0) })(value, path);
    if (kind === "message") return object({ kind: oneOf("message"), body: (body: unknown) => body })(value, path);
    throw new CloudContractError("malformed", `${path}.kind`, "not a heartbeat or a message");
};

export type SessionHello = ReturnType<typeof sessionHello>;
export type SessionDaemonHello = ReturnType<typeof sessionDaemonHello>;
export type SessionAuth = ReturnType<typeof sessionAuth>;
export type SessionFrame = ReturnType<typeof sessionFrame>;
/** what a session hands its relay, in order: the client's auth, then frames */
export type SessionWire = SessionAuth | SessionFrame;

async function transcriptOf(hello: SessionHello, daemonHello: Pick<SessionDaemonHello, "daemonNonce" | "x25519" | "mlKemCiphertext" | "members">, daemonKey: string): Promise<SessionTranscript> {
    return {
        computerId: hello.computerId,
        daemonKey,
        daemonNonce: daemonHello.daemonNonce,
        clientX25519: hello.x25519,
        clientMlKem: hello.mlKem,
        daemonX25519: daemonHello.x25519,
        mlKemCiphertext: daemonHello.mlKemCiphertext,
        membersDigest: await membersDigest(daemonHello.members),
    };
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

interface SessionKeys {
    send: CryptoKey;
    receive: CryptoKey;
}

const C2D = 1;
const D2C = 2;

/** the two directions' AES-256-GCM keys, salted with the session digest the door verified */
async function sessionKeys(sharedSecret: Uint8Array, transcript: SessionTranscript, proof: { session: VerifiedSession } | { computer: VerifiedComputer }): Promise<SessionKeys> {
    const verified = "session" in proof ? Verified.expect(proof.session, "session") : Verified.expect(proof.computer, "computer");
    const role = "session" in proof ? "daemon" : "client";
    const salt = await sessionDigest(transcript);
    if (verified.sessionDigest !== base64UrlEncode(salt)) throw new CloudContractError("wrong_target", "session", "a proof for another session");
    const ikm = await crypto.subtle.importKey("raw", Uint8Array.from(sharedSecret), "HKDF", false, ["deriveKey"]);
    const derive = (info: string) =>
        crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(info) }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const c2d = await derive("pb-session-c2d-v1");
    const d2c = await derive("pb-session-d2c-v1");
    return role === "client" ? { send: c2d, receive: d2c } : { send: d2c, receive: c2d };
}

function counterIv(direction: number, seq: number): Uint8Array<ArrayBuffer> {
    const iv = new Uint8Array(12);
    iv[0] = direction;
    const view = new DataView(iv.buffer);
    view.setUint32(4, Math.floor(seq / 0x100000000));
    view.setUint32(8, seq >>> 0);
    return iv;
}

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

let openSession: (keys: SessionKeys, role: "client" | "daemon", opts: SessionOptions, pass?: BrowserPass | null) => Promise<Session>;

interface SessionOptions {
    /** each message the peer sends, in order, once its ready has come: bytes come as a Uint8Array */
    dispatch: (body: unknown) => void;
    /** hands a wire message to the relay; called in order */
    transmit: (message: SessionWire) => void;
    now: number;
}

/**
 * One end of a keyed session. Frames are handled one at a time in the order
 * `receive` was called, so a frame can't be skipped while another decrypts;
 * the first frame must be the peer's ready, and any failure (a bad, replayed
 * or reordered frame, a dispatch that throws) closes the session for good.
 */
export class Session {
    readonly #keys: SessionKeys;
    readonly #sendDir: number;
    readonly #receiveDir: number;
    readonly #dispatch: (body: unknown) => void;
    readonly #transmit: (message: SessionWire) => void;
    #sendSeq = 0;
    #receiveSeq = 0;
    #peerReady = false;
    #peerPass: BrowserPass | null = null;
    #lastHeard: number;
    #failure: unknown = null;
    #receiving: Promise<void> = Promise.resolve();
    #sending: Promise<void> = Promise.resolve();

    private constructor(keys: SessionKeys, role: "client" | "daemon", opts: SessionOptions) {
        this.#keys = keys;
        this.#sendDir = role === "client" ? C2D : D2C;
        this.#receiveDir = role === "client" ? D2C : C2D;
        this.#dispatch = opts.dispatch;
        this.#transmit = opts.transmit;
        this.#lastHeard = opts.now;
    }

    static {
        openSession = async (keys, role, opts, pass) => {
            const session = new Session(keys, role, opts);
            await session.#enqueueSend(pass ? { kind: "ready", pass } : { kind: "ready" });
            return session;
        };
    }

    /** true once the peer's ready came: `send` works from then on */
    get ready(): boolean {
        return this.#peerReady && this.#failure === null;
    }

    /** the pass the daemon's ready carried, once it came: a client's touch gets one */
    get pass(): BrowserPass | null {
        return this.#peerPass;
    }

    get closed(): boolean {
        return this.#failure !== null;
    }

    #fail(err: unknown): never {
        if (this.#failure === null) this.#failure = err;
        throw err;
    }

    #check(): void {
        if (this.#failure !== null) throw new CloudContractError("bad_proof", "session", "this session was closed");
    }

    /** one relayed frame from the peer; the daemon keeps frames that come before its session opens */
    receive(frame: Untrusted, now: number): Promise<void> {
        const next = this.#receiving.then(() => this.#receiveOne(frame, now));
        // quiet: the caller gets this rejection from `next`; the chain only keeps order, and the failure closed the session
        this.#receiving = next.catch(() => undefined);
        return next;
    }

    async #receiveOne(raw: Untrusted, now: number): Promise<void> {
        this.#check();
        try {
            const frame = decode(sessionFrame, raw, "frame");
            if (frame.seq !== this.#receiveSeq) throw new CloudContractError("bad_proof", "frame.seq", "a frame out of order");
            this.#receiveSeq++;
            const iv = counterIv(this.#receiveDir, frame.seq);
            let plain: Uint8Array;
            try {
                plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: iv }, this.#keys.receive, base64UrlDecode(frame.ciphertext)));
            } catch {
                throw new CloudContractError("bad_proof", "frame.ciphertext", "a frame that doesn't decrypt");
            }
            if (plain[0] === BYTES && this.#peerReady) {
                this.#dispatch(plain.subarray(1));
                this.#lastHeard = Math.max(this.#lastHeard, now);
                return;
            }
            const inner = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(plain), SESSION_MAX_FRAME_BYTES, "frame");
            if (!this.#peerReady) {
                this.#peerPass = decode(sessionReady, inner, "frame").pass ?? null;
                this.#peerReady = true;
            } else {
                const message = decode(sessionInner, inner, "frame");
                if (message.kind === "message") this.#dispatch(message.body);
            }
            this.#lastHeard = Math.max(this.#lastHeard, now);
        } catch (err) {
            this.#fail(err);
        }
    }

    #enqueueSend(inner: object | Uint8Array): Promise<void> {
        const next = this.#sending.then(async () => {
            this.#check();
            try {
                const seq = this.#sendSeq++;
                const iv = counterIv(this.#sendDir, seq);
                const plain = inner instanceof Uint8Array ? concatBytes(Uint8Array.of(BYTES), inner) : new TextEncoder().encode(JSON.stringify(inner));
                if (plain.length > SESSION_MAX_FRAME_BYTES) throw new CloudContractError("malformed", "message", "too large for one frame");
                const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: iv }, this.#keys.send, plain));
                this.#transmit({ type: "session:frame", seq, ciphertext: base64UrlEncode(ciphertext) });
            } catch (err) {
                this.#fail(err);
            }
        });
        // quiet: the caller gets this rejection from `next`; the chain only keeps order, and the failure closed the session
        this.#sending = next.catch(() => undefined);
        return next;
    }

    /** one message to the peer, bytes as they are and anything else as JSON; refused until the peer's ready came */
    send(body: unknown): Promise<void> {
        if (!this.#peerReady) return Promise.reject(new CloudContractError("bad_proof", "session", "the other end isn't ready"));
        return this.#enqueueSend(body instanceof Uint8Array ? body : { kind: "message", body });
    }

    /** the heartbeat to send at least every SESSION_IDLE_MS / 3 */
    heartbeat(now: number): Promise<void> {
        return this.#enqueueSend({ kind: "heartbeat", at: now });
    }

    /** true when the peer has been silent too long; the caller closes */
    idle(now: number): boolean {
        return now - this.#lastHeard > SESSION_IDLE_MS;
    }

    close(): void {
        if (this.#failure === null) this.#failure = new CloudContractError("bad_proof", "session", "this session was closed");
    }
}

// ---------------------------------------------------------------------------
// The daemon's side
// ---------------------------------------------------------------------------

/**
 * Answers a client's hello for this computer, and only this computer: a fresh
 * X25519 key and an ML-KEM encapsulation, with the paired list (`members`),
 * signed with the identity key. An unlinked computer opens no session.
 */
export async function respondToSession(opts: {
    hello: Untrusted;
    computerId: string;
    identityKey: CryptoKey;
    daemonKey: string;
    members: readonly Member[];
    trust: LinkTrust;
}): Promise<{ daemonHello: SessionDaemonHello; pending: PendingDaemonSession }> {
    if (opts.trust.passkeys.length === 0) throw new CloudContractError("wrong_target", "trust", "this computer isn't linked");
    const hello = decode(sessionHello, opts.hello, "hello");
    if (hello.computerId !== opts.computerId) throw new CloudContractError("wrong_target", "hello.computerId", "a session for another computer");
    const own = await x25519Pair();
    const x25519Bits = await x25519Shared(own.privateKey, hello.x25519);
    const { cipherText, sharedSecret: kemSecret } = ml_kem768.encapsulate(base64UrlDecode(hello.mlKem));
    const half = {
        daemonNonce: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))),
        x25519: own.publicKey,
        mlKemCiphertext: base64UrlEncode(cipherText),
        members: members([...opts.members], "members"),
    };
    const transcript = await transcriptOf(hello, half, opts.daemonKey);
    const daemonHello: SessionDaemonHello = {
        type: "session:daemon_hello",
        ...half,
        signature: await signSessionHello(opts.identityKey, transcript),
        controllerIds: opts.trust.passkeys.map((c) => c.credentialId),
    };
    return { daemonHello, pending: new PendingDaemonSession(transcript, concatBytes(x25519Bits, kemSecret)) };
}

/** a daemon's session between its hello and the client's touch */
export class PendingDaemonSession {
    readonly #transcript: SessionTranscript;
    readonly #sharedSecret: Uint8Array;
    #used = false;
    constructor(transcript: SessionTranscript, sharedSecret: Uint8Array) {
        this.#transcript = transcript;
        this.#sharedSecret = sharedSecret;
    }

    /**
     * Checks the client's touch, or its pass, against the passkeys this
     * computer's link trusts now, then opens the session and sends its
     * ready, with the pass this computer signs for a touch.
     */
    async authenticate(
        opts: {
            auth: Untrusted;
            trust: LinkTrust;
            /** the identity key of a computer this one lists, by id, or null: a pass from it counts */
            issuerKey: (computerId: string) => Promise<string | null>;
            /** a pass issued before this doesn't count (`verifySessionPass`); a touch always does */
            passesNotBefore: number;
            computerId: string;
            identityKey: CryptoKey;
        } & SessionOptions,
    ): Promise<{ session: Session; proof: VerifiedSession }> {
        if (this.#used) throw new CloudContractError("bad_proof", "session", "this handshake was already used");
        this.#used = true;
        const auth = decode(sessionAuth, opts.auth, "auth");
        const transcript = this.#transcript;
        const proof = "pass" in auth
            ? await verifySessionPass({ transcript, pass: untrusted(auth.pass), signature: untrusted(auth.signature), trust: opts.trust, issuerKey: opts.issuerKey, passesNotBefore: opts.passesNotBefore, now: opts.now })
            : await verifySessionTouch({ transcript, assertion: untrusted(auth.assertion), browserKey: untrusted(auth.browserKey), trust: opts.trust });
        const keys = await sessionKeys(this.#sharedSecret, transcript, { session: proof });
        const pass = await issueBrowserPass({ identityKey: opts.identityKey, computerId: opts.computerId, session: proof, now: opts.now });
        return { session: await openSession(keys, "daemon", opts, pass), proof };
    }
}

// ---------------------------------------------------------------------------
// The client's side
// ---------------------------------------------------------------------------

/** opens a session to one computer: fresh X25519 and ML-KEM keys */
export async function startSession(computerId: string): Promise<{ hello: SessionHello; pending: PendingClientSession }> {
    const own = await x25519Pair();
    const kem = ml_kem768.keygen();
    const hello: SessionHello = { type: "session:hello", computerId: id(computerId, "computerId"), x25519: own.publicKey, mlKem: base64UrlEncode(kem.publicKey) };
    return { hello, pending: new PendingClientSession(hello, own.privateKey, kem.secretKey) };
}

/** a client's session between its hello and the daemon's answer */
export class PendingClientSession {
    readonly #hello: SessionHello;
    readonly #x25519: CryptoKey;
    readonly #mlKem: Uint8Array;
    #used = false;
    constructor(hello: SessionHello, x25519: CryptoKey, mlKem: Uint8Array) {
        this.#hello = hello;
        this.#x25519 = x25519;
        this.#mlKem = mlKem;
    }

    /**
     * Opens the session with a passkey touch (`touch`: the account's passkeys,
     * link touches and unlock records as Cloud lists them) or with a pass this browser kept
     * (`pass`), checks the computer the way `verifyComputer` or
     * `verifyPassComputer` does against what this browser knows of the
     * paired computers (`known`), then sends the touch or the pass's
     * signature and its own ready. The computer as the door verified it
     * comes with the session; its `members` is what the browser keeps.
     * Once the daemon's ready came, `remember` gives what a touch got to
     * keep: the pass, with the browser key the touch made for it (null when
     * a pass opened the session). A touch also leaves `record`, for Cloud to
     * keep for the account's other browsers (`recordUnlock`).
     */
    async finish(
        opts: {
            daemonHello: Untrusted;
            /** the computer the person chose, as `readListings` read it */
            listing: ListedComputer;
            known: readonly Member[];
            unlock:
                | { touch: { passkeys: Untrusted | ((credentialId: string) => Promise<Untrusted>); endorsements: Untrusted; unlocks: Untrusted; rp: RelyingParty } }
                | { pass: RememberedPass };
        } & SessionOptions,
    ): Promise<{ session: Session; computer: VerifiedComputer; record: UnlockRecord | null; remember: () => RememberedPass | null }> {
        if (this.#used) throw new CloudContractError("bad_proof", "session", "this handshake was already used");
        this.#used = true;
        const daemonHello = decode(sessionDaemonHello, opts.daemonHello, "daemonHello");
        const transcript = await transcriptOf(this.#hello, daemonHello, opts.listing.identityPublicKey);
        const hello = { transcript, helloSignature: daemonHello.signature, helloMembers: daemonHello.members, listing: opts.listing, known: opts.known, now: opts.now };
        let proof: VerifiedComputer;
        let auth: SessionAuth;
        let browser: { privateKey: CryptoKey; publicKey: string } | null = null;
        let record: UnlockRecord | null = null;
        if ("pass" in opts.unlock) {
            const { pass, privateKey } = opts.unlock.pass;
            proof = await verifyPassComputer({ ...hello, pass });
            auth = { type: "session:auth", pass, signature: await signSessionWithBrowserKey(privateKey, transcript) };
        } else {
            const { passkeys, endorsements, unlocks, rp } = opts.unlock.touch;
            browser = await createBrowserKey();
            const assertion = await sessionTouch(transcript, browser.publicKey, { rpId: rp.rpId, allow: daemonHello.controllerIds });
            proof = await verifyComputer({ ...hello, assertion, browserKey: browser.publicKey, passkeys, endorsements, unlocks, rp });
            auth = { type: "session:auth", assertion, browserKey: browser.publicKey };
            record = await recordUnlock({ computer: proof, assertion, browser });
        }
        const x25519Bits = await x25519Shared(this.#x25519, daemonHello.x25519);
        const kemSecret = ml_kem768.decapsulate(base64UrlDecode(daemonHello.mlKemCiphertext), this.#mlKem);
        const keys = await sessionKeys(concatBytes(x25519Bits, kemSecret), transcript, { computer: proof });
        opts.transmit(auth);
        const session = await openSession(keys, "client", opts);
        return { session, computer: proof, record, remember: () => rememberPass(session, proof, browser) };
    }
}

/** a pass this browser kept, with the key it stands for; the key never leaves the browser */
export interface RememberedPass {
    pass: BrowserPass;
    privateKey: CryptoKey;
}

/** the pass a touched session's daemon gave, checked against the touch: this browser's key, the computer reached, the passkey touched */
function rememberPass(session: Session, computer: VerifiedComputer, browser: { privateKey: CryptoKey; publicKey: string } | null): RememberedPass | null {
    if (!browser) return null;
    if (!session.ready) throw new CloudContractError("bad_proof", "session", "the computer isn't ready");
    const pass = session.pass;
    const { computerId, credentialId } = Verified.expect(computer, "computer");
    if (!pass) throw new CloudContractError("malformed", "ready.pass", "the computer gave no pass for the touch");
    if (pass.browserKey !== browser.publicKey || pass.computerId !== computerId || pass.credentialId !== credentialId) throw new CloudContractError("wrong_target", "ready.pass", "a pass from another computer, or for another browser or passkey");
    return { pass, privateKey: browser.privateKey };
}
