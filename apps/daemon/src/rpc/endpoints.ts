import type { RpcContext } from "./context";
import { rpcModule } from "./dispatch";
import { resourcePanelId } from "../security/principal";
import { PAPERBOARD_ENDPOINTS_OWNER } from "@mileniumhq/paperapi/endpointManifest";
import { t } from "../lang";

const ownerOf = (owner: string, ctx: RpcContext) => (owner === PAPERBOARD_ENDPOINTS_OWNER ? owner : resourcePanelId(ctx.callerPanelId(), owner)!);

export const endpointsRpc = rpcModule({
    // a panel's own, or Paperboard's, which any caller may read
    "endpoints:get": async ({ owner, id }, ctx) => ({ url: await ctx.engine.endpoint(ownerOf(owner, ctx), id) }),
    // Settings: what every owner declares, and changing it, is the host's
    "endpoints:list": async (_, ctx) => ({ owners: await ctx.engine.listEndpoints() }),
    "endpoints:set": async ({ owner, id, url }, ctx) => ({ url: await ctx.engine.setEndpoint(owner, id, url) }),
}, () => t("rpc.endpointsFailed"));
