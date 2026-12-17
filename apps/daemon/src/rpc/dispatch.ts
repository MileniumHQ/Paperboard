// Runs a daemon RPC: finds the action's handler, refuses a panel's scoped
// credential for a host action and a Cloud caller for one the table marks
// cloud: "deny", reads the params against the action's
// shape (PaperAPI's protocol/rpc.ts) and answers with what the handler returns.
import type { RpcContext } from "./context";
import { cloudAllows, isRpcAction, readParams, RPC, type RpcAction, type RpcParams, type RpcResult } from "@mileniumhq/paperapi/protocol";
import { Refusal, rpcErrorCode } from "./errors";
import { ErrorCode } from "../core/protocol";
import { requireHost } from "../security/principal";
import { remoteRefusalReason } from "../cloud/remoteDispatch";

export type RpcHandler<A extends RpcAction> = (params: RpcParams<A>, ctx: RpcContext, action: A) => Promise<RpcResult<A>> | RpcResult<A>;
export type RpcHandlers<A extends RpcAction> = { readonly [K in A]: RpcHandler<K> };

export interface RpcModule {
    /**
     * A table of handlers for different actions: each is written for its own
     * action, and answers with that action's params and result. One type
     * cannot say every action at once, so the table is held erased.
     */
    readonly handlers: Partial<Record<RpcAction, RpcHandler<RpcAction>>>;
    /**
     * What a failure without a message answers. A module that names one
     * answers its failures as they are, typed by their code; one that
     * doesn't lets them reach the socket's catch, which answers
     * "Request failed: <why>".
     */
    readonly failure?: () => string;
}

export function rpcModule<A extends RpcAction>(handlers: RpcHandlers<A>, failure?: () => string): RpcModule {
    return { handlers: handlers as Partial<Record<RpcAction, RpcHandler<RpcAction>>>, failure };
}

/** Answers an action one of the modules handles; false for any other. */
export function rpcDispatcher(modules: RpcModule[]) {
    const routes = new Map<RpcAction, { module: RpcModule; handler: RpcHandler<RpcAction> }>();
    for (const module of modules) {
        for (const [action, handler] of Object.entries(module.handlers)) {
            if (!isRpcAction(action) || !handler) throw new Error(`${action} is not a declared RPC action`);
            if (routes.has(action)) throw new Error(`${action} has two handlers`);
            routes.set(action, { module, handler });
        }
    }
    return async (action: unknown, id: unknown, params: unknown, ctx: RpcContext): Promise<boolean> => {
        const route = isRpcAction(action) ? routes.get(action) : undefined;
        if (!isRpcAction(action) || !route) return false;
        try {
            if (ctx.viaCloud && !cloudAllows(action)) throw new Refusal(remoteRefusalReason(action), ErrorCode.FORBIDDEN);
            if ("host" in RPC[action]) requireHost(ctx.callerPanelId(), action);
            ctx.reply(id, await route.handler(readParams(action, params), ctx, action));
        } catch (err) {
            if (err instanceof Refusal) ctx.reply(id, null, err.message, err.code);
            else if (route.module.failure === undefined) throw err;
            else ctx.reply(id, null, (err instanceof Error && err.message) || route.module.failure(), rpcErrorCode(err));
        }
        return true;
    };
}
