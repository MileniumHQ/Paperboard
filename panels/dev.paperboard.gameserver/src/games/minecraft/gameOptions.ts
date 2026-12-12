import type { Server } from "../../service/server";

import { applyRuntimeProperties } from "../../service/runtimeProperties";
import { readServerProperties, writeServerProperties } from "../../service/serverProperties";
import { validateOptions } from "../options";
import { fromProperty, minecraftOptions, RAM_OPTION, toProperty } from "./options";
import { loadConfigAndProperties } from "./config";
import { chosenJavaPort } from "./ports";
import { t } from "../../lang";

/** Every option this version has, from server.properties and the server's settings; a key not in the file reads as its default. */
export async function readGameOptions(ctx: Server): Promise<Record<string, unknown>> {
    await ctx.lifecycle.released;
    const read = await readServerProperties(ctx);
    // a run on a moved port may have saved that port into the file
    const properties: Record<string, string | undefined> = { ...read, "server-port": chosenJavaPort(read["server-port"], ctx.state.portMoves) };
    const saved = ctx.settings;
    const values: Record<string, unknown> = {};
    for (const field of minecraftOptions(ctx.state.serverVersion)) {
        if (field.kind === "secret") continue;
        if (field.id === RAM_OPTION) values[field.id] = saved.ramGB ?? field.default;
        else values[field.id] = properties[field.id] === undefined ? field.default : fromProperty(field, properties[field.id]!);
    }
    return values;
}

/**
 * Saves an options patch. server.properties keeps every key it already had;
 * difficulty and game mode reach a running server at once (offline, they wait
 * for its next start), the rest apply when it starts.
 */
export async function writeGameOptions(ctx: Server, patch: unknown): Promise<Record<string, unknown>> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error(t("games.shared.optionsPatchRequired"));
    const fields = minecraftOptions(ctx.state.serverVersion);
    const checked = validateOptions(fields, "Minecraft", patch as Record<string, unknown>);
    const { [RAM_OPTION]: ram, ...properties } = checked;
    if (ram !== undefined) await ctx.updateSettings({ ramGB: ram });
    if (Object.keys(properties).length > 0) {
        const changed = Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, toProperty(value)]));
        const saved = await writeServerProperties(ctx, changed);
        // a game mode change needs force-gamemode to decide whether online players change too
        if (changed.gamemode !== undefined) changed["force-gamemode"] = saved["force-gamemode"] ?? "false";
        await applyRuntimeProperties(ctx, changed);
    }
    await loadConfigAndProperties(ctx);
    return readGameOptions(ctx);
}
