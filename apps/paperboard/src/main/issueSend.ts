// Report an Issue: what the person typed goes to Paperboard's issues service
// (services/issues), with the app's version and the system it runs on, and
// the scrubbed diagnostics they saw (issueDetails.ts) unless they left them
// out. Kept free of Electron imports so it's tested against a local server.
import { paperboardEndpoint } from "daemon/core/endpoints";
import { MAX_DETAILS_LENGTH, MAX_TEXT_LENGTH, SUBMIT_PATH, type IssueContext, type IssueError } from "issues/shared";

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: "macOS", win32: "Windows", linux: "Linux" };
const TIMEOUT_MS = 15_000;

/** What the app says about itself, from the values Electron gives main. */
export function issueContext(shell: IssueContext["shell"], appVersion: string, systemVersion: string): IssueContext {
    const os = OS_NAMES[process.platform];
    if (!os) throw new Error(`Report an Issue doesn't know the operating system ${process.platform}.`);
    return { appVersion, os, osVersion: systemVersion, arch: process.arch, shell };
}

/** `details` is the diagnostics the person saw (issue-details), or "" when they left them out. `origin` is the Issue reports endpoint unless given. */
export async function sendIssue(text: string, details: string, context: IssueContext, origin: string = paperboardEndpoint("issues")): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) throw new Error("Say what went wrong first.");
    if (trimmed.length > MAX_TEXT_LENGTH) throw new Error(`An issue holds at most ${MAX_TEXT_LENGTH.toLocaleString("en")} characters.`);
    if (details.length > MAX_DETAILS_LENGTH) throw new Error("The diagnostics are over the issues service's limit.");
    let res: Response;
    try {
        res = await fetch(`${origin}${SUBMIT_PATH}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: trimmed, context, details }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (err) {
        throw new Error(`Couldn't reach Paperboard's issues service: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    if (res.ok) return;
    // quiet: a body that isn't the service's JSON error still fails below, with its status
    const body = (await res.json().catch(() => null)) as IssueError | null;
    throw new Error(body?.error?.message ?? `Paperboard's issues service answered HTTP ${res.status}.`);
}
