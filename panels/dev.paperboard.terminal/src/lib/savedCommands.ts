import { errorCode, errorMessage, SerialQueue } from "@mileniumhq/paperapi";
// Saved commands: short shell commands the user keeps in the Terminal panel
// and runs from Home's "Pinned command" widget. The list is shared: every
// paired computer has the same one (the contract's shared commands). The
// service owns the runs on its own computer and their file; the widget only asks. A run's outcome is what the
// daemon reported when the child exited, never what we expected.
//
// Bounded: at most MAX_SAVED_COMMANDS commands, MAX_CONCURRENT_RUNS children
// at once, one run per command, and every run is killed after RUN_TIMEOUT_MS.
//
// A child belongs to the daemon and outlives this service, so the service
// records each accepted run in its file. A service that stops cleanly kills
// its runs (dispose); one that restarts after a crash finds the records and
// takes the runs back with the deadline they had left (init).
import type { CommandRun, SavedCommand, SharedCommand } from "./contract";
import { outputTail } from "./shellCommand";
import { t } from "../lang";

export const MAX_SAVED_COMMANDS = 32;
export const MAX_COMMAND_LENGTH = 4096;
export const MAX_LABEL_LENGTH = 48;
const MAX_CONCURRENT_RUNS = 4;
const RUN_TIMEOUT_MS = 10 * 60_000;
/** After a kill, how long to wait for the exit before giving up on the run. */
const EXIT_GRACE_MS = 30_000;
const SAVED_COMMANDS_VERSION = 1;
/** How much of a run's output is held while it runs; its last lines are kept with the outcome. */
const OUTPUT_BUFFER_CHARS = 8_000;

/** A child the daemon accepted and this service has not yet seen exit. */
interface RunningRecord {
    commandId: string;
    procId: string;
    startedAt: number;
}

export interface SavedCommandsDoc {
    version: number;
    /**
     * TODO(remove after v0.6): the list, for a Terminal from before it was
     * shared, which can't read the file without it. Without `shared`, it's
     * that Terminal's list, and is moved into the shared one once.
     */
    commands: SavedCommand[];
    /** TODO(remove after v0.6): `commands` is a copy of the shared list */
    shared?: true;
    /** Finished runs only; a run still going is in `running`. */
    lastRuns: Record<string, CommandRun>;
    /** Runs in flight, so a restarted service can take them back. */
    running: RunningRecord[];
}

export interface SavedCommandsView {
    savedCommands: SavedCommand[];
    commandRuns: Record<string, CommandRun>;
    /** Set when the saved list could not be read; the list is then unknown, not empty. */
    savedCommandsError: string;
}

/** The shared list (a SharedField): by id, each with its place in the order. */
export interface CommandList {
    all(): Readonly<Record<string, SharedCommand>>;
    set(id: string, command: SharedCommand): Promise<void>;
    delete(id: string): Promise<void>;
}

export interface SavedCommandsDeps {
    list: CommandList;
    /** once the shared list is read */
    listReady(): Promise<void>;
    load(): Promise<unknown>;
    save(doc: SavedCommandsDoc): Promise<void>;
    /**
     * TODO(remove after v0.6): the ids of the copy last written ({ ids }), kept
     * where a Terminal from before the list was shared doesn't write; null
     * before one was
     */
    loadCopied(): Promise<unknown>;
    saveCopied(ids: string[]): Promise<void>;
    /** Resolves once the daemon accepted the spawn; rejects if it refused. */
    start(procId: string, command: string): Promise<void>;
    onExit(procId: string, callback: (exitCode?: number) => void): () => void;
    /** What the child prints, stdout and stderr together. */
    onOutput(procId: string, callback: (data: string) => void): () => void;
    kill(procId: string): Promise<void>;
    /** Whether the daemon still has this child. */
    exists(procId: string): Promise<boolean>;
    publish(view: SavedCommandsView): void;
    /** Something failed that no command or button can show (a run left over from before a restart that wouldn't stop): told to the person, one problem per `key`. */
    problem(key: string, title: string, message: string): void;
    /** A run of a command that is still saved ended: its outcome, as the view now shows it. */
    onFinished?(command: SavedCommand, outcome: Exclude<CommandRun, { state: "running" }>): void;
    now?: () => number;
    newId?: () => string;
    timeoutMs?: number;
    graceMs?: number;
}

const ID_PATTERN = /^cmd_[a-z0-9]{1,32}$/;
const PROC_ID_PATTERN = /^pinned_cmd_[a-z0-9]{1,32}_[a-z0-9]{1,16}$/;

function randomId(): string {
    return `cmd_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function isFinishedRun(raw: unknown): raw is CommandRun {
    if (!raw || typeof raw !== "object") return false;
    const run = raw as Record<string, unknown>;
    if (typeof run.startedAt !== "number" || typeof run.endedAt !== "number") return false;
    if (run.output !== undefined && typeof run.output !== "string") return false;
    if (run.state === "exited") return typeof run.exitCode === "number";
    if (run.state === "timed-out" || run.state === "stopped") return true;
    if (run.state === "failed") return typeof run.error === "string";
    return false;
}

/** Where a command added now goes: after every other. */
function nextPlace(list: Readonly<Record<string, SharedCommand>>): number {
    return Math.max(0, ...Object.values(list).map(({ place }) => place)) + 1;
}

/** Normalises a user's label and command, or throws saying what is wrong. */
function validateSavedCommand(label: unknown, command: unknown): { label: string; command: string } {
    if (typeof command !== "string" || !command.trim()) throw new Error(t("savedCommandErrors.commandRequired"));
    if (command.length > MAX_COMMAND_LENGTH) {
        throw new Error(t("savedCommandErrors.commandTooLong", { max: MAX_COMMAND_LENGTH }));
    }
    if (/[\0]/.test(command)) throw new Error(t("savedCommandErrors.commandNul"));
    const cleanCommand = command.trim();
    const rawLabel = typeof label === "string" ? label.trim() : "";
    if (/[\0]/.test(rawLabel)) throw new Error(t("savedCommandErrors.nameNul"));
    if (/[\x00-\x1f\x7f]/.test(rawLabel)) throw new Error(t("savedCommandErrors.nameControl"));
    const fallbackLabel = cleanCommand.split("\n")[0].replace(/[\x00-\x1f\x7f]+/g, " ").trim() || t("savedCommandErrors.fallbackName");
    const cleanLabel = rawLabel || fallbackLabel;
    if (cleanLabel.length > MAX_LABEL_LENGTH && rawLabel) {
        throw new Error(t("savedCommandErrors.nameTooLong", { max: MAX_LABEL_LENGTH }));
    }
    return { label: cleanLabel.slice(0, MAX_LABEL_LENGTH), command: cleanCommand };
}

/** Parses the stored document; throws when it is not one we wrote (never read as empty). */
function parseSavedCommandsDoc(raw: unknown): SavedCommandsDoc {
    if (raw === null || raw === undefined) return { version: SAVED_COMMANDS_VERSION, commands: [], lastRuns: {}, running: [] };
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(t("savedCommandErrors.fileNotObject"));
    const doc = raw as Record<string, unknown>;
    if (Object.keys(doc).length === 0) return { version: SAVED_COMMANDS_VERSION, commands: [], lastRuns: {}, running: [] };
    if (doc.version !== SAVED_COMMANDS_VERSION) {
        throw new Error(t("savedCommandErrors.fileVersion", { version: String(doc.version), expected: String(SAVED_COMMANDS_VERSION) }));
    }
    if (doc.commands !== undefined && !Array.isArray(doc.commands)) throw new Error(t("savedCommandErrors.fileNoList"));
    const commands: SavedCommand[] = [];
    for (const entry of (doc.commands ?? []).slice(0, MAX_SAVED_COMMANDS)) {
        const c = entry as Record<string, unknown> | null;
        if (!c || typeof c.id !== "string" || !ID_PATTERN.test(c.id)) {
            throw new Error(t("savedCommandErrors.fileBadId"));
        }
        const valid = validateSavedCommand(c.label, c.command);
        commands.push({ id: c.id, ...valid });
    }
    const lastRuns: Record<string, CommandRun> = {};
    const rawRuns = doc.lastRuns && typeof doc.lastRuns === "object" ? (doc.lastRuns as Record<string, unknown>) : {};
    for (const [id, run] of Object.entries(rawRuns)) {
        if (ID_PATTERN.test(id) && isFinishedRun(run)) lastRuns[id] = run;
    }
    const running: RunningRecord[] = [];
    if (doc.running !== undefined) {
        if (!Array.isArray(doc.running)) throw new Error(t("savedCommandErrors.fileBadRunList"));
        for (const entry of doc.running.slice(0, MAX_CONCURRENT_RUNS)) {
            const rec = entry as Record<string, unknown> | null;
            if (
                !rec ||
                typeof rec.commandId !== "string" || !ID_PATTERN.test(rec.commandId) ||
                typeof rec.procId !== "string" || !PROC_ID_PATTERN.test(rec.procId) ||
                typeof rec.startedAt !== "number"
            ) {
                throw new Error(t("savedCommandErrors.fileBadRun"));
            }
            running.push({ commandId: rec.commandId, procId: rec.procId, startedAt: rec.startedAt });
        }
    }
    return { version: SAVED_COMMANDS_VERSION, commands, ...(doc.shared === true ? { shared: true as const } : {}), lastRuns, running };
}

interface LiveRun {
    commandId: string;
    procId: string;
    startedAt: number;
    /** The daemon accepted the spawn: from here the run is in the file. */
    accepted: boolean;
    offExit: () => void;
    offOutput: () => void;
    /** The latest of what it printed, bounded. */
    output: string;
    timeout?: ReturnType<typeof setTimeout>;
    grace?: ReturnType<typeof setTimeout>;
    timedOut: boolean;
    /** Asked to stop (stop()); its exit reads as stopped, not as an exit code. */
    stopping: boolean;
    settled: boolean;
    /** Called once, when the run settles: how stop() waits for the end. */
    onSettled?: () => void;
}

export class SavedCommands {
    private runs: Record<string, CommandRun> = {};
    private live = new Map<string, LiveRun>();
    private loadError = "";
    private loaded = false;
    /** TODO(remove after v0.6): the list as the file has it, where a Paperboard Server from before anything was shared can't move it */
    private unshared: SavedCommand[] | null = null;
    /** TODO(remove after v0.6): the list the file has a copy of, for a Terminal from before it was shared */
    private copied = "";
    /** TODO(remove after v0.6): the ids saved beside it, as saved last by this service */
    private copiedIds = "";
    private readonly transactions = new SerialQueue();
    private readonly now: () => number;
    private readonly newId: () => string;
    private readonly timeoutMs: number;
    private readonly graceMs: number;

    constructor(private readonly deps: SavedCommandsDeps) {
        this.now = deps.now ?? Date.now;
        this.newId = deps.newId ?? randomId;
        this.timeoutMs = deps.timeoutMs ?? RUN_TIMEOUT_MS;
        this.graceMs = deps.graceMs ?? EXIT_GRACE_MS;
    }

    /** the shared list in its order; unknown while it couldn't be read */
    private get commands(): SavedCommand[] {
        if (!this.loaded) return [];
        if (this.unshared) return this.unshared;
        return Object.entries(this.deps.list.all())
            .sort(([a, one], [b, two]) => one.place - two.place || (a < b ? -1 : 1))
            .map(([id, { label, command }]) => ({ id, label, command }));
    }

    /** The shared list changed, here or on another computer. */
    listChanged(): void {
        if (!this.loaded) return;
        this.publish();
        this.keepCopy();
    }

    async init(): Promise<void> {
        await this.read().catch(() => undefined); // quiet: read() keeps why in loadError, which the view and every refused call say
        this.publish();
    }

    /**
     * Reads the saved list again after it couldn't be read: the error clears and the new state is announced, or the error stays
     * and this throws why. Nothing to do once it has been read.
     */
    async reload(): Promise<void> {
        if (this.loaded) return;
        try {
            await this.read();
        } finally {
            this.publish();
        }
    }

    private async read(): Promise<void> {
        let running: RunningRecord[];
        try {
            const doc = parseSavedCommandsDoc(await this.deps.load());
            this.unshared = await this.deps.listReady().then(
                () => null,
                (err) => {
                    if (errorCode(err) !== "NOT_FOUND") throw err;
                    return doc.commands;
                },
            );
            // TODO(remove after v0.6): the list a Terminal from before it was shared kept
            if (!this.unshared && !doc.shared) await this.moveIn(doc.commands);
            this.copied = doc.shared ? JSON.stringify(doc.commands) : "";
            this.runs = doc.lastRuns;
            this.loadError = "";
            this.loaded = true;
            running = doc.running;
        } catch (err) {
            // unreadable is not empty: keep nothing, refuse to write over it
            this.runs = {};
            this.loaded = false;
            this.loadError = t("savedCommandErrors.unreadable", { error: errorMessage(err) });
            throw new Error(this.loadError);
        }
        if (running.length > 0) await this.takeBack(running);
        else this.keepCopy();
    }

    /**
     * TODO(remove after v0.6): what a Terminal from before the list was shared
     * added to it. Only added: a command is in neither the shared list nor the
     * copy that Terminal started from. Nothing is ever taken out, so what was
     * removed elsewhere stays removed, and what that Terminal removed comes
     * back; two files out of step can't lose a command.
     */
    private async moveIn(commands: SavedCommand[]): Promise<void> {
        const saved = await this.deps.loadCopied();
        const ids = (saved as { ids?: unknown } | null)?.ids;
        if (saved !== null && !(typeof saved === "object" && !Array.isArray(saved) && Array.isArray(ids) && ids.every((id) => typeof id === "string" && ID_PATTERN.test(id)))) {
            throw new Error(t("savedCommandErrors.copiedFileBad"));
        }
        const copied = new Set(saved === null ? [] : (ids as string[]));
        const shared = this.deps.list.all();
        let place = nextPlace(shared);
        for (const { id, label, command } of commands) if (!shared[id] && !copied.has(id)) await this.deps.list.set(id, { label, command, place: place++ });
    }

    view(): SavedCommandsView {
        const savedCommands = this.commands;
        return {
            savedCommands,
            commandRuns: Object.fromEntries(savedCommands.flatMap(({ id }) => (this.runs[id] ? [[id, this.runs[id]]] : []))),
            savedCommandsError: this.loadError,
        };
    }

    /** What the widget's "Command" dropdown offers in Home's gallery. */
    choices(): { value: string; label: string }[] {
        if (!this.loaded) throw new Error(this.loadError || t("savedCommandErrors.notLoaded"));
        return this.commands.map((c) => ({ value: c.id, label: c.label }));
    }

    async add(label: unknown, command: unknown): Promise<string> {
        return this.transaction(async () => {
            this.requireLoaded();
            const valid = validateSavedCommand(label, command);
            if (this.commands.length >= MAX_SAVED_COMMANDS) {
                throw new Error(t("savedCommandErrors.tooMany", { max: MAX_SAVED_COMMANDS }));
            }
            const id = this.newId();
            if (!ID_PATTERN.test(id) || this.commands.some((c) => c.id === id)) {
                throw new Error(t("savedCommandErrors.noId"));
            }
            try {
                await this.deps.list.set(id, { ...valid, place: nextPlace(this.deps.list.all()) });
            } catch (err) {
                throw new Error(t("savedCommandErrors.notSaved", { error: errorMessage(err) }));
            }
            this.listChanged();
            return id;
        });
    }

    async remove(id: unknown): Promise<void> {
        return this.transaction(async () => {
            this.requireLoaded();
            const command = this.find(id);
            try {
                await this.deps.list.delete(command.id);
            } catch (err) {
                throw new Error(t("savedCommandErrors.notRemoved", { error: errorMessage(err) }));
            }
            // a run already started keeps going until it exits or times out; its
            // outcome has nowhere to land and is dropped (see settle)
            this.listChanged();
        });
    }

    /**
     * Starts a saved command. Resolves once the daemon accepted the spawn
     * (accepted, not completed); the exit arrives later through the view.
     */
    async run(id: unknown): Promise<{ startedAt: number }> {
        this.requireLoaded();
        const command = this.find(id);
        if (this.live.has(command.id)) throw new Error(t("savedCommandErrors.alreadyRunning", { command: command.label }));
        if (this.live.size >= MAX_CONCURRENT_RUNS) {
            throw new Error(t("savedCommandErrors.tooManyRuns", { max: MAX_CONCURRENT_RUNS }));
        }
        const startedAt = this.now();
        const procId = `pinned_${command.id}_${startedAt.toString(36)}`;
        const live: LiveRun = { commandId: command.id, procId, startedAt, accepted: false, offExit: () => {}, offOutput: () => {}, output: "", timedOut: false, stopping: false, settled: false };
        this.live.set(command.id, live);
        this.listen(live);
        const previousRun = this.runs[command.id];
        this.runs = { ...this.runs, [command.id]: { state: "running", startedAt } };
        this.publish();
        try {
            await this.deps.start(procId, command.command);
        } catch (err) {
            this.abandon(live, previousRun);
            throw new Error(t("savedCommandErrors.couldNotStart", { command: command.label, error: errorMessage(err) }));
        }
        live.accepted = true;
        // the child is the daemon's and outlives this service: it must be on
        // record before the run counts as started
        try {
            await this.transaction(() => this.save());
        } catch (err) {
            // abandoned before the kill: the exit it causes arrives while the
            // kill is awaited and must not be recorded as the run's outcome
            this.abandon(live, previousRun);
            const unstopped = await this.deps.kill(procId).then(() => null, errorMessage);
            throw new Error(
                unstopped === null
                    ? t("savedCommandErrors.stoppedUnrecorded", { command: command.label, error: errorMessage(err) })
                    : t("savedCommandErrors.runningUnrecorded", { command: command.label, error: errorMessage(err), stopError: unstopped }),
            );
        }
        if (!live.settled) {
            live.timeout = setTimeout(() => this.expire(command.id, live), this.timeoutMs);
        }
        return { startedAt };
    }

    /**
     * Stops a saved command's run and resolves once it ended: the exit was
     * observed, or none arrived within the grace period after the kill (the
     * run then reads as failed). Throws when it isn't running or the daemon
     * refused the kill; the run then keeps going.
     */
    async stop(id: unknown): Promise<void> {
        this.requireLoaded();
        const command = this.find(id);
        const live = this.live.get(command.id);
        if (!live || live.settled) throw new Error(t("savedCommandErrors.notRunning", { command: command.label }));
        if (!live.accepted) throw new Error(t("savedCommandErrors.stillStarting", { command: command.label }));
        const ended = new Promise<void>((resolve) => {
            const prior = live.onSettled;
            live.onSettled = () => {
                prior?.();
                resolve();
            };
        });
        // already being stopped (by an earlier stop, or its deadline): the same end
        if (live.stopping || live.timedOut) return ended;
        live.stopping = true;
        try {
            await this.deps.kill(live.procId);
        } catch (err) {
            live.stopping = false;
            throw new Error(t("savedCommandErrors.couldNotStop", { command: command.label, error: errorMessage(err) }));
        }
        if (!live.settled) {
            clearTimeout(live.timeout);
            live.grace = setTimeout(() => {
                this.settle(live, {
                    state: "failed",
                    startedAt: live.startedAt,
                    endedAt: this.now(),
                    error: t("savedCommandErrors.noExitAfterStop"),
                });
            }, this.graceMs);
        }
        return ended;
    }

    /**
     * The service is stopping: kills every run it owns, waits for the daemon
     * to confirm, and records that they were stopped.
     */
    async dispose(): Promise<void> {
        const pending = [...this.live.values()];
        this.live.clear();
        for (const live of pending) {
            live.settled = true;
            live.offExit();
            live.offOutput();
            clearTimeout(live.timeout);
            clearTimeout(live.grace);
            live.onSettled?.();
        }
        await Promise.allSettled(pending.map((live) => this.deps.kill(live.procId)));
        // a run that ended just before keeps its outcome: its save finishes first
        if (pending.length === 0 || !this.loaded) return this.transactions.settled();
        const endedAt = this.now();
        for (const live of pending) {
            if (!this.commands.some((c) => c.id === live.commandId)) continue;
            this.runs = {
                ...this.runs,
                [live.commandId]: { state: "failed", startedAt: live.startedAt, endedAt, error: t("savedCommandErrors.stoppedWithService") },
            };
        }
        try {
            await this.transaction(() => this.save());
        } catch (err) {
            // quiet: shutdown: the service is going away, nothing is left to show it
            console.error("[TerminalService] could not record the runs stopped at shutdown:", err);
        }
    }

    // listen before spawning: a fast command can exit before start() answers
    private listen(live: LiveRun): void {
        live.offOutput = this.deps.onOutput(live.procId, (data) => {
            live.output = (live.output + data).slice(-OUTPUT_BUFFER_CHARS);
        });
        live.offExit = this.deps.onExit(live.procId, (exitCode) => {
            const { startedAt } = live;
            if (live.timedOut) {
                this.settle(live, { state: "timed-out", startedAt, endedAt: this.now() });
            } else if (live.stopping) {
                this.settle(live, { state: "stopped", startedAt, endedAt: this.now() });
            } else if (typeof exitCode === "number") {
                this.settle(live, { state: "exited", startedAt, endedAt: this.now(), exitCode });
            } else {
                this.settle(live, { state: "failed", startedAt, endedAt: this.now(), error: t("savedCommandErrors.noExitCode") });
            }
        });
    }

    /** A run that never counted as started (refused, or could not be recorded). */
    private abandon(live: LiveRun, previousRun: CommandRun | undefined): void {
        if (live.settled) return;
        live.settled = true;
        live.offExit();
        live.offOutput();
        if (this.live.get(live.commandId) === live) this.live.delete(live.commandId);
        live.onSettled?.();
        if (previousRun) this.runs = { ...this.runs, [live.commandId]: previousRun };
        else {
            const { [live.commandId]: _gone, ...rest } = this.runs;
            this.runs = rest;
        }
        this.publish();
    }

    /**
     * After a restart, the runs the last service left in the file: a child
     * the daemon still has is owned again with the deadline it had left; one
     * it no longer has ended while nobody was watching, and its outcome is
     * not known.
     */
    private async takeBack(records: RunningRecord[]): Promise<void> {
        for (const rec of records) {
            let alive: boolean;
            try {
                alive = await this.deps.exists(rec.procId);
            } catch (err) {
                // cannot tell: own it, and the deadline bounds the guess
                console.error(`[TerminalService] could not check ${rec.procId}:`, err);
                alive = true;
            }
            const known = this.commands.some((c) => c.id === rec.commandId);
            if (!alive) {
                if (known) {
                    this.runs = {
                        ...this.runs,
                        [rec.commandId]: { state: "failed", startedAt: rec.startedAt, endedAt: this.now(), error: t("savedCommandErrors.restartedUnseen") },
                    };
                }
                continue;
            }
            if (!known) {
                // removed while it ran: nothing can show it, so it must not keep running
                await this.deps.kill(rec.procId).catch((err) =>
                    this.deps.problem(`run-not-stopped:${rec.procId}`, t("savedCommandErrors.removedRunNotStopped"), t("service.problemOf", { id: rec.procId, error: errorMessage(err) })),
                );
                continue;
            }
            if (this.live.has(rec.commandId)) {
                // one run per command: a second record is a stray
                await this.deps.kill(rec.procId).catch((err) =>
                    this.deps.problem(`run-not-stopped:${rec.procId}`, t("savedCommandErrors.secondRunNotStopped"), t("service.problemOf", { id: rec.procId, error: errorMessage(err) })),
                );
                continue;
            }
            const live: LiveRun = { commandId: rec.commandId, procId: rec.procId, startedAt: rec.startedAt, accepted: true, offExit: () => {}, offOutput: () => {}, output: "", timedOut: false, stopping: false, settled: false };
            this.live.set(rec.commandId, live);
            this.listen(live);
            this.runs = { ...this.runs, [rec.commandId]: { state: "running", startedAt: rec.startedAt } };
            const left = Math.max(0, this.timeoutMs - (this.now() - rec.startedAt));
            live.timeout = setTimeout(() => this.expire(rec.commandId, live), left);
        }
        try {
            await this.transaction(() => this.save());
        } catch (err) {
            this.deps.problem("runs-record", t("savedCommandErrors.runsNotRecorded"), errorMessage(err));
        }
    }

    private expire(commandId: string, live: LiveRun): void {
        if (live.settled || live.stopping) return;
        live.timedOut = true;
        // quiet: the grace timer below reports a timed-out child that never exits
        this.deps.kill(live.procId).catch((err) =>
            console.error(`[TerminalService] could not stop timed-out command ${commandId}:`, err),
        );
        // the exit is what proves the child is gone; without one we say so
        live.grace = setTimeout(() => {
            this.settle(live, {
                state: "failed",
                startedAt: live.startedAt,
                endedAt: this.now(),
                error: t("savedCommandErrors.noExitAfterTimeout"),
            });
        }, this.graceMs);
    }

    private settle(live: LiveRun, ended: CommandRun): void {
        if (live.settled) return;
        live.settled = true;
        live.offExit();
        live.offOutput();
        // what it printed last is how a failure says why
        const printed = live.output.trim();
        const outcome: CommandRun = printed && ended.state !== "running" ? { ...ended, output: outputTail(printed) } : ended;
        clearTimeout(live.timeout);
        clearTimeout(live.grace);
        if (this.live.get(live.commandId) === live) this.live.delete(live.commandId);
        // removed while running: nothing to show the outcome on, but the run
        // is over and its record leaves the file
        const command = this.commands.find((c) => c.id === live.commandId);
        if (command) {
            this.runs = { ...this.runs, [live.commandId]: outcome };
            this.publish();
            if (outcome.state !== "running") this.deps.onFinished?.({ ...command }, outcome);
        }
        // a stop waiting on this run ends once the outcome is on record
        this.transaction(() => this.save())
            .catch((err) => this.deps.problem(`last-run:${live.commandId}`, t("savedCommandErrors.lastRunNotSaved"), t("service.problemOf", { id: live.commandId, error: errorMessage(err) })))
            .finally(() => live.onSettled?.());
    }

    private find(id: unknown): SavedCommand {
        const clean = typeof id === "string" ? id.trim() : "";
        if (!clean) throw new Error(t("savedCommandErrors.idRequired"));
        const command = this.commands.find((c) => c.id === clean);
        if (!command) throw new Error(t("savedCommandErrors.notFound", { id: clean }));
        return command;
    }

    private requireLoaded(): void {
        if (!this.loaded) throw new Error(this.loadError || t("savedCommandErrors.notLoaded"));
    }

    /**
     * One transaction at a time: a change of the list or of the runs' file
     * ends before the next starts.
     */
    private transaction<T>(work: () => Promise<T>): Promise<T> {
        return this.transactions.run(work);
    }

    private async save(): Promise<void> {
        const doc = this.docNow();
        const ids = doc.shared ? doc.commands.map(({ id }) => id) : null;
        if (ids && JSON.stringify(ids) !== this.copiedIds) {
            await this.deps.saveCopied(ids);
            this.copiedIds = JSON.stringify(ids);
        }
        await this.deps.save(doc);
        this.copied = doc.shared ? JSON.stringify(doc.commands) : "";
    }

    /** TODO(remove after v0.6): the file's copy of the list follows it, for a Terminal from before it was shared */
    private keepCopy(): void {
        this.transaction(async () => {
            if (this.unshared || this.copied === JSON.stringify(this.commands)) return;
            await this.save();
        }).catch((err) => this.deps.problem("commands-file", t("savedCommandErrors.fileNotWritten"), errorMessage(err)));
    }

    private docNow(): SavedCommandsDoc {
        const lastRuns: Record<string, CommandRun> = {};
        for (const { id } of this.commands) {
            const run = this.runs[id];
            if (run && run.state !== "running") lastRuns[id] = run;
        }
        const running: RunningRecord[] = [...this.live.values()]
            .filter((live) => live.accepted && !live.settled)
            .map((live) => ({ commandId: live.commandId, procId: live.procId, startedAt: live.startedAt }));
        // where the list can't be shared yet, the file's list is the only one
        if (this.unshared) return { version: SAVED_COMMANDS_VERSION, commands: this.unshared, lastRuns, running };
        return { version: SAVED_COMMANDS_VERSION, commands: this.commands, shared: true, lastRuns, running };
    }

    private publish(): void {
        this.deps.publish(this.view());
    }
}
