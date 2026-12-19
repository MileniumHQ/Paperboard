// The Blocks registry (PaperAPI's blocksApi): panels register types,
// commands, values and events here, each one entry named
// "kind.id" (or "project/kind.id"), and the Blocks panel lists and calls them.
import { WebSocket } from "ws";
import { blocksRegistry } from "../server/actions";
import { ErrorCode } from "../core/protocol";
import type { RpcContext } from "./context";
import { rpcModule } from "./dispatch";
import { Refusal } from "./errors";
import { InvalidParamsError } from "@mileniumhq/paperapi/protocol";
import { rpcErrorCode } from "./errors";
import { resourcePanelId } from "../security/principal";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { blockFilesIn, blockSecretsIn } from "@mileniumhq/paperapi/blocksSchema";
import { blockFilesFor } from "../server/blockFiles";
import { blockSecretsFor } from "../server/blockSecrets";
import type { BlockInfo } from "@mileniumhq/paperapi/blocks";
import { t } from "../lang";

export function ownNamespace(panelId: string, ctx: RpcContext): string {
    return resourcePanelId(ctx.callerPanelId(), panelId)!;
}

/** A registry refusal: the namespace belongs to another socket. */
export function ownedElsewhere(result: { ok: boolean; block?: string }, what: string): void {
    if (!result.ok) throw new Refusal(result.block === undefined ? what : `${what}: block "${result.block}"`, ErrorCode.CONFLICT);
}

// a registry call's own failure is answered as it is, typed by its code
export async function answeredAs<T>(call: () => Promise<T>): Promise<{ result: T }> {
    try {
        return { result: await call() };
    } catch (err) {
        throw new Refusal(errorMessage(err) || String(err), rpcErrorCode(err));
    }
}

// TODO(remove after v0.7): a v0.5 panel may still register or unregister templates, which are dropped
const isTemplate = (entry: string) => entry.startsWith("template.");

const STOPPED_WAITING = "The caller stopped waiting for it";

/** The calls a connection is still waiting on: each stops when it closes, and one it named can be cancelled by that callId. */
interface Waiting {
    all: Set<AbortController>;
    named: Map<string, AbortController>;
}
const waiting = new WeakMap<RpcContext["ws"], Waiting>();

// one close listener per connection, however many calls it waits on; a caller that goes
// while a file is still being brought is never called for, since the registry only drops
// the calls of a closed socket it already holds
function waitingOn(ws: RpcContext["ws"]): Waiting {
    const known = waiting.get(ws);
    if (known) return known;
    const made: Waiting = { all: new Set(), named: new Map() };
    waiting.set(ws, made);
    ws.once("close", () => {
        for (const cancel of made.all) cancel.abort(new Error(STOPPED_WAITING));
    });
    return made;
}

/** This computer's name, as a refusal names it once it has others, which may be the ones asking; null while it's alone. */
const thisComputer = (peers: RpcContext["peers"]): string | null => {
    const computers = peers?.computers() ?? [];
    return computers.length > 1 ? computers.find((c) => c.isThis)!.name : null;
};

/** The blocks this computer lists, or one panel's: never an internal one, which only its own panel calls by name. */
export function listedBlocks(panelId?: string): BlockInfo[] {
    return blocksRegistry
        .list(panelId)
        .filter((e) => e.schema?.internal !== true && !isTemplate(e.action))
        .map((e) => ({ panelId: e.panelId, entry: e.action, ...(e.project !== undefined ? { project: e.project } : {}), schema: e.schema }));
}

/** Who calls a block, and how they stop waiting. */
export interface BlockCaller {
    /** the calling panel; null for a host credential */
    caller: string | null;
    /** the caller's socket; null for a caller in the daemon's own process */
    ws: WebSocket | null;
    signal: AbortSignal;
    onProgress?: (done: number) => void;
}

/**
 * Calls a block on this computer, as a flow does: the files and secrets the
 * request hands on become the called panel's to read, and those it gives
 * back its caller's.
 */
export async function callBlock(engine: RpcContext["engine"], peers: RpcContext["peers"], panelId: string, entry: string, request: unknown, from: BlockCaller): Promise<unknown> {
    // a panel this computer doesn't have is said apart from a service that isn't up (yet)
    const computer = thisComputer(peers);
    if (!blocksRegistry.hasPanel(panelId) && !engine.isPanelInstalled(panelId)) {
        throw new Refusal(computer === null ? t("blockRuns.notHere", { panel: panelId }) : t("blockRuns.notOn", { panel: panelId, computer }), ErrorCode.NOT_FOUND);
    }
    if (engine.isPanelDisabled(panelId)) {
        throw new Refusal(computer === null ? t("blockRuns.disabledHere", { panel: panelId }) : t("blockRuns.disabledOn", { panel: panelId, computer }), ErrorCode.DISABLED);
    }
    const files = blockFilesFor(engine);
    const secrets = blockSecretsFor(engine);
    let handed: Awaited<ReturnType<typeof files.handOn>> | undefined;
    let handedSecrets: Awaited<ReturnType<typeof secrets.handOn>> | undefined;
    let answer: unknown;
    try {
        handedSecrets = await secrets.handOn(request, from.caller, panelId, from.signal);
        handed = await files.handOn(handedSecrets.request, from.caller, panelId, from.signal);
        answer = await blocksRegistry.call(panelId, entry, [handed.request], from.ws, from.caller, from.onProgress, from.signal);
        return answer;
    } finally {
        if (handedSecrets) secrets.settle(handedSecrets.brought, answer, panelId, from.caller);
        if (handed) await files.settle(handed.brought, answer, panelId, from.caller);
    }
}

const conflict = (what: string, panelId: string) =>
    `Registry namespace is owned by another socket: ${what} for panel "${panelId}" conflicts`;

export const blocksRpc = rpcModule({
    // one registration pass of a panel's blocks
    "blocks:register-set": ({ panelId, entries }, ctx) => {
        const owner = ownNamespace(panelId, ctx);
        if (entries.length === 0) throw new InvalidParamsError("blocks:register-set needs at least one entry");
        const kept = entries.filter((e) => !isTemplate(e.entry));
        if (kept.length > 0) {
            ownedElsewhere(blocksRegistry.register(owner, kept, ctx.ws), conflict(`a set of ${kept.length} blocks`, owner));
            ctx.broadcastEvent("blocks:registry-updated", { type: "blocks:registered", panelId: owner, entries: kept.map((e) => e.entry) });
        }
        return { success: true };
    },
    // one block at a time, as panels built before blocks:register-set ask;
    // goes at the next protocol version
    "blocks:register": ({ panelId, entry, schema }, ctx) => {
        const owner = ownNamespace(panelId, ctx);
        if (isTemplate(entry)) return { success: true };
        ownedElsewhere(blocksRegistry.register(owner, [{ entry, schema }], ctx.ws), conflict("a block", owner));
        ctx.broadcastEvent("blocks:registry-updated", { type: "block:registered", panelId: owner, entry });
        return { success: true };
    },
    "blocks:unregister": ({ panelId, entry }, ctx) => {
        const owner = ownNamespace(panelId, ctx);
        if (isTemplate(entry)) return { success: true };
        ownedElsewhere(blocksRegistry.unregister(owner, entry, ctx.ws), conflict(`block "${entry}"`, owner));
        ctx.broadcastEvent("blocks:registry-updated", { type: "block:unregistered", panelId: owner, entry });
        return { success: true };
    },
    "blocks:project-define": ({ panelId, project, name, icon, image }, ctx) => {
        const owner = ownNamespace(panelId, ctx);
        ownedElsewhere(blocksRegistry.defineProject(owner, { id: project, name, icon, image }, ctx.ws), conflict(`project "${project}"`, owner));
        ctx.broadcastEvent("blocks:registry-updated", { type: "project:defined", panelId: owner, project });
        return { success: true };
    },
    "blocks:project-remove": ({ panelId, project }, ctx) => {
        const owner = ownNamespace(panelId, ctx);
        ownedElsewhere(blocksRegistry.removeProject(owner, project, ctx.ws), conflict(`project "${project}"`, owner));
        ctx.broadcastEvent("blocks:registry-updated", { type: "project:removed", panelId: owner, project });
        return { success: true };
    },
    "blocks:projects": ({ panelId }) => ({ projects: blocksRegistry.listProjects(panelId) }),
    // an internal block is its panel's own, called by name: never listed,
    // so no toolbox, flow or agent is offered it
    "blocks:list": ({ panelId }) => ({ entries: listedBlocks(panelId) }),
    // TODO(remove after v0.7): a v0.5 Blocks panel still asks for templates in New project
    "blocks:templates": () => ({ templates: [] }),
    "blocks:call": ({ panelId, entry, request, callId, progress }, ctx) =>
        answeredAs(async () => {
            if (progress && callId === undefined) throw new InvalidParamsError("A call's progress is sent by its callId, so a call that asks for it names one");
            const calls = waitingOn(ctx.ws);
            if (callId !== undefined && calls.named.has(callId)) throw new InvalidParamsError(`A call named "${callId}" is still waiting on this connection`);
            const cancel = new AbortController();
            calls.all.add(cancel);
            if (callId !== undefined) calls.named.set(callId, cancel);
            if (ctx.ws.readyState !== WebSocket.OPEN) cancel.abort(new Error(STOPPED_WAITING));
            try {
                return await callBlock(ctx.engine, ctx.peers, panelId, entry, request ?? null, {
                    caller: ctx.callerPanelId(),
                    ws: ctx.ws,
                    signal: cancel.signal,
                    // how far it has come goes to this caller alone
                    ...(progress ? { onProgress: (done: number) => ctx.sendEvent("blocks:progress", { callId: callId!, progress: done }) } : {}),
                });
            } finally {
                calls.all.delete(cancel);
                if (callId !== undefined) calls.named.delete(callId);
            }
        }),
    // a panel lets go as itself; only a host (another computer's daemon) lets go for a panel it names
    "blocks:file-release": async ({ files, as }, ctx) => ({ released: await blockFilesFor(ctx.engine).release(files, ctx.callerPanelId() ?? as ?? null) }),
    "blocks:file-lend": ({ ref, panelId }, ctx) => blockFilesFor(ctx.engine).lend(ref, panelId),
    "blocks:secret-keep": ({ value }, ctx) => blockSecretsFor(ctx.engine).keep(value, ctx.callerPanelId()),
    "blocks:secret-read": ({ secret }, ctx) => ({ value: blockSecretsFor(ctx.engine).read(secret, ctx.callerPanelId()) }),
    "blocks:secret-release": async ({ secrets, as }, ctx) => ({ released: await blockSecretsFor(ctx.engine).release(secrets, ctx.callerPanelId() ?? as ?? null) }),
    "blocks:secret-lend": ({ secret, panelId }, ctx) => blockSecretsFor(ctx.engine).lend(secret, panelId),
    "blocks:cancel": ({ callId }, ctx) => {
        const cancel = waiting.get(ctx.ws)?.named.get(callId);
        cancel?.abort(new Error(STOPPED_WAITING));
        return { cancelled: cancel !== undefined };
    },
    // an event firing, or a value saying it changed: delivered to whoever
    // subscribed to "blocks:<panel>:<entry>"
    "blocks:emit": ({ panelId, entry, payload }, ctx) => {
        const owner = ownNamespace(panelId, ctx);
        const kind = entry.slice(entry.indexOf("/") + 1).split(".")[0];
        if (kind !== "event" && kind !== "value") {
            throw new InvalidParamsError(`Only events fire and only values change; "${entry}" is neither`);
        }
        // a file or a secret is given to whom a call hands it, and an event has no one to give it to
        if (blockFilesIn(payload).length) throw new InvalidParamsError("An event can't carry a file; give it from a command or a value");
        if (blockSecretsIn(payload).length) throw new InvalidParamsError("An event can't carry a secret; give it from a command or a value");
        ctx.broadcastEvent(`blocks:${owner}:${entry}`, payload ?? null);
        return { success: true };
    },
    // which of its events a flow listens for: a panel can leave undone what no one would hear
    "blocks:listened": ({ panelId }, ctx) => ({ entries: ctx.listened(ownNamespace(panelId, ctx)) }),
});
