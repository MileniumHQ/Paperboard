import {
    definePanelService,
    config,
    terminalApi,
    processApi,
    files,
    resolveOneShotShell,
    blocksApi,
    computersApi,
    sharedBy,
    type CallHandlers,
    type ContractContext,
    errorCode,
    errorMessage,
    problemsApi,
    SerialQueue,
    KeyedQueue,
} from "@mileniumhq/paperapi";
import * as fs from "node:fs";
import * as os from "node:os";
import { SCROLLBACK_CHARS, appendOutput, appendSize, parseScrollback, readWholeLines, scrollbackText, type Scrollback } from "./lib/scrollback";
import { PANEL_ID } from "./lib/panel";
import { runShellCommand } from "./lib/shellCommand";
import { writeTerminal } from "./lib/terminalWrite";
import { SavedCommands } from "./lib/savedCommands";
import type { CommandRun, SavedCommand } from "./lib/contract";
import { BlocksAnnouncer, commandPayload, exitPayload, finishedPayload, tabPayload, terminalBlocks } from "./blocks";
import { inOrder, LAST, ORDER, placeOf, sessionKey } from "./lib/placed";
import { findSession, readLayout, readSavedTabs, tabSessions } from "./lib/tabs";
import { terminalContract, type LiveSession, type SessionErrorKind, type SessionErrors, type SplitDirection, type TabLayout, type TerminalSession, type TerminalTab } from "./lib/contract";

type Ctx = ContractContext<typeof terminalContract>;

const SCROLLBACK_DIR = "terminal-scrollback";
const TABS_FILE = "tabs.json";

let tabs: TerminalTab[] = [];
let activeTabId = "";
let layout: TabLayout = "horizontal";
const live: Record<string, LiveSession> = {};
// counts commands, so a window can tell a new one from one it has seen
let commandSeq = 0;
let showTabRequest = { id: "", request: "" };
let tabsError = "";
// tab changes are saved one at a time, so a failed save undoes only its own
const tabsSaving = new SerialQueue();

const buffers = new Map<string, Scrollback>();
// sessions whose scrollback was last saved as plain text, before it kept
// the sizes it was printed at: that file goes once the new one is written
const legacyScrollback = new Set<string>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
// sessions whose saved scrollback could not be read: unreadable is not
// empty, so it is never written over (a new shell starts a new screen)
const unreadScrollback = new Set<string>();
const sessionErrors: SessionErrors = {};
// each heard session's listeners: a closed tab must detach them, not just
// hide behind the findSession() guard inside the callbacks
const sessionUnsubs = new Map<string, Array<() => void>>();

function scrollbackPath(id: string): string {
    return `${SCROLLBACK_DIR}/${id}.json`;
}

function legacyScrollbackPath(id: string): string {
    return `${SCROLLBACK_DIR}/${id}.log`;
}

/** the session's scrollback, made empty when it has none yet */
function scrollbackOf(id: string): Scrollback {
    let buffer = buffers.get(id);
    if (!buffer) buffers.set(id, (buffer = []));
    return buffer;
}

/** Says (or, with "", stops saying) what went wrong for a session; a change that changes nothing tells no one. */
function setSessionError(id: string, kind: SessionErrorKind, message: string) {
    if ((sessionErrors[id]?.[kind] ?? "") === message) return;
    if (message) {
        console.error(`[TerminalService] ${id}: ${message}`);
        (sessionErrors[id] ??= {})[kind] = message;
    } else {
        delete sessionErrors[id]![kind];
        if (Object.keys(sessionErrors[id]!).length === 0) delete sessionErrors[id];
    }
    serviceCtx?.setState({ sessionErrors: structuredClone(sessionErrors) });
}

function forgetSessionErrors(id: string) {
    unreadScrollback.delete(id);
    if (!sessionErrors[id]) return;
    delete sessionErrors[id];
    serviceCtx?.setState({ sessionErrors: structuredClone(sessionErrors) });
}

async function writeScrollback(id: string): Promise<void> {
    try {
        await files.write(scrollbackPath(id), JSON.stringify(buffers.get(id) ?? []), PANEL_ID);
        if (legacyScrollback.delete(id)) await files.delete(legacyScrollbackPath(id), PANEL_ID);
        if (buffers.has(id)) setSessionError(id, "scrollback", "");
    } catch (err) {
        if (buffers.has(id)) {
            setSessionError(id, "scrollback", `What this shell prints isn't being saved, so it won't come back after a restart: ${errorMessage(err)}`);
        }
    }
}

function schedulePersist(id: string) {
    if (unreadScrollback.has(id)) return;
    cancelPersistTimer(id);
    persistTimers.set(
        id,
        setTimeout(() => {
            persistTimers.delete(id);
            void writeScrollback(id);
        }, 500),
    );
}

/** Writes every scrollback still waiting on its timer: the shells outlive the service, and this is what they show next. */
async function flushScrollback(): Promise<void> {
    const waiting = [...persistTimers.keys()];
    for (const id of waiting) cancelPersistTimer(id);
    await Promise.all(waiting.map(writeScrollback));
}

// what every paired computer holds of this panel: the saved commands, and the tab bar's order
const shared = sharedBy(terminalContract);
// the id every paired computer knows this one by; known from onInit on
let ownComputer = "";
const ownKey = (session: string) => sessionKey(ownComputer, session);

// the Blocks panel's handle, and what it was last told changed
const blocks = blocksApi.panel(PANEL_ID);
// what fails with no command or button to show it on: the panel's problem, one per kind
const problem = (title: string, message: string) => problemsApi.report(PANEL_ID, { key: title, title, message });
const announcer = new BlocksAnnouncer(blocks, problem);

function publishTabs(ctx: Ctx) {
    ctx.setState({ tabs: structuredClone(tabs), activeTabId, showTab: { ...showTabRequest }, layout, tabsError });
    announcer.list("tabs", orderedTabs().map((t) => t.id));
    announcer.list("active-tab", [activeTabId]);
}

/**
 * Makes `change` to the tabs, saves them and shows the change, one change
 * at a time: no other change runs, saves or is shown between a change's
 * first step and its save. A change that throws, or a save that fails,
 * undoes the change and rejects with why, so nothing is shown that a restart
 * would lose; an unreadable tabs.json is never written over.
 */
function changeTabs(ctx: Ctx, change: () => void | Promise<void> = () => {}): Promise<void> {
    return tabsSaving.run(async () => {
        if (tabsError) throw new Error(tabsError);
        const before = structuredClone({ tabs, activeTabId, layout, showTabRequest });
        try {
            await change();
            await config.set({ tabs, activeTabId, layout }, PANEL_ID, TABS_FILE).catch((err) => {
                throw new Error(`Your tabs could not be saved: ${errorMessage(err)}`);
            });
        } catch (err) {
            ({ tabs, activeTabId, layout, showTabRequest } = before);
            throw err;
        }
        publishTabs(ctx);
    });
}

function cancelPersistTimer(id: string) {
    const timer = persistTimers.get(id);
    if (timer) clearTimeout(timer);
    persistTimers.delete(id);
}

function liveSession(id: string): LiveSession {
    return (live[id] ??= { program: "", cwd: "" });
}

function publishLive() {
    serviceCtx?.setState({ live: structuredClone(live) });
}

function subscribeSession(id: string) {
    if (sessionUnsubs.has(id)) return;
    // a listener that can't be made throws to whoever opened the session,
    // and nothing is marked as heard, so the next open tries again
    sessionUnsubs.set(id, [
        terminalApi.onData(id, (data) => {
            if (!findSession(tabs, id)) return;
            appendOutput(scrollbackOf(id), data);
            schedulePersist(id);
        }),
        terminalApi.onExit(id, (exitCode) => {
            // the program in front was the shell, and it is gone
            if (live[id]) {
                live[id].program = "";
                publishLive();
            }
            const owner = findSession(tabs, id);
            // a split's shell ending is not the tab's
            if (owner && owner.tab.id !== id) return;
            announcer.fire("terminal-exit", exitPayload(id, exitCode));
        }),
        terminalApi.onForeground(id, (program) => {
            if (!findSession(tabs, id)) return;
            liveSession(id).program = program;
            publishLive();
        }),
        terminalApi.onCwd(id, (cwd) => {
            const owner = findSession(tabs, id);
            if (!owner) return;
            liveSession(id).cwd = cwd;
            publishLive();
            // where the next shell for this session starts
            if (owner.session.cwd !== cwd && serviceCtx) {
                changeTabs(serviceCtx, () => {
                    const now = findSession(tabs, id);
                    if (now) now.session.cwd = cwd;
                }).then(
                    () => setSessionError(id, "folder", ""),
                    (err) => setSessionError(id, "folder", `${cwd} wasn't saved as this shell's folder, so its next shell may start somewhere else: ${errorMessage(err)}`),
                );
            }
        }),
        terminalApi.onCommand(id, (finished) => {
            const owner = findSession(tabs, id);
            if (!owner) return;
            liveSession(id).command = { line: finished.command, exitCode: finished.exitCode, seq: ++commandSeq };
            publishLive();
            announcer.fire("command-finished", commandPayload(owner.tab.id, finished));
        }),
    ]);
}

function unsubscribeSession(id: string) {
    // deallocated, not just guarded: the listeners are detached so a
    // reconnect storm or daemon echo can't wake a dead tab
    delete live[id];
    const unsubs = sessionUnsubs.get(id);
    sessionUnsubs.delete(id);
    for (const unsub of unsubs ?? []) {
        try {
            unsub();
        } catch (err) {
            // quiet: cleanup: the session is being dropped either way
            console.error(`[TerminalService] session unsubscribe failed for ${id}:`, err);
        }
    }
}

// a requested pty size is usable only when both dimensions are positive
// integers; anything else means "no size given", never a resize to 0
function isValidTerminalSize(cols: unknown, rows: unknown): boolean {
    return (
        typeof cols === "number" &&
        Number.isInteger(cols) &&
        cols > 0 &&
        typeof rows === "number" &&
        Number.isInteger(rows) &&
        rows > 0
    );
}

// throws with the daemon's reason when the session could not be probed or
// created: a shell that failed to start must reach the viewer, never pass as
// an empty scrollback, and a probe that failed is not a shell that is gone
// (taking it for one would wipe a live shell's scrollback). One session's
// probe and start run one at a time: a page opening a tab while a block
// types into it would otherwise both find no shell and both start one.
const sessionStarts = new KeyedQueue();
function ensureSession(id: string, cols?: number, rows?: number): Promise<void> {
    return sessionStarts.run(id, () => startSession(id, cols, rows));
}

async function startSession(id: string, cols?: number, rows?: number): Promise<void> {
    if (await terminalApi.exists(id)) {
        // an existing session keeps whatever size its pty was spawned or
        // last set to: a viewer returning with a different size (window
        // resized while away, fonts changed) would otherwise desync the
        // shell's line wrapping. Best-effort and loud — a failed resize
        // must not fail the open.
        if (isValidTerminalSize(cols, rows)) {
            try {
                await resizeSession(id, cols as number, rows as number);
                setSessionError(id, "size", "");
            } catch (err) {
                setSessionError(id, "size", `This screen's size didn't reach the shell, so long lines may wrap wrong: ${errorMessage(err)}`);
            }
        }
        return;
    }
    // a new shell starts a new screen: the saved scrollback belonged to the
    // shell that ended (Paperboard quit, or the shell exited), and keeping it
    // glued each new prompt onto the last line of the old one
    cancelPersistTimer(id);
    forgetSessionErrors(id);
    const session = findSession(tabs, id)?.session;
    // it starts where the last one was, unless that folder has gone since
    let cwd = session?.cwd;
    let notice = "";
    if (cwd && !isFolder(cwd)) {
        notice = `\x1b[2m${cwd} is gone, so this shell starts in the home folder.\x1b[0m\r\n`;
        cwd = undefined;
        session!.cwd = undefined;
    }
    // the daemon's own size when none is given, said here so the screen replays at it
    const size = isValidTerminalSize(cols, rows) ? { cols: cols as number, rows: rows as number } : { cols: 80, rows: 24 };
    const screen: Scrollback = [{ ...size, text: notice }];
    buffers.set(id, screen);
    await files.write(scrollbackPath(id), JSON.stringify(screen), PANEL_ID);
    if (legacyScrollback.delete(id)) await files.delete(legacyScrollbackPath(id), PANEL_ID);
    await terminalApi.create(id, { ...size, cwd, shell: session?.shell });
}

/**
 * Sets a shell's screen size, and notes it in its scrollback: what the shell
 * prints next was printed at it. The daemon answers the resize after the
 * output it sent before it, so the size lands between the two.
 */
async function resizeSession(id: string, cols: number, rows: number): Promise<void> {
    await terminalApi.resize(id, cols, rows);
    if (!findSession(tabs, id)) return;
    appendSize(scrollbackOf(id), cols, rows);
    schedulePersist(id);
}

/** Where tabs.json is on this computer, said whole so a person can find it. */
async function tabsFileWhere(): Promise<string> {
    try {
        return await files.getPath(TABS_FILE, PANEL_ID);
    } catch (err) {
        return `${TABS_FILE} (in Terminal's folder of Paperboard's data; its full path couldn't be found: ${errorMessage(err)})`;
    }
}

function isFolder(folder: string): boolean {
    try {
        return fs.statSync(folder).isDirectory();
    } catch (err) {
        console.debug(`[TerminalService] ${folder} is not an open folder:`, err);
        return false;
    }
}

// a folder a caller asked for, refused before any tab opens
function requireStart(start: { cwd?: string; shell?: string }): { cwd?: string; shell?: string } {
    const cwd = (start.cwd || "").trim() || undefined;
    const shell = (start.shell || "").trim() || undefined;
    if (cwd && !isFolder(cwd)) throw new Error(`${cwd} is not a folder on this computer`);
    return { cwd, shell };
}

// create-tab starts its shell ahead of any viewer; a shell that cannot
// start must not lose the tab. The state says why until a shell starts for
// it: opening the tab (open-tab) or writing to it tries again.
async function tryEnsureSession(id: string): Promise<void> {
    try {
        await ensureSession(id);
    } catch (err) {
        setSessionError(id, "start", `This shell didn't start; opening its tab tries again: ${errorMessage(err)}`);
    }
}

function resolveTabId(input?: string): string {
    const clean = (input || "").trim();
    if (!clean) {
        throw new Error("Terminal tab id required");
    }
    const tab = tabs.find((t) => t.id === clean);
    if (tab) return tab.id;
    // an unknown/renamed id must REFUSE, never fall back to another
    // session: keystrokes silently landing in the wrong shell is the
    // worst kind of silent success for a terminal
    throw new Error(`Unknown terminal tab: ${clean}`);
}

// keystrokes must never vanish: a session that could not be created, or a
// write the daemon refused, fails the block
async function writeToTerminal(tabId: string | undefined, text: string | undefined): Promise<void> {
    const id = resolveTabId(tabId);
    try {
        await ensureSession(id);
    } catch (err) {
        throw new Error(`Terminal session "${id}" could not be created; keystrokes were not sent: ${errorMessage(err)}`);
    }
    await writeTerminal(terminalApi, id, text || "");
}

const SAVED_COMMANDS_FILE = "saved-commands.json";
/** TODO(remove after v0.6): the ids in saved-commands.json's copy of the shared list */
const COPIED_COMMANDS_FILE = "saved-commands-copied.json";

// publishes into whichever service context is live; null until onInit
let serviceCtx: Ctx | null = null;

const savedCommands = new SavedCommands({
    list: shared.fields.commands,
    listReady: () => shared.ready(),
    load: () => config.get(PANEL_ID, SAVED_COMMANDS_FILE),
    save: async (doc) => {
        await config.set(doc, PANEL_ID, SAVED_COMMANDS_FILE);
    },
    // a file that exists but has no list is refused by what reads it, not read as none
    loadCopied: async () => {
        const saved = await config.get<unknown>(PANEL_ID, COPIED_COMMANDS_FILE);
        if (saved === null || saved === undefined) return null;
        return typeof saved === "object" && !Array.isArray(saved) && "ids" in saved ? saved.ids : saved;
    },
    saveCopied: async (ids) => {
        await config.set({ ids }, PANEL_ID, COPIED_COMMANDS_FILE);
    },
    // user-saved text through the platform one-shot shell, argv form: the
    // command is one argument, never spliced into another shell string
    start: async (procId, command) => {
        const shell = resolveOneShotShell();
        const res = await processApi.start({ id: procId, command: shell.command, args: [...shell.baseArgs, command] });
        if (!res?.success) throw new Error("the daemon did not start the process");
    },
    onExit: (procId, callback) => processApi.onExit(procId, callback),
    onOutput: (procId, callback) => processApi.onData(procId, callback),
    kill: (procId) => processApi.kill(procId),
    exists: (procId) => processApi.exists(procId),
    publish: (view) => {
        serviceCtx?.setState(view);
        announcer.list("saved-commands", view.savedCommands.map((c) => c.id));
    },
    onFinished: (command, outcome) => announcer.fire("saved-command-finished", finishedPayload(command, outcome)),
    problem,
});

// the daemon stops this service with SIGTERM: the runs it started are its to
// end, not to leave running unwatched with their deadline lost, and what the
// shells printed last is written before it goes
for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
        void Promise.allSettled([savedCommands.dispose(), flushScrollback()]).then(() => process.exit(0));
    });
}

// What the blocks and the panel's page both do: one implementation each.

function liveCtx(): Ctx {
    if (!serviceCtx) throw new Error("The terminal service is still starting");
    return serviceCtx;
}

function newSessionId(prefix: string): string {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
}

/**
 * Opens a tab; its shell starts in the folder and with the shell given, or
 * the defaults. `besides` is a session whose folder the new shell starts in
 * (a new tab from the panel opens where you are): a folder that has gone
 * since is said in the new terminal, not refused.
 */
async function createTab(ctx: Ctx, label?: string, start: { cwd?: string; shell?: string; besides?: string } = {}): Promise<string> {
    // no shell starts for a tab that could not be saved
    if (tabsError) throw new Error(tabsError);
    const asked = requireStart(start);
    const shell = asked.shell;
    let cwd = asked.cwd;
    if (!cwd && start.besides) {
        const beside = findSession(tabs, start.besides);
        if (!beside) throw new Error(`Unknown terminal tab "${start.besides}"`);
        cwd = live[beside.session.id]?.cwd || beside.session.cwd;
    }
    const id = newSessionId("tab");
    const chosen = (label || "").trim();
    let name = "";
    let started = false;
    try {
        await changeTabs(ctx, async () => {
            name = chosen || `Tab ${tabs.length + 1}`;
            const tab: TerminalTab = { id, label: name };
            if (chosen) tab.named = true;
            if (cwd) tab.cwd = cwd;
            if (shell) tab.shell = shell;
            tabs.push(tab);
            activeTabId = id;
            // heard from its first prompt on
            subscribeSession(id);
            // a shell asked for by name must start, or the tab isn't opened:
            // the daemon says why (one this computer doesn't have)
            if (shell) await ensureSession(id);
            else await tryEnsureSession(id);
            started = true;
        });
    } catch (err) {
        // a tab that was not saved is not opened: its shell goes with it
        if (started) await endSession(id);
        else await dropSession(id);
        throw err;
    }
    // the tab is open either way
    rememberTab(id).catch((err) => problem("The last tab wasn't remembered", `The next window may open on another tab: ${errorMessage(err)}`));
    announcer.fire("tab-opened", tabPayload({ id, label: name }));
    return id;
}

/** Opens a second shell beside the tab's, in the folder the first is in. */
async function splitTab(ctx: Ctx, tabId: string | undefined, direction: SplitDirection): Promise<string> {
    if (direction !== "right" && direction !== "down") throw new Error("A tab splits right or down");
    const id = newSessionId("pane");
    let made = false;
    try {
        await changeTabs(ctx, async () => {
            // the tab as it is now, after the changes queued before this one
            const tab = tabs.find((t) => t.id === resolveTabId(tabId))!;
            if (tab.split) throw new Error(`${tab.label} is split already`);
            const session: TerminalSession = { id };
            const cwd = live[tab.id]?.cwd || tab.cwd;
            if (cwd) session.cwd = cwd;
            if (tab.shell) session.shell = tab.shell;
            tab.split = { direction, session };
            made = true;
            subscribeSession(id);
            await tryEnsureSession(id);
        });
    } catch (err) {
        // a split that was not saved is not opened: its shell goes with it
        if (made) await endSession(id);
        throw err;
    }
    return id;
}

/** Ends the tab's second shell, and the tab is one shell again. */
async function unsplitTab(ctx: Ctx, tabId: string | undefined): Promise<void> {
    const tab = tabs.find((t) => t.id === resolveTabId(tabId))!;
    if (!tab.split) throw new Error(`${tab.label} is not split`);
    const id = tab.split.session.id;
    // a shell that would not stop keeps its pane, so it stays reachable
    await terminalApi.destroy(id);
    // a split that was not saved stays, and opening it starts a new shell
    await changeTabs(ctx, () => {
        const owner = tabs.find((t) => t.id === tab.id);
        if (owner) owner.split = undefined;
    });
    await dropSession(id);
}

/** Forgets a session whose shell is gone: its listeners, output and saved scrollback. */
async function dropSession(id: string): Promise<void> {
    buffers.delete(id);
    legacyScrollback.delete(id);
    // teardown: detach listeners and drop the subscription id, then
    // cancel the pending debounce so no write fires for a dead session
    unsubscribeSession(id);
    cancelPersistTimer(id);
    forgetSessionErrors(id);
    await files.delete(scrollbackPath(id), PANEL_ID);
    await files.delete(legacyScrollbackPath(id), PANEL_ID);
}

/** Ends a shell that was started for a tab or split that could not be saved. */
async function endSession(id: string): Promise<void> {
    // the caller reports the failed save; a shell left running after it is a problem of its own
    await terminalApi.destroy(id).catch((err) => problem("A shell that couldn't be saved is still running", `${id}: ${errorMessage(err)}`));
    await dropSession(id);
}

async function setLayout(ctx: Ctx, next: unknown): Promise<void> {
    if (next !== "horizontal" && next !== "vertical") throw new Error("Tabs are laid out horizontal or vertical");
    await changeTabs(ctx, () => {
        layout = next;
    });
}

async function renameTab(ctx: Ctx, id: string | undefined, label: string | undefined): Promise<void> {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) throw new Error(`Unknown terminal tab "${id}"`);
    const name = (label || "").trim();
    if (!name) throw new Error("Label is required");
    await changeTabs(ctx, () => {
        const now = tabs.find((t) => t.id === tab.id);
        if (!now) return;
        now.label = name;
        now.named = true;
    });
}

async function closeTab(ctx: Ctx, input: string | undefined): Promise<void> {
    const id = (input || "").trim();
    const closing = tabs.find((t) => t.id === id);
    if (!closing) throw new Error(`Unknown terminal tab "${input}"`);
    // a shell that would not stop keeps its tab, so it stays reachable
    for (const session of tabSessions(closing)) await terminalApi.destroy(session.id);
    // a close that was not saved keeps the tab, and opening it starts a new shell
    await changeTabs(ctx, () => {
        tabs = tabs.filter((t) => t.id !== id);
        if (activeTabId === id) activeTabId = tabs[0]?.id || "";
    });
    for (const session of tabSessions(closing)) await dropSession(session.id);
    // the other computers can't tell a closed tab in the order from one they haven't heard of
    const order = shared.fields.tabOrder.get(ORDER) ?? [];
    if (order.includes(ownKey(id))) {
        shared.fields.tabOrder
            .set(ORDER, order.filter((key) => key !== ownKey(id)))
            .catch((err) => problem("A closed tab is still in the tab order", `Moving a tab to a position with a block may be off by one: ${errorMessage(err)}`));
    }
    announcer.fire("tab-closed", tabPayload(closing));
}

/** Moves a tab to a place in the tab bar, 1 being the first: every computer's tabs are in it. */
async function moveTab(tabId: string | undefined, position: number): Promise<void> {
    const key = ownKey(resolveTabId(tabId));
    if (!Number.isInteger(position) || position < 1) throw new Error("Position must be a whole number of at least 1");
    const order = await tabBar();
    if (position > order.length) {
        throw new Error(`Position ${position} is past the last tab; there ${order.length === 1 ? "is 1 tab" : `are ${order.length} tabs`}`);
    }
    const moved = order.filter((other) => other !== key);
    moved.splice(position - 1, 0, key);
    await shared.fields.tabOrder.set(ORDER, moved);
}

/** The whole tab bar as this computer knows it: what the shared order names of the computers still paired, and its own tabs. */
async function tabBar(): Promise<string[]> {
    const computers = new Set((await computersApi.list()).map((computer) => computer.id));
    const order = shared.fields.tabOrder.get(ORDER) ?? [];
    const own = tabs.map((tab) => ownKey(tab.id));
    const others = order.filter((key) => placeOf(key).computer !== ownComputer && computers.has(placeOf(key).computer));
    return inOrder([...others, ...own], order);
}

/** this computer's tabs, in tab-bar order */
function orderedTabs(): TerminalTab[] {
    const byKey = new Map(tabs.map((tab) => [ownKey(tab.id), tab]));
    return inOrder([...byKey.keys()], shared.fields.tabOrder.get(ORDER) ?? []).map((key) => byKey.get(key)!);
}

/** The next window opens on this tab, on every computer. */
async function rememberTab(id: string): Promise<void> {
    await shared.fields.lastTab.set(LAST, ownKey(id)).catch((err) => {
        // TODO(remove after v0.6): a Paperboard Server from before anything was shared has nowhere to remember it
        if (errorCode(err) !== "NOT_FOUND") throw err;
    });
}

/** This computer's tab last shown. */
function activeTab(): string {
    if (!tabs.some((t) => t.id === activeTabId)) throw new Error("No terminal tab is open");
    return activeTabId;
}

/** Switches every open window to the tab, and makes it the one a new window opens on. */
async function showTab(ctx: Ctx, tabId: string | undefined): Promise<void> {
    const id = resolveTabId(tabId);
    await changeTabs(ctx, () => {
        activeTabId = id;
        showTabRequest = { id, request: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}` };
    });
    await rememberTab(id);
}

/** The tab's last whole lines, 1 to 1000 of them (100 when not given). */
function readOutput(tabId: string | undefined, lines?: number): string {
    return readWholeLines(scrollbackText(buffers.get(resolveTabId(tabId)) ?? []), lines);
}

function tabLabel(id: string): string {
    const known = resolveTabId(id);
    return tabs.find((t) => t.id === known)!.label;
}

function savedCommand(id: string): SavedCommand {
    const command = savedCommands.view().savedCommands.find((c) => c.id === id);
    if (!command) throw new Error(`No saved command "${id}"; it may have been removed`);
    return command;
}

// what the panel's own page asks the service; the same things a person
// automates are blocks (blocks.ts)
const calls: CallHandlers<typeof terminalContract> = {
    createTab: (input, ctx) => createTab(ctx, input.label, { cwd: input.cwd, shell: input.shell, besides: input.besides }),
    splitTab: (input, ctx) => splitTab(ctx, input.id, input.direction),
    unsplitTab: (input, ctx) => unsplitTab(ctx, input.id),
    setTabLayout: (input, ctx) => setLayout(ctx, input.layout),
    openTab: async (input) => {
        const id = input.id.trim();
        if (!findSession(tabs, id)) throw new Error(`Unknown terminal tab "${input.id}"`);
        await ensureSession(id, input.cols, input.rows);
        subscribeSession(id);
        return buffers.get(id) ?? [];
    },
    resizeTab: async (input) => {
        const id = input.id.trim();
        if (!findSession(tabs, id)) throw new Error(`Unknown terminal tab "${input.id}"`);
        if (!isValidTerminalSize(input.cols, input.rows)) throw new Error(`${input.cols}x${input.rows} isn't a screen size`);
        await resizeSession(id, input.cols, input.rows);
    },
    renameTab: (input, ctx) => renameTab(ctx, input.id, input.label),
    closeTab: (input, ctx) => closeTab(ctx, input.id),
    touchTab: async (input, ctx) => {
        const id = input.id.trim();
        if (!tabs.some((t) => t.id === id)) return false;
        await changeTabs(ctx, () => {
            activeTabId = id;
        });
        await rememberTab(id);
        return true;
    },
    saveCommand: (input) => savedCommands.add(input.label, input.command),
    removeSavedCommand: (input) => savedCommands.remove(input.id),
    reloadSavedCommands: () => savedCommands.reload(),
    runSavedCommand: (input) => savedCommands.run(input.id),
};

export default definePanelService({
    contract: terminalContract,
    // Home's gallery: the "Command" dropdown of the Pinned command widget
    widgetChoices: {
        "pinned-command": {
            command: () => savedCommands.choices(),
        },
    },
    calls,
    async onInit(ctx: Ctx) {
        serviceCtx = ctx;
        ownComputer = await computersApi.list().then(
            (list) => list.find((computer) => computer.isThis)!.id,
            (err) => {
                // TODO(remove after v0.6): a Paperboard Server from before computers were listed gets this panel first, and it knows no other name
                if (errorCode(err) === "NOT_FOUND") return "local";
                throw err;
            },
        );
        await savedCommands.init();
        shared.subscribe(() => {
            savedCommands.listChanged();
            announcer.list("tabs", orderedTabs().map((t) => t.id));
        });

        try {
            const saved = await config.get<any>(PANEL_ID, TABS_FILE);
            tabs = readSavedTabs(saved?.tabs);
            layout = readLayout(saved?.layout);
            if (typeof saved?.activeTabId === "string") {
                activeTabId = saved.activeTabId;
            }
        } catch (err) {
            // unreadable is not empty: no tab opens over it, and nothing writes over it
            tabsError = `${await tabsFileWhere()} could not be read (${errorMessage(err)}), so Terminal won't open a tab over it. Repair or move that file, then restart Paperboard.`;
            console.error("[TerminalService] Failed to load tabs:", err);
        }

        for (const session of tabs.flatMap(tabSessions)) {
            try {
                const saved = await files.read(scrollbackPath(session.id), PANEL_ID);
                if (saved) {
                    buffers.set(session.id, parseScrollback(saved));
                } else {
                    // saved as plain text, before the scrollback kept its sizes: replayed at the screen's
                    const legacy = await files.read(legacyScrollbackPath(session.id), PANEL_ID);
                    if (legacy) {
                        buffers.set(session.id, [{ text: legacy.slice(-SCROLLBACK_CHARS) }]);
                        legacyScrollback.add(session.id);
                    }
                }
            } catch (err) {
                unreadScrollback.add(session.id);
                setSessionError(session.id, "scrollback", `This shell's earlier output couldn't be read, so it isn't shown, and what it prints now isn't saved over it: ${errorMessage(err)}`);
            }
            subscribeSession(session.id);
        }

        if (tabs.length === 0 && !tabsError) {
            // a first tab that could not be saved is not opened; the page
            // opens one when it finds none, and says why that fails
            await changeTabs(ctx, () => {
                tabs.push({ id: "tab1", label: "Tab 1" });
                activeTabId = "tab1";
            }).then(
                () => subscribeSession("tab1"),
                (err) => console.error("[TerminalService] the first tab was not saved:", err),
            );
        } else if (tabs.length > 0 && !tabs.some((t) => t.id === activeTabId)) {
            activeTabId = tabs[0].id;
        }
        // No shell is started here: a tab's shell starts when the tab is
        // opened or written to. Shells still running from before this service
        // started are heard through the subscriptions above.

        await announcer.register(
            terminalBlocks({
                tabs: () => orderedTabs().map((t) => t.id),
                tabLabel,
                activeTab,
                showTab: (id) => showTab(liveCtx(), id),
                moveTab,
                createTab: (label, folder) => createTab(liveCtx(), label, { cwd: folder }),
                tabProgram: (id) => live[resolveTabId(id)]?.program ?? "",
                tabFolder: (id) => {
                    const tab = tabs.find((t) => t.id === resolveTabId(id))!;
                    return live[tab.id]?.cwd || tab.cwd || "";
                },
                tabSplit: (id) => Boolean(tabs.find((t) => t.id === resolveTabId(id))!.split),
                splitTab: async (id, direction) => void (await splitTab(liveCtx(), id, direction)),
                unsplitTab: (id) => unsplitTab(liveCtx(), id),
                renameTab: (id, label) => renameTab(liveCtx(), id, label),
                closeTab: (id) => closeTab(liveCtx(), id),
                write: writeToTerminal,
                readOutput,
                runShellCommand: (command) => runShellCommand(command),
                savedCommands: () => savedCommands.view().savedCommands.map((c) => c.id),
                savedCommand,
                savedCommandRunning: (id) => savedCommands.view().commandRuns[savedCommand(id).id]?.state === "running",
                savedCommandRun: (id) => savedCommands.view().commandRuns[savedCommand(id).id],
                saveCommand: (label, command) => savedCommands.add(label, command),
                removeSavedCommand: (id) => savedCommands.remove(id),
                runSavedCommand: async (id) => void (await savedCommands.run(id)),
                stopSavedCommand: (id) => savedCommands.stop(id),
            }),
            { tabs: orderedTabs().map((t) => t.id), "active-tab": [activeTabId], "saved-commands": savedCommands.view().savedCommands.map((c) => c.id) },
        );
        publishTabs(ctx);
        // the service runs where the shells do, started by the same daemon: its home is theirs
        ctx.setState({ sessionErrors: structuredClone(sessionErrors), home: os.homedir() });
        console.log(`[TerminalService] Ready with ${tabs.length} persistent session(s).`);
    },
});
