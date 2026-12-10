import { WebSocket } from "ws";
import { randomUUID } from "crypto";
import { logger } from "../core/logger";
import { RpcError } from "../rpc/errors";
import { ErrorCode } from "../core/protocol";
import type { HostedBlock } from "@mileniumhq/paperapi/blocks";

export interface ActionProject {
    panelId: string;
    id: string;
    name: string;
    icon?: string;
    /** a path in the panel's folder, or a base64 data:image URL */
    image?: string;
}

interface RegisteredProject extends ActionProject {
    ws: WebSocket;
}

/** The project a block id names: "server1/command.send" is server1's, "command.send" is the panel's own. */
export function projectOfAction(action: string): string | undefined {
    const slash = action.indexOf("/");
    return slash === -1 ? undefined : action.slice(0, slash);
}

export interface RegisteredAction {
    panelId: string;
    action: string;
    schema?: any;
    ws: WebSocket;
}

export interface PendingActionCall {
    callId: string;
    panelId: string;
    action: string;
    resolve: (result: unknown) => void;
    reject: (error: Error) => void;
    // hears how far the block has come, for a caller that asked; a call has no deadline
    onProgress: ((done: number) => void) | undefined;
    // null for a caller in the daemon's own process (the MCP), which stops waiting by its signal
    callerWs: WebSocket | null;
    // the socket the block is registered on: the only socket whose
    // action_reply may settle this call
    targetWs: WebSocket;
}

// result of a namespace write; ok:false with code "CONFLICT" means the name
// is already owned by a different open socket, or by the daemon itself
// (owner null); `block` names the entry it is refused for, when it is an entry
export type RegistryResult =
    | { ok: true }
    | { ok: false; code: "CONFLICT"; owner: WebSocket | null; block?: string };

/** A refused project definition or project block: answered INVALID_PARAMS. */
export class ProjectError extends Error {
    readonly code = ErrorCode.INVALID_PARAMS;
    name = "ProjectError";
}

export class BlocksRegistry {
    private actions = new Map<string, RegisteredAction>();
    private socketActions = new Map<WebSocket, Set<string>>();
    private pendingCalls = new Map<string, PendingActionCall>();
    // projects keyed "panelId:projectId", owned by the socket that defined them
    private projects = new Map<string, RegisteredProject>();
    private socketProjects = new Map<WebSocket, Set<string>>();
    // the blocks the daemon answers itself, by panel and then entry: no socket may register under their panel
    private hosted = new Map<string, Map<string, HostedBlock>>();

    private actionKey(panelId: string, action: string): string {
        return `${panelId}:${action}`;
    }

    // A socket whose other end is gone is CLOSING for a moment before its
    // "close" frees what it registered. A panel's restarted service can ask
    // within that moment, so only an open socket refuses another.
    private heldByAnother(owner: WebSocket, ws: WebSocket): boolean {
        return owner !== ws && owner.readyState === WebSocket.OPEN;
    }

    /** Frees everything a closed owner registered, so its late "close" takes nothing from `ws`. */
    private freeFromClosed(owner: WebSocket | undefined, ws: WebSocket): void {
        if (owner && owner !== ws) this.handleSocketClose(owner);
    }

    /**
     * Registers one pass of a panel's blocks: all of them, or none when one
     * is owned by another socket or names a project this socket didn't define.
     */
    public register(
        panelId: string,
        entries: { entry: string; schema?: any }[],
        ws: WebSocket,
    ): RegistryResult {
        if (this.hosted.has(panelId)) return this.refusedForHosted(panelId, "register");
        for (const { entry } of entries) {
            const existing = this.actions.get(this.actionKey(panelId, entry));
            if (existing && this.heldByAnother(existing.ws, ws)) {
                logger.warn(
                    `[Blocks] Refused to register "${entry}" for panel "${panelId}": already registered by another socket`,
                );
                return { ok: false, code: "CONFLICT", owner: existing.ws, block: entry };
            }
            this.assertProjectOwned(panelId, entry, ws);
        }
        for (const { entry } of entries) this.freeFromClosed(this.actions.get(this.actionKey(panelId, entry))?.ws, ws);

        let set = this.socketActions.get(ws);
        if (!set) {
            set = new Set();
            this.socketActions.set(ws, set);
        }
        for (const { entry, schema } of entries) {
            const key = this.actionKey(panelId, entry);
            this.actions.set(key, { panelId, action: entry, schema, ws });
            set.add(key);
        }

        logger.debug(`[Blocks] Registered ${entries.length} ${entries.length === 1 ? "block" : "blocks"} for panel "${panelId}"`);
        return { ok: true };
    }

    public unregister(
        panelId: string,
        actionName?: string,
        ws?: WebSocket,
    ): RegistryResult {
        if (this.hosted.has(panelId)) return this.refusedForHosted(panelId, "unregister");
        if (actionName) {
            const key = this.actionKey(panelId, actionName);
            const existing = this.actions.get(key);
            if (existing && ws && this.heldByAnother(existing.ws, ws)) {
                logger.warn(
                    `[Blocks] Refused to unregister "${actionName}" for panel "${panelId}": registered by another socket`,
                );
                return { ok: false, code: "CONFLICT", owner: existing.ws };
            }
            this.actions.delete(key);
            if (existing) this.socketActions.get(existing.ws)?.delete(key);
            return { ok: true };
        }

        for (const [key, entry] of this.actions.entries()) {
            if (entry.panelId === panelId && (!ws || entry.ws === ws)) {
                this.actions.delete(key);
                if (ws) this.socketActions.get(ws)?.delete(key);
            }
        }
        return { ok: true };
    }

    // a project block may only be registered into a project this socket
    // defined for this panel: removing the project then removes it too
    private assertProjectOwned(panelId: string, actionName: string, ws: WebSocket): void {
        const project = projectOfAction(actionName);
        if (project === undefined) return;
        const owner = this.projects.get(this.actionKey(panelId, project));
        if (!owner || owner.ws !== ws) {
            throw new ProjectError(
                `Project "${project}" is not defined for panel "${panelId}" on this connection; define it before registering "${actionName}"`,
            );
        }
    }

    /** Defines a project, or renames one this socket already owns. */
    public defineProject(panelId: string, project: { id: string; name: string; icon?: string; image?: string }, ws: WebSocket): RegistryResult {
        if (this.hosted.has(panelId)) return this.refusedForHosted(panelId, "define a project");
        const name = project.name.trim();
        if (!name) throw new ProjectError(`Project "${project.id}" needs a name`);
        const key = this.actionKey(panelId, project.id);
        const existing = this.projects.get(key);
        if (existing && this.heldByAnother(existing.ws, ws)) {
            logger.warn(`[Blocks] Refused to define project "${project.id}" for panel "${panelId}": defined by another socket`);
            return { ok: false, code: "CONFLICT", owner: existing.ws };
        }
        this.freeFromClosed(existing?.ws, ws);
        this.projects.set(key, {
            panelId,
            id: project.id,
            name,
            ...(project.icon ? { icon: project.icon } : {}),
            ...(project.image ? { image: project.image } : {}),
            ws,
        });
        let set = this.socketProjects.get(ws);
        if (!set) {
            set = new Set();
            this.socketProjects.set(ws, set);
        }
        set.add(key);
        logger.info(`[Blocks] ${existing ? "Updated" : "Defined"} project "${project.id}" for panel "${panelId}"`);
        return { ok: true };
    }

    /** Removes a project and every block registered into it. */
    public removeProject(panelId: string, projectId: string, ws: WebSocket): RegistryResult {
        const key = this.actionKey(panelId, projectId);
        const existing = this.projects.get(key);
        if (!existing) return { ok: true };
        if (this.heldByAnother(existing.ws, ws)) {
            logger.warn(`[Blocks] Refused to remove project "${projectId}" for panel "${panelId}": defined by another socket`);
            return { ok: false, code: "CONFLICT", owner: existing.ws };
        }
        this.dropProject(key, existing);
        logger.info(`[Blocks] Removed project "${projectId}" for panel "${panelId}"`);
        return { ok: true };
    }

    private dropProject(key: string, project: RegisteredProject): void {
        this.projects.delete(key);
        this.socketProjects.get(project.ws)?.delete(key);
        const prefix = `${project.panelId}:${project.id}/`;
        for (const [actionKey, entry] of this.actions) {
            if (!actionKey.startsWith(prefix)) continue;
            this.actions.delete(actionKey);
            this.socketActions.get(entry.ws)?.delete(actionKey);
        }
    }

    public listProjects(filterPanelId?: string): ActionProject[] {
        const list: ActionProject[] = [];
        for (const p of this.projects.values()) {
            if (filterPanelId && p.panelId !== filterPanelId) continue;
            list.push({
                panelId: p.panelId,
                id: p.id,
                name: p.name,
                ...(p.icon ? { icon: p.icon } : {}),
                ...(p.image ? { image: p.image } : {}),
            });
        }
        return list;
    }

    public handleSocketClose(ws: WebSocket): boolean {
        let changed = false;
        const keys = this.socketActions.get(ws);
        if (keys && keys.size > 0) {
            for (const key of keys) this.actions.delete(key);
            this.socketActions.delete(ws);
            changed = true;
        }
        const projectKeys = this.socketProjects.get(ws);
        if (projectKeys && projectKeys.size > 0) {
            for (const key of projectKeys) this.projects.delete(key);
            changed = true;
        }
        this.socketProjects.delete(ws);

        for (const [callId, pending] of this.pendingCalls.entries()) {
            if (pending.callerWs === ws) {
                // nobody waits for it anymore: its block hears so, and can stop
                this.drop(pending, new Error(`Block call "${pending.panelId}:${pending.action}" aborted: caller socket closed`));
            } else {
                const key = this.actionKey(pending.panelId, pending.action);
                const reg = this.actions.get(key);
                if (!reg || reg.ws === ws) {
                    this.pendingCalls.delete(callId);
                    pending.reject(
                        new Error(`Block service for "${pending.panelId}:${pending.action}" disconnected`),
                    );
                }
            }
        }

        return changed;
    }

    private refusedForHosted(panelId: string, what: string): RegistryResult {
        logger.warn(`[Blocks] Refused to ${what} for panel "${panelId}": its blocks are the daemon's own`);
        return { ok: false, code: "CONFLICT", owner: null };
    }

    /**
     * Blocks the daemon answers itself, in its own process: listed and
     * called as a panel's are, and their panel is refused to every socket.
     * Registering an entry again replaces it.
     */
    public host(panelId: string, blocks: HostedBlock[]): void {
        if (this.hasSocketPanel(panelId)) throw new Error(`Panel "${panelId}" registered blocks over a socket; the daemon can't host its blocks too`);
        let entries = this.hosted.get(panelId);
        if (!entries) this.hosted.set(panelId, (entries = new Map()));
        for (const block of blocks) entries.set(block.entry, block);
    }

    /** Takes away one block the daemon hosts, or all of a panel's. */
    public unhost(panelId: string, entry?: string): void {
        if (entry === undefined) this.hosted.delete(panelId);
        else this.hosted.get(panelId)?.delete(entry);
    }

    private hasSocketPanel(panelId: string): boolean {
        return [...this.actions.values()].some((action) => action.panelId === panelId);
    }

    /** whether the panel has registered any block, or the daemon hosts its blocks */
    public hasPanel(panelId: string): boolean {
        return this.hosted.has(panelId) || this.hasSocketPanel(panelId);
    }

    /**
     * Calls a block. It has no deadline: it settles when its service answers,
     * when its service's socket or the caller's closes, or when `cancelled`
     * aborts, which tells the block (BlockRunContext.signal) it can stop.
     */
    public async call(
        panelId: string,
        action: string,
        args: unknown[] = [],
        callerWs: WebSocket | null,
        callerPanelId: string | null = null,
        onProgress?: (done: number) => void,
        cancelled?: AbortSignal,
    ): Promise<unknown> {
        const hosted = this.hosted.get(panelId)?.get(action);
        if (hosted) return this.callHosted(panelId, hosted, args, callerPanelId, onProgress, cancelled);
        const key = this.actionKey(panelId, action);
        const registered = this.actions.get(key);
        if (!registered || registered.ws.readyState !== WebSocket.OPEN) {
            throw new Error(`Block "${action}" on panel "${panelId}" is not registered or unavailable`);
        }
        if (registered.schema?.internal === true && callerPanelId !== null && callerPanelId !== panelId) {
            logger.warn(`[Blocks] "${callerPanelId}" refused internal block "${panelId}:${action}"`);
            throw new RpcError(ErrorCode.FORBIDDEN, `Block "${action}" is internal to panel "${panelId}"`);
        }

        const callId = `call_${randomUUID()}`;
        cancelled?.throwIfAborted();

        return new Promise((resolve, reject) => {
            const cancel = () => {
                const pending = this.pendingCalls.get(callId);
                if (pending) this.drop(pending, cancelled!.reason instanceof Error ? cancelled!.reason : new Error(String(cancelled!.reason)));
            };
            cancelled?.addEventListener("abort", cancel, { once: true });
            const settled = <T>(then: (value: T) => void) => (value: T) => {
                cancelled?.removeEventListener("abort", cancel);
                then(value);
            };
            this.pendingCalls.set(callId, {
                callId,
                panelId,
                action,
                resolve: settled(resolve),
                reject: settled(reject),
                onProgress,
                callerWs,
                targetWs: registered.ws,
            });

            try {
                registered.ws.send(
                    JSON.stringify({
                        type: "action_call",
                        registry: "blocks",
                        callId,
                        panelId,
                        action,
                        args,
                        caller: { panelId: callerPanelId },
                        ...(onProgress ? { progress: true } : {}),
                    }),
                );
            } catch (err) {
                this.pendingCalls.get(callId)?.reject(err as Error);
                this.pendingCalls.delete(callId);
            }
        });
    }

    private async callHosted(
        panelId: string,
        block: HostedBlock,
        args: unknown[],
        callerPanelId: string | null,
        onProgress: ((done: number) => void) | undefined,
        cancelled: AbortSignal | undefined,
    ): Promise<unknown> {
        if ((block.schema as { internal?: boolean }).internal === true && callerPanelId !== null && callerPanelId !== panelId) {
            throw new RpcError(ErrorCode.FORBIDDEN, `Block "${block.entry}" is internal to panel "${panelId}"`);
        }
        const signal = cancelled ?? new AbortController().signal;
        signal.throwIfAborted();
        let settled = false;
        // a block can say how far it is while it runs; once it answered, its caller has heard the rest
        const progress = (done: number) => {
            if (typeof done !== "number" || !(done >= 0 && done <= 1)) throw new RangeError(`Progress is a number from 0 to 1, got ${String(done)}`);
            if (!settled) onProgress?.(done);
        };
        // what crosses back is JSON, as a panel's answer over its socket is
        const answered = block.handler(args[0] ?? null, { progress, signal }).then((answer) => (answer === undefined ? null : JSON.parse(JSON.stringify(answer))));
        try {
            // a caller that stops waiting is answered at once; the block hears so through its signal
            return await new Promise((resolve, reject) => {
                const stop = () => reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
                signal.addEventListener("abort", stop, { once: true });
                answered.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
            });
        } finally {
            settled = true;
        }
    }

    public handleReply(
        callId: string,
        result: unknown,
        error: string | undefined,
        fromWs: WebSocket,
    ): boolean {
        const pending = this.pendingCalls.get(callId);
        if (!pending) return false;
        if (pending.targetWs !== fromWs) {
            logger.warn(`[Blocks] dropped reply for "${pending.panelId}:${pending.action}" from a socket that was not called`);
            return false;
        }

        this.settle(pending, { result, error });
        return true;
    }

    /** How far a call has come, from the socket it was sent to: passed to its caller, if it asked. */
    public handleProgress(callId: string, progress: unknown, fromWs: WebSocket): void {
        const pending = this.pendingCalls.get(callId);
        if (!pending || pending.targetWs !== fromWs || !pending.onProgress) return;
        if (typeof progress !== "number" || !(progress >= 0 && progress <= 1)) {
            logger.warn(`[Blocks] dropped a progress of "${pending.panelId}:${pending.action}" that isn't a number from 0 to 1`);
            return;
        }
        pending.onProgress(progress);
    }

    /** A call nobody waits for anymore: refused to its caller, and its block is told it can stop. */
    private drop(pending: PendingActionCall, why: Error): void {
        this.pendingCalls.delete(pending.callId);
        pending.reject(why);
        if (pending.targetWs.readyState !== WebSocket.OPEN) return;
        try {
            pending.targetWs.send(JSON.stringify({ type: "action_cancel", callId: pending.callId, reason: why.message }));
        } catch (err) {
            // quiet: the call is already refused to its caller; a service that can't hear the cancel finishes and its reply is dropped
            logger.debug(`[Blocks] couldn't tell "${pending.panelId}:${pending.action}" it was cancelled: ${String(err)}`);
        }
    }

    private settle(pending: PendingActionCall, { result, error }: { result?: unknown; error?: string }): void {
        this.pendingCalls.delete(pending.callId);
        if (error) {
            pending.reject(new Error(error));
        } else {
            pending.resolve(result);
        }
    }

    public list(
        filterPanelId?: string,
    ): { panelId: string; action: string; project?: string; schema?: any }[] {
        const list: { panelId: string; action: string; project?: string; schema?: any }[] = [];
        for (const [panelId, blocks] of this.hosted) {
            if (filterPanelId && panelId !== filterPanelId) continue;
            for (const block of blocks.values()) list.push({ panelId, action: block.entry, schema: block.schema });
        }
        for (const entry of this.actions.values()) {
            if (!filterPanelId || entry.panelId === filterPanelId) {
                const project = projectOfAction(entry.action);
                list.push({
                    panelId: entry.panelId,
                    action: entry.action,
                    ...(project !== undefined ? { project } : {}),
                    schema: entry.schema,
                });
            }
        }
        return list;
    }
}

/** The Blocks registry (PaperAPI blocksApi). */
export const blocksRegistry = new BlocksRegistry();
