// The shell window's boundary with main, declared once: each call's args
// and answer, each send's args and each push's payload. Main (Electron IPC,
// shelldata.ts), the preload, browser mode (browserHost.ts) and the renderer
// (lib/shell.ts) all read it, so no side names a channel or a field the
// others don't know.
//
// `browser` marks what browser mode serves too. Everything else needs a
// window: updates, native dialogs, permissions and quitting.
import type { Language } from "@mileniumhq/paperapi/strings";
import type { BackupLocation, PaperSymbol, IdentityPart } from "@mileniumhq/paperapi";
import type { CloudAccountState, CloudPlanId } from "@mileniumhq/paperapi/cloud";
import type { AppUpdateState } from "./appUpdate";
import type { CloudConfig } from "./cloudConfig";
import type { CloudKind } from "./cloudLocations";
import type { Graphics } from "./graphics";
import type { LaunchOptions } from "./launchOptions";
import type { PanelFileTransferResult } from "./fileTransfer";
import type { PanelLoopbackRedirectResult } from "./loopbackRedirect";
import type { PanelPermission, PanelPermissionEntry, PermissionAnswer, PermissionAsk, PermissionFailure, ScreenPick, SystemBlock } from "./panelPermissions";
import type { Question } from "./question";
import type { UpdateCheckOutcome, UpdateQueueState } from "./updateQueue";

// ─── What crosses ───────────────────────────────────────────────────────────

export interface ComputerStatus {
    connected: boolean;
    isRemote: boolean;
    host: string;
    port: number;
    error?: string;
}

/** A paired computer as the shell shows it: never its token or pinned certificate. */
export interface ComputerInfo {
    id: string;
    name: string;
    /** what every paired computer knows it by; absent for one paired one way */
    sharedId?: string;
    /** the address it is dialed at first: its .local name when it answers to one */
    host: string;
    /** the IP it last answered at, dialed alongside a .local host */
    address?: string;
    port: number;
    /** the address other machines reach this computer at (local computer only) */
    networkAddress?: string;
    /** what the host reaches this computer through (such as a relay),
     * when it isn't a host:port people would recognize */
    via?: string;
    os?: string;
    osVersion?: string;
    distroId?: string;
    distroName?: string;
    flavor?: IdentityPart;
    machine?: IdentityPart;
    board?: string;
    operator?: IdentityPart;
    icon: PaperSymbol;
    /** the icon someone chose for it; absent while it shows its kind's */
    customIcon?: PaperSymbol;
    arch?: string;
    isLocal?: boolean;
    status: ComputerStatus;
}

/** A pairing that's done, or that asks first: the computer has others, which it adds too. */
export type PairingOutcome = { id: string; notice?: string } | { ask: string; alsoAdds: string[] };

/** Whether a paired computer knows this one yet. */
export interface PairingState {
    id: string;
    name: string;
    state: "pairing" | "paired" | "waiting";
    /** why it's waited for */
    error?: string;
}

/** A code this computer shows, for another to enter. */
export interface PairingCode {
    code: string;
    name: string;
    address: string;
    until: number;
}

export interface ComputerListResult {
    computers: ComputerInfo[];
}

export interface ComputerProbeResult {
    reachable: boolean;
    hostname?: string;
    error?: string;
    // what was typed is no address, so there is no port to name
    invalidAddress?: boolean;
    /** the version of a server older than this Paperboard: it's updated before it pairs */
    older?: string;
}

/** whether a paired computer answers, at any address it is known by, under its pinned certificate */
export interface ComputerReachResult {
    reachable: boolean;
    error?: string;
}

export type SetupStepId = "connect" | "signIn" | "check" | "install" | "pair";

/** one step of setting a computer up over SSH, as its loader shows it */
export interface SetupStep {
    id: SetupStepId;
    status: "waiting" | "loading" | "success" | "error";
    label: string;
    // how far a step that can tell is (a download); one without is under way, no more
    percent?: number;
}

/** a setup over SSH, pushed whole on every change */
export interface ComputerSetupState {
    jobId: string;
    // counts up with every change: pushes and the start answer travel apart, and the higher one is newer
    revision: number;
    host: string;
    steps: SetupStep[];
    // keys and the agent didn't sign in: the account and password are asked
    signIn: { username: string; error?: string } | null;
    /** the other computers pairing adds, while the person is asked */
    alsoAdds: string[] | null;
    // paired (the computer's id, and what to know about it now: "stops when
    // you sign out"), the pairing code is the way left (why), or what stopped it
    result: { paired: { id: string; notice?: string } } | { useCode: string } | { failed: string } | null;
}

/** A Paperboard server found nearby over mDNS. */
export interface DiscoveredComputer {
    /** stable service identity: the dedupe key */
    id: string;
    name: string;
    /** the address it answered from */
    host: string;
    /** the .local name it answers to (an older daemon advertises none) */
    mdnsName?: string;
    port: number;
    version?: string;
    os?: string;
    /** the symbol announced before pairing */
    icon: PaperSymbol;
    /** its TLS certificate's SHA-256 fingerprint: who it is, whatever its address */
    fingerprint?: string;
}

// a panel's save or open dialog: the shell names the computer and the
// frame's panel; the rest is the panel's own, which the transfer's parser
// (fileTransfer.ts) checks and answers with an invalid-request
export interface PanelFileTransferArgs {
    computerId: string;
    panelId: string;
    path?: unknown;
    suggestedName?: unknown;
    filters?: unknown;
    selection?: unknown;
}

/** Paperboard's data folder, as Settings shows it. */
export interface DataDirState {
    dir: string;
    /** false when PAPERBOARD_DIR names it, or a server daemon running on its own keeps it */
    movable: boolean;
}

// Browser endorsements stay out of IPC. The member certificate and the
// grant's credentialId are public identifiers, never bearer credentials.
export type ShellAccountState = Omit<CloudAccountState, "meshes">;

export interface LocalCloudState {
    meshId: string;
    linked: boolean;
    needsEndorsement: boolean;
    /** the mesh key wasn't replaced after a computer was taken out, and why; null when nothing's owed */
    rotationProblem: string | null;
    controllers: string[];
    grants: { grantId: string; clientName: string; expiresAt: number }[];
}

export interface CloudSignInStartResult {
    attemptId: string;
    userCode: string;
    verificationUrl: string;
    expiresAt: number;
}

export interface CloudSignInPollResult {
    status: "pending" | "approved" | "denied" | "expired" | "failed";
    error?: string;
    /** signed in, but this computer didn't link: why */
    linkError?: string;
}

export type CloudActionRequest =
    | { kind: "billing.subscribe"; planId: CloudPlanId; revision: number }
    | { kind: "billing.cancel"; revision: number }
    | { kind: "billing.resume"; revision: number }
    | { kind: "billing.paymentPortal" }
    | { kind: "session.rename"; sessionId: string; name: string }
    | { kind: "session.revoke"; sessionId: string }
    | { kind: "mesh.unlink"; meshId: string }
    | { kind: "passkey.remove"; credentialId: string }
    | { kind: "mcp.revokeGrant"; grantId: string }
    | { kind: "openAccountInBrowser"; path?: string };

/** the account as a change left it, or nothing to say */
export type CloudActionAnswer = { state: ShellAccountState } | null;


// ─── Channels ───────────────────────────────────────────────────────────────

export const SHELL_CALLS = {
    "crane-credentials": { browser: true },
    "computers-list": { browser: true },
    "computer-probe": { browser: true },
    "computer-reach": { browser: true },
    "computer-pair": { browser: true },
    "computer-pair-answer": { browser: true },
    "computer-network": { browser: true },
    "computer-pairing-states": { browser: true },
    "computer-code-show": { browser: true },
    "computer-code-status": { browser: true },
    "computer-code-hide": { browser: true },
    "computer-set-icon": { browser: true },
    "computer-update": { browser: true },
    "computer-remove": { browser: true },
    "discovery-list": { browser: true },
    "computer-ssh-check": { browser: true },
    "computer-setup-start": { browser: true },
    "computer-setup-sign-in": { browser: true },
    "computer-setup-answer": { browser: true },
    "computer-setup-cancel": { browser: true },
    "open-panel-folder": { browser: true },
    "panel-listing-file": { browser: true },
    "app-version": { browser: true },
    "launch-options": { browser: true },
    graphics: { browser: true },
    language: { browser: true },
    "app-settings-changed": { browser: true },
    "issue-details": { browser: true },
    "issue-send": { browser: true },
    "cloud:config": { browser: true },
    "cloud:local": { browser: true },
    "cloud:state": { browser: true },
    "cloud:startSignIn": { browser: true },
    "cloud:cancelSignIn": { browser: true },
    "cloud:pollSignIn": { browser: true },
    "cloud:signOut": { browser: true },
    "cloud:action": { browser: true },

    "app-update-state": {},
    "update-queue": {},
    "update-release": {},
    "update-check": {},
    "open-update-download": {},
    "quit-and-install": {},
    "data-dir": {},
    "data-dir-check": {},
    "data-dir-change": {},
    "pick-folder": {},
    "panel-file-export": {},
    "panel-file-import": {},
    "panel-loopback-redirect": {},
    "panel-loopback-redirect-cancel": {},
    "backup-cloud-connect": {},
    "backup-cloud-cancel": {},
    "panel-permission-answer": {},
    "panel-permissions-list": {},
    "panel-permission-set": {},
    "open-system-privacy": {},
    "panels-unsaved": {},
    "quit-answer": {},
    "question-take": {},
    "question-answer": {},
} as const satisfies Record<string, { readonly browser?: true }>;

export const SHELL_SENDS = {
    // a full quit, the same as the tray's Quit
    "quit-app": {},
    // the renderer's errors, in main's log
    "renderer-log": { browser: true },
} as const satisfies Record<string, { readonly browser?: true }>;

export const SHELL_PUSHES = {
    "app-update-state": true,
    "update-queue": true,
    "computers-changed": true,
    "discovery-changed": true,
    "computer-setup-changed": true,
    "graphics-changed": true,
    "panel-permission-ask": true,
    "panel-screen-pick": true,
    "panel-permission-system": true,
    "panel-permission-failed": true,
    "panel-permissions-changed": true,
    "quit-ask": true,
    "question-ask": true,
    "cloud-state-changed": true,
} as const satisfies Record<string, true>;

export type ShellCall = keyof typeof SHELL_CALLS;
export type ShellSend = keyof typeof SHELL_SENDS;
export type ShellPush = keyof typeof SHELL_PUSHES;
/** what browser mode serves */
export type BrowserShellCall = { [K in ShellCall]: (typeof SHELL_CALLS)[K] extends { browser: true } ? K : never }[ShellCall];
export type BrowserShellSend = { [K in ShellSend]: (typeof SHELL_SENDS)[K] extends { browser: true } ? K : never }[ShellSend];

export interface ShellCallContract {
    // throws until the local daemon is verified: why it isn't, once known.
    // token is a secret the renderer needs: the shell is a PaperAPI host and
    // dials its daemon itself with this token, on loopback by port, or at a
    // URL where a host reaches it some other way (Paperboard web's relay)
    "crane-credentials": {
        args: void;
        answer: { port: number; token: string; computerId: string } | { url: string; token: string; computerId: string };
    };
    "computers-list": { args: void; answer: ComputerListResult };
    "computer-probe": { args: { host: string; port?: number | string }; answer: ComputerProbeResult };
    "computer-reach": { args: { id: string }; answer: ComputerReachResult };
    "computer-pair": {
        args: { host: string; port?: number | string; code: string };
        // the id of the computer it paired, and nothing more: the
        // pairing's token stays in main
        answer: PairingOutcome;
    };
    // whether to add the other computers too; null once nothing was added
    "computer-pair-answer": { args: { ask: string; yes: boolean }; answer: { id: string; notice?: string } | null };
    // whether other computers can already reach this one
    "computer-network": { args: void; answer: boolean };
    // every paired computer, and whether it knows this one yet
    "computer-pairing-states": { args: void; answer: PairingState[] };
    // the code another computer enters to be added; until is when it ends
    "computer-code-show": { args: void; answer: PairingCode };
    "computer-code-status": { args: void; answer: { waiting: boolean; paired: string | null } };
    "computer-code-hide": { args: void; answer: void };
    "computer-set-icon": { args: { id: string; icon: PaperSymbol | null }; answer: boolean };
    "computer-update": { args: { id: string; name: string }; answer: boolean };
    // untold: why a computer paired before Unity couldn't be told, so it still lets this one in;
    // unheard: the computers that stay and weren't told yet, which the removed one can still reach
    "computer-remove": { args: { id: string }; answer: { untold: string | null; unheard: string[] } };
    "discovery-list": { args: void; answer: DiscoveredComputer[] };
    // whether an SSH server answers for host (an address or ~/.ssh/config alias)
    "computer-ssh-check": { args: { host: string }; answer: { ssh: boolean } };
    // sets the computer up over SSH; progress comes as computer-setup-changed.
    // A new setup cancels the one before it.
    // answers with the setup as it stands, so what it pushed before the answer isn't missed
    "computer-setup-start": { args: { host: string; port: number }; answer: ComputerSetupState };
    // adds the other computers the setup asked about; leaving it is a no
    "computer-setup-answer": { args: { jobId: string }; answer: void };
    // the password is used for this setup alone, and never stored
    "computer-setup-sign-in": { args: { jobId: string; username: string; password: string }; answer: void };
    "computer-setup-cancel": { args: { jobId: string }; answer: void };
    "open-panel-folder": { args: { computerId: string; panelId?: string }; answer: { opened: boolean; error?: string } };
    // one file of an installed panel's manifest or store listing, in base64
    "panel-listing-file": { args: { computerId: string; panelId: string; path: string }; answer: string };
    "app-version": { args: void; answer: string };
    "launch-options": { args: void; answer: LaunchOptions };
    graphics: { args: void; answer: Graphics };
    // the language Paperboard shows: the one chosen in Settings, else the system's
    language: { args: void; answer: Language };
    // settings saved over the daemon still need main's side effects: why
    // Run on startup couldn't be applied, or null
    "app-settings-changed": { args: void; answer: string | null };
    // Report an Issue: the diagnostics it attaches (the computer looked at,
    // its panels, recent log lines), scrubbed, as the person sees them, with
    // an id for this gather
    "issue-details": { args: void; answer: { id: string; text: string } };
    // sends what the person typed, and the diagnostics gathered under
    // `detailsId` (null when they left them out), to Paperboard's issues
    // service (services/issues), with this app's version and system. The
    // diagnostics stay in main: a body over the browser-mode bridge's cap is
    // refused, and the id makes what's sent the very text that was shown.
    "issue-send": { args: { text: string; detailsId: string | null }; answer: void };
    "cloud:local": { args: void; answer: LocalCloudState };
    "cloud:config": { args: void; answer: CloudConfig };
    // `session` and `sessions` in an account are where it is signed in (names
    // and times) for the Devices list; the session token stays in main
    "cloud:state": { args: void; answer: ShellAccountState | null };
    "cloud:startSignIn": { args: { attemptId: string }; answer: CloudSignInStartResult };
    "cloud:cancelSignIn": { args: { attemptId: string }; answer: void };
    "cloud:pollSignIn": { args: { attemptId: string }; answer: CloudSignInPollResult };
    "cloud:signOut": { args: void; answer: void };
    "cloud:action": { args: CloudActionRequest; answer: CloudActionAnswer };

    "app-update-state": { args: void; answer: AppUpdateState };
    "update-queue": { args: void; answer: UpdateQueueState };
    "update-release": { args: { keys: string[] }; answer: void };
    "update-check": { args: void; answer: UpdateCheckOutcome };
    "open-update-download": { args: void; answer: void };
    // false when a page with unsaved work kept Paperboard open
    "quit-and-install": { args: void; answer: boolean };
    // the data folder, and whether Settings can move it
    "data-dir": { args: void; answer: DataDirState };
    // why the data can't go to `dir`, or null
    "data-dir-check": { args: { dir: string; migrate: boolean }; answer: string | null };
    // restarts into `dir`, moving the data there first when `migrate`; false
    // when a page with unsaved work kept Paperboard open
    "data-dir-change": { args: { dir: string; migrate: boolean }; answer: boolean };
    // the system's folder dialog over this window; null when it was closed
    "pick-folder": { args: { title: string; defaultPath?: string }; answer: string | null };
    "panel-file-export": { args: PanelFileTransferArgs; answer: PanelFileTransferResult };
    "panel-file-import": { args: PanelFileTransferArgs; answer: PanelFileTransferResult };
    "panel-loopback-redirect": { args: { requestId: string; redirectUri: unknown }; answer: PanelLoopbackRedirectResult };
    "panel-loopback-redirect-cancel": { args: { requestId: string }; answer: void };
    "backup-cloud-connect": {
        args: { kind: CloudKind; computerId: string; label: string } | { kind: CloudKind; computerId: string; locationId: string };
        answer: BackupLocation;
    };
    "backup-cloud-cancel": { args: void; answer: void };
    "panel-permission-answer": { args: { askId: string; answer: string | null }; answer: void };
    "panel-permissions-list": { args: void; answer: PanelPermissionEntry[] };
    "panel-permission-set": { args: { panelId: string; permission: PanelPermission; answer: PermissionAnswer }; answer: void };
    "open-system-privacy": { args: { permission: PanelPermission }; answer: void };
    "panels-unsaved": { args: { unsaved: boolean }; answer: void };
    "quit-answer": { args: { askId: string; answer: boolean }; answer: void };
    // false when the question is no longer asked in this window
    "question-take": { args: { askId: string }; answer: boolean };
    "question-answer": { args: { askId: string; answer: boolean }; answer: void };
}

export interface ShellSendContract {
    "quit-app": void;
    "renderer-log": { level: "error" | "warn" | "info"; message: string };
}

export interface ShellPushContract {
    "app-update-state": AppUpdateState;
    "update-queue": UpdateQueueState;
    "computers-changed": ComputerListResult;
    "discovery-changed": DiscoveredComputer[];
    "computer-setup-changed": ComputerSetupState;
    "graphics-changed": Graphics;
    "panel-permission-ask": PermissionAsk;
    "panel-screen-pick": ScreenPick;
    "panel-permission-system": SystemBlock;
    "panel-permission-failed": PermissionFailure;
    "panel-permissions-changed": void;
    "quit-ask": { askId: string };
    "question-ask": { askId: string; question: Question };
    "cloud-state-changed": ShellAccountState | null;
}

export type CallArgs<K extends ShellCall> = ShellCallContract[K]["args"];
export type CallAnswer<K extends ShellCall> = ShellCallContract[K]["answer"];
export type SendArgs<K extends ShellSend> = ShellSendContract[K];
export type PushPayload<K extends ShellPush> = ShellPushContract[K];
/** a call's args as a caller passes them: none, or the one value */
export type Given<T> = [T] extends [void] ? [] : [T];

export const isShellCall = (channel: unknown): channel is ShellCall => typeof channel === "string" && Object.hasOwn(SHELL_CALLS, channel);
export const isShellSend = (channel: unknown): channel is ShellSend => typeof channel === "string" && Object.hasOwn(SHELL_SENDS, channel);
export const isShellPush = (channel: unknown): channel is ShellPush => typeof channel === "string" && Object.hasOwn(SHELL_PUSHES, channel);

/** the calls and sends a host serves: every one in a window, the browser's in browser mode */
export function shellChannels(host: "window" | "browser"): { calls: ShellCall[]; sends: ShellSend[] } {
    const served = (definition: object) => host === "window" || "browser" in definition;
    return {
        calls: (Object.keys(SHELL_CALLS) as ShellCall[]).filter((channel) => served(SHELL_CALLS[channel])),
        sends: (Object.keys(SHELL_SENDS) as ShellSend[]).filter((channel) => served(SHELL_SENDS[channel])),
    };
}

/** The bridge the preload exposes, and browser mode stands in for: channels and values as they travel. */
export interface ShellWire {
    invoke(channel: string, args?: unknown): Promise<unknown>;
    send(channel: string, args?: unknown): void;
    /** the payload of each push on `channel`; returns what stops listening */
    on(channel: string, listener: (payload: unknown) => void): () => void;
    /** a wire a web page's own host gives it: the shell runs as in a
     * browser, its panels served where `panelFolder` says (or under the
     * page's origin) */
    browser?: boolean;
    /** where a browser host that serves panels elsewhere (Paperboard Cloud)
     * puts `computerId`'s copy of `panelId`: its folder's address, ending in
     * a slash */
    panelFolder?(computerId: string, panelId: string): string;
}
