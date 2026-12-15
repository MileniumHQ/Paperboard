// What a computer's own line says for Paperboard Cloud: what a linked peer
// lists it with (cloud/meshLink.ts). Trust itself never travels in the list:
// paired computers hand each other the mesh directly (cloud/trustStore.ts).
import { isRecord } from "../core/storage";

/** What a computer's own line says for Cloud: what a linked peer lists it with. */
export interface CloudFacts {
    /** base64url Ed25519 key its mesh facts are signed with */
    identityPublicKey: string;
    /** base64url SHA-256 of the daemon token it made itself */
    daemonTokenHash: string;
    /** its seal key (X25519 then ML-KEM-768, base64url): a rotation of the mesh is sealed to it through Cloud */
    sealPublicKey: string;
    os: string;
    arch: string;
    daemonVersion: string;
}

const KEY = /^[A-Za-z0-9_-]{43}$/;
// 32 + 1184 bytes
const SEAL_KEY = /^[A-Za-z0-9_-]{1622}$/;
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;

/** Whether what a computer's line says for Cloud can stand. */
export function cloudFactsMakeSense(value: unknown): value is CloudFacts {
    return isRecord(value) && typeof value.identityPublicKey === "string" && KEY.test(value.identityPublicKey)
        && typeof value.daemonTokenHash === "string" && KEY.test(value.daemonTokenHash)
        && typeof value.sealPublicKey === "string" && SEAL_KEY.test(value.sealPublicKey)
        && isText(value.os, 64) && isText(value.arch, 32) && isText(value.daemonVersion, 64);
}
