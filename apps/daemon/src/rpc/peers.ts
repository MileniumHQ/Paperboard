// The computers this one is paired with. What this computer keeps of them is
// for its own app alone: a peer's token never reads or changes it, and may
// only join, hand its lines over and be called back.
import type { RpcContext } from "./context";
import { rpcModule } from "./dispatch";
import { resourcePanelId } from "../security/principal";
import { forbidden, Refusal } from "./errors";
import { isHomeLayout } from "../peers/homeLine";
import { t } from "../lang";

function peersFor(ctx: RpcContext) {
    if (!ctx.peers) throw new Refusal("This daemon keeps no peers");
    return ctx.peers;
}

const ownerOf = (panelId: string, ctx: RpcContext) => resourcePanelId(ctx.callerPanelId(), panelId)!;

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
    "computers:list": (_, ctx) => ({ computers: peersFor(ctx).computers() }),
    "shared:list": ({ panelId }, ctx) => ({ values: peersFor(ctx).shared(ownerOf(panelId, ctx)) }),
    "shared:set": ({ panelId, field, name, value }, ctx) => {
        peersFor(ctx).setShared(ownerOf(panelId, ctx), field, name, value);
        return { success: true };
    },
    "home:get": (_, ctx) => {
        const peers = peersFor(ctx);
        return { layouts: peers.home(), computerId: peers.ownId() };
    },
    "home:set": ({ layout, value }, ctx) => {
        if (!isHomeLayout(layout)) throw new Refusal(`Home has no "${String(layout).slice(0, 64)}" layout`);
        peersFor(ctx).setHome(layout, value);
        return { success: true };
    },
    "peer:list": (_, ctx, action) => ({ ...own(ctx, action).peers(), open: ctx.networkOpen() }),
    "peer:invite": (_, ctx, action) => own(ctx, action).invite(),
    "peer:code-show": (_, ctx, action) => own(ctx, action).showCode(),
    "peer:code-status": (_, ctx, action) => own(ctx, action).codeStatus(),
    "peer:code-hide": (_, ctx, action) => {
        own(ctx, action).hideCode();
        return { success: true };
    },
    "peer:keep": async ({ answer, cert, host, address, port }, ctx, action) => ({ id: await own(ctx, action).keep(answer, cert, { host, address, port }) }),
    "peer:abandon": async ({ joined }, ctx, action) => {
        await own(ctx, action).abandon(joined && { cert: joined.cert, where: { host: joined.host, address: joined.address, port: joined.port } });
        return { success: true };
    },
    "peer:set-icon": ({ cert, icon }, ctx, action) => {
        own(ctx, action).setIcon(cert, icon);
        return { success: true };
    },
    "peer:rename": ({ cert, name }, ctx, action) => {
        own(ctx, action).rename(cert, name);
        return { success: true };
    },
    "peer:remove": ({ cert }, ctx, action) => {
        own(ctx, action).remove(cert);
        return { success: true };
    },
    "peer:moved": ({ cert, host, address, port }, ctx, action) => {
        own(ctx, action).moved(cert, { host, address, port });
        return { success: true };
    },
    "peer:group": (_, ctx, action) => ({ computers: paired(ctx, action).peers.group() }),
    "peer:join": ({ from, lines }, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        const answer = peers.join(from, lines, ctx.remoteAddress);
        peers.spent(token);
        return answer;
    },
    "peer:sync": ({ lines, cloud, join, link }, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        return peers.sync(token, lines, ctx.remoteAddress, cloud, { join, link });
    },
    "peer:panels": ({ fingerprints }, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        return peers.differing(token, fingerprints);
    },
    "peer:panel": ({ panelId, list }, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        return peers.exchange(token, panelId, list);
    },
    "peer:call-back": (_, ctx, action) => {
        const { peers, token } = paired(ctx, action);
        return peers.callBack(token);
    },
}, () => t("rpc.pairingFailed"));
