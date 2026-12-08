import { errorMessage as messageOf } from "@mileniumhq/paperapi";

// What the UI shows when something happens: a title that names it, and the
// detail. A failure's detail is the error's own message, never a pointer to
// the console.
export interface Outcome {
    title: string;
    message: string;
}

// what the computer's own error codes mean, said as a sentence about the file
const SYSTEM_ERRORS: Record<string, (action: string, target: string) => string> = {
    EACCES: (action, target) => `Paperboard isn't allowed to ${action} ${target}`,
    EPERM: (action, target) => `Paperboard isn't allowed to ${action} ${target}`,
    ENOENT: (_action, target) => `${target} doesn't exist`,
    ENOSPC: (_action, target) => `The disk is full, so ${target} couldn't be written`,
    EROFS: (_action, target) => `${target} is on a disk that can't be written to`,
    EBUSY: (_action, target) => `${target} is in use by another program`,
    EISDIR: (_action, target) => `${target} is a folder, not a file`,
    EEXIST: (action, target) => (action === "mkdir" ? `${target} is a file where a folder belongs` : `${target} already exists`),
    ENOTDIR: (_action, target) => `A file stands where a folder of ${target} belongs`,
};
// Node's form: "EACCES: permission denied, open '/srv/server.properties'"
const SYSTEM_ERROR = /\b(E[A-Z]+): [^,\n]+, (\w+) '([^'\n]+)'/;
// the daemon's wrapper around a refused call, which says nothing of what failed
const TRANSPORT_PREFIX = /^(?:Request failed: )+/;
// a download or request that reached no one, in the runtime's words: "ECONNREFUSED: Unable to connect. Is the computer able to access the url?"
const UNREACHED = /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b:?[^\n]*/;

/**
 * A failure as a person reads it. The daemon's "Request failed:" wrapper is
 * dropped, a system error such as EACCES becomes a sentence that still
 * names its code and the file, and one that reached no site says so; anything
 * else is the message as it came.
 */
export function readableFailure(message: string): string {
    const text = message.replace(TRANSPORT_PREFIX, "");
    const unreached = UNREACHED.exec(text);
    if (unreached) return `${text.slice(0, unreached.index)}The connection failed (${unreached[1]}). Check the computer's internet connection, then try again.${text.slice(unreached.index + unreached[0].length)}`;
    const match = SYSTEM_ERROR.exec(text);
    const say = match ? SYSTEM_ERRORS[match[1]!] : undefined;
    if (!match || !say) return text;
    return `${text.slice(0, match.index)}${say(match[2]!, match[3]!)} (${match[1]}).${text.slice(match.index + match[0].length).replace(/^\.?/, "")}`;
}

/** A failure as a person reads it: its own words, made readable. */
export const errorMessage = (err: unknown): string => readableFailure(messageOf(err));

/**
 * A failure's first line says what failed; what a tool printed after it
 * (SteamCMD, an installer) is kept as it printed it, line by line.
 */
export function splitFailure(message: string): { summary: string; output: string } {
    const [summary = "", ...rest] = message.split(/\r?\n/);
    return { summary: summary.trim(), output: rest.join("\n").trim() };
}
