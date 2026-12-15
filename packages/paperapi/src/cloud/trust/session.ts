// A remote session's wire: the handshake messages Cloud relays, their
// codecs, and the keys both ends derive. Hybrid ML-KEM-768 + X25519 with fresh
// keys on both sides; the session digest names everything (./door signs it).
import type { TunnelSessionKeys } from "../e2e";
import { b64, b64_32, int, list, object, oneOf, text } from "./codec";
import { credentialId, ed25519Signature, id, webAuthnAssertion } from "./contract";
import { sessionDigest, type SessionTranscript } from "./door";

/** the largest encrypted frame either side accepts, before base64url */
export const SESSION_MAX_FRAME_BYTES = 1024 * 1024;
/** how long a session may go without an authenticated heartbeat */
export const SESSION_IDLE_MS = 45_000;

const x25519 = b64_32;
const mlKemPublicKey = b64(1184);
const mlKemCiphertext = b64(1088);

/** client → daemon: opens a session */
export const sessionHello = object({ type: oneOf("session:hello"), computerId: id, x25519, mlKem: mlKemPublicKey });

/** daemon → client: its half, signed by its identity key; `controllerIds` is only a hint for the passkey prompt */
export const sessionDaemonHello = object({
    type: oneOf("session:daemon_hello"),
    daemonNonce: b64_32,
    x25519,
    mlKemCiphertext,
    signature: ed25519Signature,
    controllerIds: list(credentialId, 32),
});

/** client → daemon: the passkey touch over the session */
export const sessionAuth = object({ type: oneOf("session:auth"), assertion: webAuthnAssertion });

/** either way, in the clear: a hint only, never a reason to change anything */
export const sessionRefused = object({ type: oneOf("session:refused"), code: text(64) });

/** either way once keyed: one encrypted message, numbered per direction from 0 */
export const sessionFrame = object({
    type: oneOf("session:frame"),
    seq: int(0),
    ciphertext: b64([17, SESSION_MAX_FRAME_BYTES + 16]),
});

/** inside the first frame each way: nothing is dispatched before both have one */
export const sessionReady = object({ kind: oneOf("ready") });
/** inside a frame, at least every SESSION_IDLE_MS / 3 */
export const sessionHeartbeat = object({ kind: oneOf("heartbeat"), at: int(0) });

/** the transcript both ends hash, from the client's hello, the daemon's hello and the daemon's key */
export function sessionTranscript(
    hello: ReturnType<typeof sessionHello>,
    daemonHello: ReturnType<typeof sessionDaemonHello>,
    daemonKey: string,
): SessionTranscript {
    return {
        computerId: hello.computerId,
        daemonKey,
        daemonNonce: daemonHello.daemonNonce,
        clientX25519: hello.x25519,
        clientMlKem: hello.mlKem,
        daemonX25519: daemonHello.x25519,
        mlKemCiphertext: daemonHello.mlKemCiphertext,
    };
}

/** the two directions' AES-256-GCM keys, salted with the session digest */
export async function deriveSessionKeys(sharedSecret: Uint8Array, transcript: SessionTranscript): Promise<TunnelSessionKeys> {
    if (sharedSecret.length !== 64) throw new Error("A hybrid shared secret is 64 bytes");
    const salt = await sessionDigest(transcript);
    const ikm = await crypto.subtle.importKey("raw", Uint8Array.from(sharedSecret), "HKDF", false, ["deriveKey"]);
    const derive = (info: string) =>
        crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(info) },
            ikm,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
        );
    return { clientToDaemon: await derive("pb-session-c2d-v1"), daemonToClient: await derive("pb-session-d2c-v1") };
}
