// The hybrid ML-KEM-768 + X25519 exchange both ./session and the door's
// facts sealing use: X25519 from WebCrypto, ML-KEM from @noble/post-quantum.
// The two shared secrets are always used together, so breaking one of them
// doesn't open anything.
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { base64UrlDecode, base64UrlEncode } from "../webauthn";
import { CloudContractError } from "./codec";

export { ml_kem768 };

/** a fresh X25519 key pair; the public half as base64url */
export async function x25519Pair(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
    const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
    return { privateKey: pair.privateKey, publicKey: base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
}

/** the X25519 shared secret with `peer`; a small-order peer key is refused */
export async function x25519Shared(privateKey: CryptoKey, peer: string): Promise<Uint8Array> {
    const peerKey = await crypto.subtle.importKey("raw", base64UrlDecode(peer), { name: "X25519" }, false, []);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peerKey }, privateKey, 256));
    if (bits.every((b) => b === 0)) throw new CloudContractError("bad_proof", "x25519", "a small-order key");
    return bits;
}
