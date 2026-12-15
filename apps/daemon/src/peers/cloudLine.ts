// What the shared list says of Paperboard Cloud: one "cloud" line, the link
// of every paired computer at once. It names the account and mesh, the
// passkeys every computer trusts, and the computers Cloud lists, each by the
// hash of the daemon token it made itself. A computer is linked while the
// line lists it with its own token; signing in on one writes the line, and
// unlinking ends it, for all of them (cloud/meshLink.ts).
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { isRecord } from "../core/storage";

export const CLOUD_KEY = "cloud";

export interface CloudPasskey {
    id: string;
    /** base64url COSE public key */
    publicKeyCose: string;
    algorithm: number;
    name: string;
}

export interface CloudLine {
    accountId: string;
    cloudOrigin: string;
    /** Cloud's web app, whose host is the passkeys' relying party */
    appOrigin: string;
    meshId: string;
    /** base64url 32-byte key the mesh's facts are sealed with; never sent to Cloud */
    meshSecret: string;
    passkeys: CloudPasskey[];
    /** the computers Cloud lists in the mesh, by id, with their daemon token's hash */
    computers: Record<string, string>;
}

/** What a computer's own line says for Cloud: what a linked peer lists it with. */
export interface CloudFacts {
    /** base64url Ed25519 key its mesh facts are signed with */
    identityPublicKey: string;
    /** base64url SHA-256 of the daemon token it made itself */
    daemonTokenHash: string;
    os: string;
    arch: string;
    daemonVersion: string;
}

export const isCloudLine = (line: SharedLine): boolean => line.key === CLOUD_KEY;
export const cloudIn = (line: SharedLine): CloudLine => line.value as CloudLine;

const KEY = /^[A-Za-z0-9_-]{43}$/;
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isOrigin = (value: unknown): boolean => {
    if (!isText(value, 2048)) return false;
    try {
        const url = new URL(value);
        return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
    } catch {
        return false; // quiet: the list says which line it leaves out
    }
};

function isPasskey(value: unknown): value is CloudPasskey {
    return isRecord(value) && isText(value.id, 1024) && isText(value.publicKeyCose, 4096)
        && Number.isInteger(value.algorithm) && isText(value.name, 256);
}

/** Whether the cloud line can stand. */
export function cloudMakesSense(line: SharedLine): boolean {
    const value = line.value;
    if (!isRecord(value)) return false;
    return isText(value.accountId, 256) && isOrigin(value.cloudOrigin) && isOrigin(value.appOrigin)
        && isText(value.meshId, 128) && typeof value.meshSecret === "string" && KEY.test(value.meshSecret)
        && Array.isArray(value.passkeys) && value.passkeys.length > 0 && value.passkeys.every(isPasskey)
        && isRecord(value.computers) && Object.entries(value.computers).every(([id, hash]) => isText(id, 128) && typeof hash === "string" && KEY.test(hash));
}

/** Whether what a computer's line says for Cloud can stand. */
export function cloudFactsMakeSense(value: unknown): value is CloudFacts {
    return isRecord(value) && typeof value.identityPublicKey === "string" && KEY.test(value.identityPublicKey)
        && typeof value.daemonTokenHash === "string" && KEY.test(value.daemonTokenHash)
        && isText(value.os, 64) && isText(value.arch, 32) && isText(value.daemonVersion, 64);
}
