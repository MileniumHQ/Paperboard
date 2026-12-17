// Where the Account menu runs, and what that place can do. app.paperboard.dev
// and the phone app register theirs before the shell starts
// (setCloudAccountHost). The desktop app's talks to main, which keeps the
// session and calls Cloud; it exists only when this build has Cloud, and
// without one Paperboard shows nothing of Cloud at all.
import { createSignal, type Accessor } from "solid-js";
import type { CloudPlanId } from "@mileniumhq/paperapi/cloud";
import type { ShellAccountState, LocalCloudState, CloudActionRequest, CloudSignInPollResult, CloudSignInStartResult } from "../../../../shared/shellContract";
import { shellIpc } from "../../lib/shell";
import type { CloudApi } from "./cloudApi";

/** what the Account menu asks of Cloud, wherever it runs */
export interface AccountService {
    /** the account, or null when this place has no session */
    state: () => Promise<ShellAccountState | null>;
    subscribe: (planId: CloudPlanId, revision: number) => Promise<ShellAccountState>;
    /** ends the plan when what's paid for runs out */
    cancel: (revision: number) => Promise<ShellAccountState>;
    resume: (revision: number) => Promise<ShellAccountState>;
    /** opens the payment provider's page for the card */
    paymentPortal: () => Promise<void>;
    renameSession: (id: string, name: string) => Promise<ShellAccountState>;
    revokeSession: (id: string) => Promise<ShellAccountState>;
    local?: () => Promise<LocalCloudState>;
    /** unlinks this computer and every computer paired with it at once */
    unlinkMesh?: (meshId: string) => Promise<void>;
    /** stops a passkey from reaching this computer and every computer paired with it */
    removeLocalPasskey?: (credentialId: string) => Promise<void>;
    revokeMcpGrant?: (id: string) => Promise<void>;
    signOut: () => Promise<void>;
}

export interface CloudAccountHost {
    kind: "desktop" | "web" | "mobile";
    service: AccountService;
    /** Cloud's API where passkeys run (Cloud's own site); null in an app, which sends those to the site */
    api: CloudApi | null;
    /** Cloud's site */
    webOrigin: string;
    /** opens a page of Cloud's site outside the app */
    open: (url: string) => void;
    /** this place has a session */
    signedIn: Accessor<boolean>;
    /**
     * the account as it changes elsewhere: a sign-in finishing, a session
     * revoked (null: signed out). undefined until the first change; every
     * change notifies, even one equal to the last.
     */
    pushed?: Accessor<ShellAccountState | null | undefined>;
    /** the desktop's sign-in, which a browser approves */
    signIn?: {
        start: (attemptId: string) => Promise<CloudSignInStartResult>;
        cancel: (attemptId: string) => Promise<void>;
        poll: (attemptId: string) => Promise<CloudSignInPollResult>;
    };
}

const [registered, setRegistered] = createSignal<CloudAccountHost | null>(null);
const [desktop, setDesktop] = createSignal<CloudAccountHost | null>(null);

/** app.paperboard.dev and the phone app name their host before the shell starts */
export function setCloudAccountHost(host: CloudAccountHost): void {
    setRegistered(host);
}

/** this app's Cloud, or null when it has none: then nothing of Cloud shows */
export function cloudAccountHost(): CloudAccountHost | null {
    return registered() ?? desktop();
}

/** a state answer from main, which wraps changes as { state } */
const stateOf = (answer: unknown): ShellAccountState => (answer as { state: ShellAccountState }).state;

/**
 * Asks main whether this build has Cloud and, when it does, makes the
 * desktop's host. The session stays in main; the renderer never sees its token.
 */
export async function startDesktopCloud(): Promise<void> {
    if (registered()) return;
    const ipc = shellIpc();
    const config = await ipc.invoke("cloud:config");
    if (!config.enabled || !config.appOrigin) return;
    const origin = config.appOrigin;
    const [pushed, setPushed] = createSignal<ShellAccountState | null | undefined>(undefined, { equals: false });
    const [signedIn, setSignedIn] = createSignal(false);
    ipc.on("cloud-state-changed", (state) => {
        setPushed(state);
        setSignedIn(state !== null);
    });
    const action = (request: CloudActionRequest) => ipc.invoke("cloud:action", request);
    const service: AccountService = {
        state: async () => {
            const state = await ipc.invoke("cloud:state");
            setSignedIn(state !== null);
            return state;
        },
        subscribe: async (planId, revision) => stateOf(await action({ kind: "billing.subscribe", planId, revision })),
        cancel: async (revision) => stateOf(await action({ kind: "billing.cancel", revision })),
        resume: async (revision) => stateOf(await action({ kind: "billing.resume", revision })),
        paymentPortal: async () => void (await action({ kind: "billing.paymentPortal" })),
        renameSession: async (sessionId, name) => stateOf(await action({ kind: "session.rename", sessionId, name })),
        revokeSession: async (sessionId) => stateOf(await action({ kind: "session.revoke", sessionId })),
        local: () => ipc.invoke("cloud:local"),
        unlinkMesh: async (meshId) => void (await action({ kind: "mesh.unlink", meshId })),
        removeLocalPasskey: async (credentialId) => void (await action({ kind: "passkey.remove", credentialId })),
        revokeMcpGrant: async (grantId) => void (await action({ kind: "mcp.revokeGrant", grantId })),
        signOut: () => ipc.invoke("cloud:signOut"),
    };
    // a session main kept from last time: an answer that fails still means one is there
    try {
        setSignedIn((await ipc.invoke("cloud:state")) !== null);
    } catch {
        // quiet: Cloud is unreachable; the menu says so when it opens
        setSignedIn(true);
    }
    setDesktop({
        kind: "desktop",
        service,
        api: null,
        webOrigin: origin,
        open: (url) => {
            const page = new URL(url, origin);
            void action({ kind: "openAccountInBrowser", path: `${page.pathname}${page.search}${page.hash}` });
        },
        signedIn,
        pushed,
        signIn: {
            start: (attemptId) => ipc.invoke("cloud:startSignIn", { attemptId }),
            cancel: (attemptId) => ipc.invoke("cloud:cancelSignIn", { attemptId }),
            poll: (attemptId) => ipc.invoke("cloud:pollSignIn", { attemptId }),
        },
    });
}

/** the service a page on Cloud's own site (or the phone app) runs on: Cloud's API, straight */
export function apiService(api: CloudApi, signOut: () => Promise<void>, open: (url: string) => void): AccountService {
    return {
        state: () => api.account(),
        subscribe: (planId, revision) => api.subscribe(planId, revision),
        cancel: (revision) => api.cancel(revision),
        resume: (revision) => api.resume(revision),
        paymentPortal: async () => open(await api.paymentPortal()),
        renameSession: (id, name) => api.renameSession(id, name),
        revokeSession: (id) => api.revokeSession(id),
        signOut,
    };
}
