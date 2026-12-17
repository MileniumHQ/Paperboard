// One computer's word that another is on the shared list: "vouch/", the
// print of the one it is for, and the print of the one that signed it. Each
// is a line of its own, which only its signer writes, so vouching for a
// computer never undoes what another changed on that computer's line
// meanwhile. The line's life is the life vouched for: a vouch for a newer
// life stands over the last.
import { isRecord } from "../core/storage";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";

export interface Vouch {
    subject: string;
    by: string;
    life: number;
    sig: string;
}

const KEY = /^vouch\/([0-9a-f]{64})\/([0-9a-f]{64})$/;
// a P-256 signature, base64url
const SIG = /^[A-Za-z0-9_-]{86}$/;

export const vouchLineKey = (subject: string, by: string): string => `vouch/${subject}/${by}`;
export const isVouchLine = (line: SharedLine): boolean => line.key.startsWith("vouch/");

/** what a vouch line says; null when it isn't one that can count */
export function vouchIn(line: SharedLine): Vouch | null {
    const [, subject, by] = KEY.exec(line.key) ?? [];
    if (!subject || !by || subject === by || line.gone || !isRecord(line.value)) return null;
    const { sig } = line.value;
    return typeof sig === "string" && SIG.test(sig) && Object.keys(line.value).length === 1 ? { subject, by, life: line.life, sig } : null;
}
