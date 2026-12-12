import type { Server } from "../../service/server";
import { parseProperties, extractServerPort } from "../../core/properties";
import { DEFAULT_MOTD } from "../../core/motd";
import type { GameServerState } from "../../service/types";
import { isServerSoftware } from "../../software/catalog";
import { PANEL_ID } from "../../service/types";
import { t } from "../../lang";

export { parseProperties };

export async function loadConfigAndProperties(
    ctx: Server,
): Promise<void> {
    const saved: Record<string, any> = ctx.settings;
    const patch: Partial<GameServerState> = {};
    // a software Paperboard doesn't run is a damaged setting, never shown as the default one
    if (isServerSoftware(saved?.software)) patch.serverSoftware = saved.software;
    else if (saved?.software !== undefined) throw new Error(t("games.minecraft.config.unknownSoftware", { software: JSON.stringify(saved.software) }));
    if (saved?.version) patch.serverVersion = saved.version;
    if (typeof saved?.ramGB === "number") patch.ramAllocation = saved.ramGB;

    // a moved run's end puts the chosen port back in the file
    await ctx.lifecycle.released;
    const propertiesContent = await ctx.files.read("server.properties", PANEL_ID);
    if (propertiesContent) {
        const props = parseProperties(propertiesContent);
        const port = extractServerPort(props);
        // While the server is up, serverPort is the one it started with.
        // Projecting the newly configured (not-yet-applied) value here made
        // Overview advertise a port the running server was not listening on
        // until the next restart.
        const status = ctx.state.serverStatus;
        const serverLive = status !== undefined && status !== "offline";
        if (port && !serverLive) patch.serverPort = port;
        // kept raw: the panel renders its § codes. A missing key is the
        // game's default; an empty one is an empty message.
        patch.serverMotd = props["motd"] ?? DEFAULT_MOTD;
    }
    ctx.setState(patch);
}

export async function updatePanelConfig(
    ctx: Server,
    patch: Record<string, unknown>,
): Promise<void> {
    await ctx.updateSettings(patch);
    await loadConfigAndProperties(ctx);
}
