// What the paired computers trust for Paperboard Cloud, as lines of the list
// they all hold (sharedList.ts): one line for the link, and one for each
// passkey that names it. A passkey counts while its line and the link it
// names stand, so ending the link line (an unlink) stops every passkey under
// it on every computer, even one added meanwhile on a computer that was off.
// A passkey line ended stays ended until a new link touch starts it again.
//
// An MCP grant revoked on one is refused on all of them the same way.
//
// Only the trust store writes these (cloud/trustStore.ts), from a link touch
// the signing door checked or the owner's own unlink, removal or revocation
// here; the rest of the list brings them from the other paired computers.
import { createHash, randomBytes } from "crypto";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { type Controller, credentialId, decode, id, int, isPinnable, type LinkTarget, LINK_PASSKEYS_MAX, object, origin, publicKeyCose, text, untrusted } from "@mileniumhq/paperapi/cloud/trust";
import { isRecord } from "../core/storage";

export const LINK_KEY = "cloud/link";
const PASSKEY_PREFIX = "cloud/passkey/";
const REVOKED_PREFIX = "cloud/revoked/";

/** the link the paired computers share: where, and the label Cloud groups them under (new with each link) */
export interface LinkLine extends LinkTarget {
    meshId: string;
}

/** a passkey the link trusts */
export interface PasskeyLine extends Controller {
    /** the link it was trusted for: it counts only while that link stands */
    meshId: string;
}

const linkLine = object({ meshId: id, cloudOrigin: origin, appOrigin: origin, accountId: text(200) });
const passkeyLine = object({ meshId: id, credentialId, publicKeyCose });
/** an MCP grant revoked on some paired computer: refused on all of them until it would have run out */
const revokedLine = object({ until: int(0) });

export const passkeyKey = (credential: string): string => PASSKEY_PREFIX + createHash("sha256").update(credential).digest("base64url");
export const revokedKey = (grantId: string): string => REVOKED_PREFIX + id(grantId, "grantId");
export const isLinkLine = (line: SharedLine): boolean => line.key === LINK_KEY || line.key.startsWith(PASSKEY_PREFIX) || line.key.startsWith(REVOKED_PREFIX);

/** a fresh label for a new link */
export const newMeshId = (): string => randomBytes(32).toString("base64url");

/** Whether a link line from another computer can stand: its shape, and a passkey key a computer may pin. */
export function linkLineMakesSense(line: SharedLine): boolean {
    if (!isRecord(line.value)) return false;
    try {
        if (line.key === LINK_KEY) {
            decode(linkLine, untrusted(line.value));
            return true;
        }
        if (line.key.startsWith(REVOKED_PREFIX)) {
            id(line.key.slice(REVOKED_PREFIX.length), "grantId");
            decode(revokedLine, untrusted(line.value));
            return true;
        }
        const passkey = decode(passkeyLine, untrusted(line.value));
        return line.key === passkeyKey(passkey.credentialId) && isPinnable(passkey.publicKeyCose);
    } catch {
        return false; // quiet: the list says which line it leaves out
    }
}

/** The link as the list has it, with the passkeys that count under it; null while there is none or no passkey counts. */
export function linkIn(lines: readonly SharedLine[]): { link: LinkLine; passkeys: Controller[] } | null {
    const line = lines.find((l) => l.key === LINK_KEY);
    if (!line || line.gone || !linkLineMakesSense(line)) return null;
    const link = line.value as LinkLine;
    const passkeys = lines
        .filter((l) => l.key.startsWith(PASSKEY_PREFIX) && !l.gone && linkLineMakesSense(l) && (l.value as PasskeyLine).meshId === link.meshId)
        .map((l) => ({ credentialId: (l.value as PasskeyLine).credentialId, publicKeyCose: (l.value as PasskeyLine).publicKeyCose }))
        .sort((a, b) => (a.credentialId < b.credentialId ? -1 : 1))
        .slice(0, LINK_PASSKEYS_MAX);
    if (passkeys.length === 0) return null;
    return { link: { meshId: link.meshId, cloudOrigin: link.cloudOrigin, appOrigin: link.appOrigin, accountId: link.accountId }, passkeys };
}

/** whether a grant was revoked on some paired computer, and still would hold */
export function isRevokedIn(lines: readonly SharedLine[], grantId: string, now: number): boolean {
    const line = lines.find((l) => l.key === REVOKED_PREFIX + grantId);
    return !!line && linkLineMakesSense(line) && (line.value as { until: number }).until > now;
}

/** the passkey lines that stand, whatever link they name */
export function passkeyLinesIn(lines: readonly SharedLine[]): SharedLine[] {
    return lines.filter((l) => l.key.startsWith(PASSKEY_PREFIX) && !l.gone);
}
