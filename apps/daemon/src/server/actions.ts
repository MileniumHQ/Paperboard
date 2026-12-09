import { WebSocket } from "ws";
import { randomUUID } from "crypto";
import { logger } from "../core/logger";
import { RpcError } from "../rpc/errors";
import { ErrorCode } from "../core/protocol";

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
    callerWs: WebSocket;
    // the socket the block is registered on: the only socket whose
    // action_reply may settle this call
    targetWs: WebSocket;
}

// result of a namespace write; ok:false with code "CONFLICT" means the name
// is already owned by a different open socket; `block` names the entry it is
// refused for, when it is an entry
export type RegistryResult =
    | { ok: true }
    | { ok: false; code: "CONFLICT"; owner: WebSocket; block?: string };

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

    /** whether the panel has registered any block */
    public hasPanel(panelId: string): boolean {
        return [...this.actions.values()].some((action) => action.panelId === panelId);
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
        callerWs: WebSocket,
        callerPanelId: string | null = null,
        onProgress?: (done: number) => void,
        cancelled?: AbortSignal,
    ): Promise<unknown> {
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
