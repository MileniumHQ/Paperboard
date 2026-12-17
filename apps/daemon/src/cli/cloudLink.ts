// `papercrane cloud link`: links this computer and every one paired with it to a Paperboard Cloud
// account from a terminal, for a computer with no desktop app. It runs the
// desktop's flow: the daemon makes the one-use link secret, the owner approves
// on Cloud's web page with a passkey, and the daemon checks the answer itself.
// Everything Cloud answers is read through PaperAPI's codecs; nothing it says
// is trusted here, only handed to the daemon, which checks it.
import * as os from "os";
import {
    b64_32,
    CloudContractError,
    computerListing,
    cutText,
    decode,
    deviceStartAnswer,
    endorsement,
    id,
    int,
    linkAnswer,
    object,
    oneOf,
    optional,
    origin,
    readJsonResponse,
    text,
    type Codec,
} from "@mileniumhq/paperapi/cloud/trust";
import { connectLocalDaemon } from "./localControl";
import { EXIT } from "./cli";

const POLL_INTERVAL_MS = 2_000;
const CLOUD_TIMEOUT_MS = 20_000;
const ANSWER_MAX = 256 * 1024;

const startAnswer = object({ fragment: text(128), secretHash: id, membersDigest: b64_32, userCode: text(9, 9), expiresAt: int(0) });
/** the daemon's own refusal from its local /cloud routes */
const daemonError = object({ error: text(64), message: text(500) });
const finishAnswer = object({ meshId: id, listing: computerListing, endorsement });
const pollAnswer = object({
    status: oneOf("approved", "denied", "pending", "expired"),
    sessionToken: optional(id),
    sessionId: optional(text(128)),
    expiresAt: optional(int(0)),
    linkAnswer: optional(linkAnswer),
});
// the account's whole state, of which linking reads only its id and the session's
const accountAnswer: Codec<{ accountId: string; sessionId: string }> = (value, path) => {
    const account = isPlain(value) && isPlain(value.account) ? value.account : null;
    const session = isPlain(value) && isPlain(value.session) ? value.session : null;
    if (!account || !session) throw new CloudContractError("malformed", path, "not an account");
    return { accountId: text(64)(account.id, `${path}.account.id`), sessionId: text(128)(session.id, `${path}.session.id`) };
};
const isPlain = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
const listedAnswer = object({ computerId: id, linkId: id, meshId: id });

interface CloudLinkOptions {
    /** Paperboard Cloud's API origin */
    cloud: string;
    /** Cloud's web app, where the passkey signs; Cloud's own origin unless set apart */
    app: string;
}

/** The Cloud origins from --cloud/--app, else PAPERBOARD_CLOUD_URL/PAPERBOARD_CLOUD_APP_URL. */
function cloudLinkOptions(flags: { cloud?: string; app?: string }, env: NodeJS.ProcessEnv): CloudLinkOptions {
    const cloud = flags.cloud ?? env.PAPERBOARD_CLOUD_URL;
    if (!cloud) throw new Error("Name Paperboard Cloud with --cloud <origin> or PAPERBOARD_CLOUD_URL.");
    const cloudOrigin = origin(new URL(cloud).origin, "--cloud");
    const app = flags.app ?? env.PAPERBOARD_CLOUD_APP_URL;
    return { cloud: cloudOrigin, app: app ? origin(new URL(app).origin, "--app") : cloudOrigin };
}

export async function runCloudLink(flags: { cloud?: string; app?: string }, env: NodeJS.ProcessEnv): Promise<number> {
    const opts = cloudLinkOptions(flags, env);
    // the daemon proves it holds the host token before the token goes anywhere
    const daemon = await connectLocalDaemon();
    const { port, token } = daemon.handshake;
    daemon.close();
    if (!token) throw new Error("This daemon runs without authentication, so it can't be linked to Paperboard Cloud.");

    const local = async <T>(route: string, codec: Codec<T>, body: object): Promise<T> => {
        const res = await fetch(`http://127.0.0.1:${port}/cloud/${route}`, {
            method: "POST",
            redirect: "error",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
        });
        const answer = await readJsonResponse(res, ANSWER_MAX);
        if (!res.ok) throw new Error(decode(daemonError, answer).message);
        return decode(codec, answer);
    };
    const cloud = async <T>(path: string, codec: Codec<T>, init: RequestInit = {}): Promise<T> => {
        const res = await fetch(`${opts.cloud}${path}`, {
            ...init,
            redirect: "error",
            headers: { "Content-Type": "application/json", ...init.headers },
            signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
        });
        const answer = await readJsonResponse(res, ANSWER_MAX);
        if (!res.ok) throw new Error(`Paperboard Cloud answered ${res.status}`);
        return decode(codec, answer);
    };

    const start = await local("link/start", startAnswer, { cloudOrigin: opts.cloud, appOrigin: opts.app });
    const started = await cloud("/v1/auth/device/start", deviceStartAnswer, {
        method: "POST",
        body: JSON.stringify({ deviceName: cutText(os.hostname(), 80), kind: "desktop", secretHash: start.secretHash, membersDigest: start.membersDigest }),
    });
    const page = new URL("/auth/device", opts.app);
    page.searchParams.set("approvalId", started.approvalId);
    page.hash = start.fragment;
    process.stdout.write(`Open this page and approve with your passkey:\n\n  ${page.href}\n\nThe page shows the code ${start.userCode}. Waiting… (Ctrl+C cancels)\n`);

    const deadline = Math.min(start.expiresAt, started.expiresAt);
    for (;;) {
        if (Date.now() >= deadline) {
            process.stderr.write("The link expired. Run papercrane cloud link again.\n");
            return EXIT.FAILURE;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        const poll = await cloud(`/v1/auth/device/poll?approvalId=${encodeURIComponent(started.approvalId)}`, pollAnswer, {
            headers: { "X-Poll-Token": started.pollToken },
        });
        if (poll.status === "pending") continue;
        if (poll.status !== "approved") {
            process.stderr.write(poll.status === "denied" ? "The link was denied.\n" : "The link expired. Run papercrane cloud link again.\n");
            return EXIT.FAILURE;
        }
        if (!poll.sessionToken || !poll.sessionId || !poll.linkAnswer || poll.linkAnswer.approvalId !== started.approvalId) {
            throw new Error("Paperboard Cloud's approval didn't carry the link.");
        }
        const session = { Authorization: `Bearer ${poll.sessionToken}` };
        try {
            const account = await cloud("/v1/account", accountAnswer, { headers: session });
            if (account.sessionId !== poll.sessionId) throw new Error("Paperboard Cloud answered for another session.");
            // the daemon checks the answer against its own secret: Cloud can't forge or swap it
            const finished = await local("link/finish", finishAnswer, { answer: poll.linkAnswer, accountId: account.accountId });
            const listed = await cloud("/v1/computers/link", listedAnswer, {
                method: "POST",
                headers: session,
                body: JSON.stringify({ ...finished.listing, endorsement: finished.endorsement }),
            });
            if (listed.computerId !== finished.listing.computerId || listed.linkId !== finished.listing.linkId || listed.meshId !== finished.meshId) {
                throw new Error("Paperboard Cloud listed another computer.");
            }
        } finally {
            // the session was only for linking: this computer keeps none
            await fetch(`${opts.cloud}/v1/auth/logout`, { method: "POST", redirect: "error", headers: session, signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS) })
                .then((res) => res.body?.cancel())
                .catch((err: unknown) => process.stderr.write(`The linking session didn't sign out: ${err instanceof Error ? err.message : String(err)}\n`));
        }
        process.stdout.write("Linked. Every computer paired with this one is linked too.\n");
        return EXIT.OK;
    }
}
