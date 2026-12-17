// What the shared list says of a computer: "computer/" and its certificate's
// fingerprint, its name, where it was reached, and the other computers'
// vouches that it is on the list at the life its line has.
import * as crypto from "crypto";
import type { PaperSymbol } from "@mileniumhq/paperapi";
import { isText } from "@mileniumhq/paperapi/cloud/trust";
import { isComputerIcon, type SharedLine } from "@mileniumhq/paperapi/protocol";
import { certFingerprint } from "../security/pinnedTls";
import { isLoopbackHost } from "../system/discovery";
import { cloudFactsMakeSense, type CloudFacts } from "./cloudLine";

export interface ComputerFacts {
    name: string;
    cert: string;
    port: number;
    /** where it was reached, newest first, at most HOSTS_MAX */
    hosts: string[];
    /** the chosen symbol, separate so another computer can reset it even while this one is offline */
    customIcon?: PaperSymbol | null;
    /** the detected icon, once it said */
    icon?: PaperSymbol;
    /** what a linked peer lists it in Cloud with, once it said */
    cloud?: CloudFacts;
    /** gone because it asked to be forgotten, its pairing stopped half way: pairing again doesn't count it as removed */
    stopped?: true;
    /** each other computer's word, by its print, that this one is on the list at `life` (the door's vouch) */
    vouches?: Record<string, Vouch>;
}

export interface Vouch {
    life: number;
    sig: string;
}

const PREFIX = "computer/";
const HOSTS_MAX = 8;
// what fits a line beside the rest of it (LINE_VALUE_MAX)
export const VOUCHES_MAX = 64;
const PRINT = /^[0-9a-f]{64}$/;
// a P-256 signature, base64url
const SIG = /^[A-Za-z0-9_-]{86}$/;

/** a certificate's fingerprint, as names and ids say it */
export const printOf = (cert: string): string => certFingerprint(cert).replace(/[^a-fA-F0-9]/g, "").toLowerCase();
/** the id every computer knows this one by */
export const computerId = (print: string): string => `c-${print.slice(0, 16)}`;
export const computerKey = (print: string): string => PREFIX + print;
export const isComputerLine = (line: SharedLine): boolean => line.key.startsWith(PREFIX);
export const printIn = (line: SharedLine): string => line.key.slice(PREFIX.length);
export const factsIn = (line: SharedLine): ComputerFacts => line.value as ComputerFacts;

/** Whether a line of the list can stand: a computer's has to carry the certificate it is named after. */
export function makesSense(line: SharedLine): boolean {
    if (!isComputerLine(line)) return true;
    const { name, cert, port, hosts, icon, customIcon, cloud, stopped, vouches } = (line.value ?? {}) as Partial<ComputerFacts>;
    if (!isText(name, 256)) return false;
    if (typeof cert !== "string" || cert.length > 8192) return false;
    if (!Number.isInteger(port) || port! < 1 || port! > 65535) return false;
    if (!Array.isArray(hosts) || hosts.length > HOSTS_MAX || hosts.some((host) => typeof host !== "string" || !host || host.length > 256)) return false;
    if (icon !== undefined && !isComputerIcon(icon)) return false;
    if (customIcon !== undefined && customIcon !== null && !isComputerIcon(customIcon)) return false;
    if (cloud !== undefined && !cloudFactsMakeSense(cloud)) return false;
    if (vouches !== undefined && !vouchesMakeSense(vouches)) return false;
    if (stopped !== undefined && stopped !== true) return false;
    try {
        const key = new crypto.X509Certificate(cert).publicKey;
        return printOf(cert) === printIn(line) && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
    } catch {
        return false; // quiet: the list says which line it leaves out
    }
}

function vouchesMakeSense(vouches: unknown): boolean {
    if (typeof vouches !== "object" || vouches === null || Array.isArray(vouches)) return false;
    const all = Object.entries(vouches);
    return all.length <= VOUCHES_MAX && all.every(([print, v]) => PRINT.test(print) && typeof v === "object" && v !== null
        && Number.isSafeInteger(v.life) && v.life > 0 && typeof v.sig === "string" && SIG.test(v.sig) && Object.keys(v).length === 2);
}

/** An address another computer could use too. */
export const isAddress = (host: string | undefined | null): host is string => !!host && !isLoopbackHost(host);

/** The hosts with new sightings first; past HOSTS_MAX the oldest go. */
export function withHosts(hosts: readonly string[], seen: readonly (string | undefined | null)[]): string[] {
    const fresh = seen.filter(isAddress).filter((host) => !hosts.includes(host));
    return [...new Set([...fresh, ...hosts])].slice(0, HOSTS_MAX);
}
