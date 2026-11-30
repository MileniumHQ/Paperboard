// Pairing both ways. What this computer keeps of its peers (their tokens and
// certificates) is for its own app alone: a peer's token never reads or
// changes it, and may only introduce and be called back.
import type { RpcContext } from "./context";
import { rpcModule } from "./dispatch";
import { forbidden, Refusal } from "./errors";

function peersFor(ctx: RpcContext) {
    if (!ctx.peers) throw new Refusal("This daemon keeps no peers");
    return ctx.peers;
}

function own(ctx: RpcContext, action: string) {
    if (!ctx.isOwnHost()) throw forbidden(`${action} needs this computer's own host credential (local/crane.json)`);
    return peersFor(ctx);
}

function paired(ctx: RpcContext, action: string) {
    const token = ctx.callerToken();
    if (!token || ctx.isOwnHost()) throw forbidden(`${action} is for a computer that paired here`);
    return { peers: peersFor(ctx), token };
}

export const peersRpc = rpcModule({
    "peer:list": (_, ctx, action) => ({ ...own(ctx, action).list(), open: ctx.networkOpen() }),
    "peer:invite": (_, ctx, action) => own(ctx, action).invite(),
    "peer:code-show": (_, ctx, action) => own(ctx, action).showCode(),
    "peer:code-status": (_, ctx, action) => own(ctx, action).codeStatus(),
    "peer:code-hide": (_, ctx, action) => {
        own(ctx, action).hideCode();
        return { success: true };
    },
    "peer:keep": ({ peer, issued }, ctx, action) => {
        own(ctx, action).keep(peer, issued);
        return { success: true };
    },
    "peer:abandon": async ({ other }, ctx, action) => {
        await own(ctx, action).abandon(other);
        return { success: true };
    },
    "peer:forget": async ({ computer }, ctx, action) => {
        await own(ctx, action).forget(computer);
        return { success: true };
    },
    "peer:moved": ({ cert, host, address, port }, ctx, action) => {
        own(ctx, action).moved(cert, { host, address, port });
        return { success: true };
    },
    "peer:introduce": ({ from }, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        peers.introduce(from, token, ctx.remoteAddress);
        return { success: true };
    },
    "peer:call-back": (_, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        return peers.callBack(token);
    },
}, "Pairing failed");
