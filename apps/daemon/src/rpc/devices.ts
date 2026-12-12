// The storage devices plugged into this computer, for any panel and the
// shell: each says the computer it's in, so a list of every computer's is one list.
import type { RpcContext } from "./context";
import { rpcModule } from "./dispatch";
import { Refusal } from "./errors";
import { devices } from "../system/devices";
import { t } from "../lang";

function thisComputer(ctx: RpcContext): string {
    if (!ctx.peers) throw new Refusal(t("devices.noPeers"));
    return ctx.peers.ownId();
}

export const devicesRpc = rpcModule(
    {
        "devices:list": async (_, ctx) => {
            const computer = thisComputer(ctx);
            return { devices: (await devices.list()).map((device) => ({ ...device, computer })) };
        },
        "devices:eject": async ({ id }) => {
            await devices.eject(id);
            return { success: true };
        },
    },
    () => t("rpc.devicesFailed"),
);
