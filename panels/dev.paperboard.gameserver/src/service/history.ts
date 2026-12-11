import * as nodeFs from "node:fs/promises";
import { SerialQueue } from "@mileniumhq/paperapi";
import { writeFileAtomic } from "@mileniumhq/paperapi/fs";
import type { ChatMessage, GameServerState } from "./types";
import { unlessMissing } from "./failures";
import { t } from "../lang";

/** How much of the console and the chat a server keeps across service restarts. */
export const HISTORY_ENTRIES = 500;
export const HISTORY_CHAT = 200;
/** A burst of output is written once, this long after it settles. */
export const HISTORY_WRITE_DELAY_MS = 1000;
const VERSION = 1;

export type ConsoleHistory = Pick<GameServerState, "serverEntries" | "chatMessages">;
/**
 * What the file keeps: the console, the chat, whether the server was running
 * when last seen, since when it had been online, and the ports that run moved
 * off taken ones, so a server found running again says where it is.
 */
export interface ServerHistory extends ConsoleHistory, Pick<GameServerState, "portMoves"> {
    running: boolean;
    onlineSince: number | null;
}

/**
 * When a server came online, as its state changes: now when it becomes
 * online, kept while it stays so, and nothing once it is anything else. A
 * change that names the time itself (a server found running when Paperboard
 * starts) is kept as given.
 */
export function onlineSinceAfter(before: Pick<GameServerState, "serverStatus" | "onlineSince">, next: Pick<GameServerState, "serverStatus" | "onlineSince">, now = Date.now()): number | null {
    if (next.serverStatus !== "online") return null;
    if (before.serverStatus === "online" || next.onlineSince !== before.onlineSince) return next.onlineSince;
    return now;
}
/** A server in these is meant to be running: it only leaves them by stopping or crashing. */
const RUNNING: readonly GameServerState["serverStatus"][] = ["online", "starting", "restarting"];
export const isRunning = (status: GameServerState["serverStatus"]) => RUNNING.includes(status);

const isChat = (value: unknown): value is ChatMessage => {
    const m = value as ChatMessage;
    return !!m && typeof m === "object" && typeof m.id === "string" && typeof m.text === "string" && typeof m.timestamp === "string";
};

const isMove = (value: unknown): value is GameServerState["portMoves"][number] => {
    const m = value as GameServerState["portMoves"][number];
    return !!m && typeof m === "object" && typeof m.label === "string" && Number.isInteger(m.from) && Number.isInteger(m.to) && typeof m.primary === "boolean" && (m.count === undefined || Number.isInteger(m.count));
};

/** Only text lines are kept: a console line built from markup does not survive JSON. */
export function historyOf(state: ServerHistory): ServerHistory {
    return {
        running: state.running,
        onlineSince: state.onlineSince,
        portMoves: state.portMoves,
        serverEntries: state.serverEntries.filter((e) => typeof e.content === "string").slice(-HISTORY_ENTRIES),
        chatMessages: state.chatMessages.slice(-HISTORY_CHAT),
    };
}

/** Throws on a damaged file; a missing one is a server that has said nothing yet. */
export async function readHistory(file: string): Promise<ServerHistory> {
    const text = await unlessMissing(nodeFs.readFile(file, "utf8"), null);
    if (text === null) return { serverEntries: [], chatMessages: [], running: false, onlineSince: null, portMoves: [] };
    const raw = JSON.parse(text) as { version?: unknown; serverEntries?: unknown; chatMessages?: unknown; running?: unknown; onlineSince?: unknown; portMoves?: unknown };
    if (raw?.version !== VERSION || !Array.isArray(raw.serverEntries) || !Array.isArray(raw.chatMessages) || typeof raw.running !== "boolean")
        throw new Error(t("service.history.damaged"));
    return {
        running: raw.running,
        // a history written before this was kept has none
        onlineSince: typeof raw.onlineSince === "number" ? raw.onlineSince : null,
        // as is a history written before its ports were
        portMoves: Array.isArray(raw.portMoves) ? raw.portMoves.filter(isMove) : [],
        serverEntries: raw.serverEntries
            .filter((e): e is GameServerState["serverEntries"][number] => !!e && typeof e === "object" && typeof (e as { content?: unknown }).content === "string")
            .slice(-HISTORY_ENTRIES),
        chatMessages: raw.chatMessages.filter(isChat).slice(-HISTORY_CHAT),
    };
}

/** Written beside and renamed over, so a crash mid-write never leaves half a file. */
export function writeHistory(file: string, history: ServerHistory): Promise<void> {
    return writeFileAtomic(file, JSON.stringify({ version: VERSION, ...historyOf(history) }));
}

/**
 * Keeps a server's console, chat and whether it is running on disk. `changed` is called on every
 * state change and writes once the output settles; a failed write is
 * reported once through `onError` until a write succeeds again.
 */
export function historyWriter(file: () => Promise<string>, onError: (err: unknown) => void, delayMs = HISTORY_WRITE_DELAY_MS) {
    let last: ServerHistory | null = null;
    let pending: ServerHistory | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const writes = new SerialQueue();
    let failed = false;
    let stopped = false;
    const flush = (): Promise<void> => {
        if (timer) clearTimeout(timer);
        timer = null;
        const next = pending;
        pending = null;
        if (!next) return writes.settled();
        return writes.run(async () => {
            try {
                await writeHistory(await file(), next);
                failed = false;
            } catch (err) {
                if (!failed) onError(err);
                failed = true;
            }
        });
    };
    return {
        /** The history the server opened with, so it is not written straight back. */
        loaded(history: ServerHistory) { last = history; },
        changed(state: ConsoleHistory & Pick<GameServerState, "serverStatus" | "onlineSince" | "portMoves">) {
            if (stopped) return;
            const running = isRunning(state.serverStatus);
            if (last && last.serverEntries === state.serverEntries && last.chatMessages === state.chatMessages && last.running === running && last.onlineSince === state.onlineSince && last.portMoves === state.portMoves) return;
            last = { serverEntries: state.serverEntries, chatMessages: state.chatMessages, running, onlineSince: state.onlineSince, portMoves: state.portMoves };
            pending = last;
            if (timer) return;
            timer = setTimeout(() => void flush(), delayMs);
            timer.unref?.();
        },
        flush,
        /** Ends the writes, as when the server is removed. */
        async stop() { stopped = true; pending = null; if (timer) clearTimeout(timer); timer = null; await writes.settled(); },
    };
}
