import type { Server } from "../../service/server";
import { minecraftSoftware } from "./index";
import { sharedCalls, type ServerCalls } from "../../service/calls";
import { sendServerCommand } from "../../service/lifecycle";
import {
    queryOnlinePlayers,
    queryPlayerStats,
    queryPlayerPositions,
    deletePlayerData,
    usernameFromUuid,
} from "../../service/players";
import {
    clearActiveIssue,
    killConflictingProcess,
    resetWorldFiles,
} from "../../service/diagnostics";
import { listInstalledPlugins, deletePlugin, recordPluginInstalls, uninstallAllPlugins, previewPluginInstall, installPluginVersion, installPluginBuild, pluginTarget, livePluginInstallDeps } from "../../service/plugins";
import {
    listWorldDirs,
    listWorlds,
    setActiveWorld,
    deleteActiveWorldDirs,
    type SetActiveWorldResult,
} from "../../service/worlds";
import { updatePanelConfig } from "./config";
import { PANEL_ID } from "../../service/types";
import { writeServerProperties } from "../../service/serverProperties";
import { listMapRegions, renderMapTile } from "../../service/map";
import { discardWorldTransfer, exportWorld, importWorld } from "../../service/worldTransfer";
import type { MapDimension } from "../../core/map";
import { listPlayerStats } from "../../service/playerStats";
import { answeredCommand, currentPlayerNames, listRoster, nameInAnswer, setPlayerFlag, type PlayerFlag } from "../../service/playerLists";
import { getHeadDataUrl } from "../../service/skins";
import { queryGamerules, setGamerule } from "../../service/gamerules";
import { readGameOptions, writeGameOptions } from "./gameOptions";
import { installServerSoftware, isInstallRunning, withInstallLock } from "./softwareInstall";
import { settleInterruptedWork } from "../../service/recovery";
import { readLoaderSettings, writeLoaderSetting } from "../../service/loaderSettings";
import { locateAddonConfig } from "../../service/addonConfig";
import { findCrossplayJars, prepareCrossplay, readBedrockNaming, readCrossplay, settleBedrockTransport, writeCrossplaySetting, type CrossplayView } from "../../service/crossplay";
import { CROSSPLAY, GEYSER_MODRINTH_ID } from "../../software/crossplay";
import { BEDROCK_PORT_NAME, NETHERNET_PORT_NAME } from "../../core/portNames";
import { pluginDirName } from "../../core/plugins";
import { resolveGeyserMCLatest } from "../../lib/geysermc";
import { claimBedrockPorts } from "../../service/ports";
import { livePortDeps } from "../../service/portDeps";
import { readServerIcon, removeServerIcon, setServerIcon } from "../../service/serverIcon";
import { liveInstallDeps } from "../../service/softwareInstallDeps";
import { installDatapack, listDatapacks, listDatapackVersions, removeDatapack } from "../../service/datapacks";
import { liveDatapackDeps } from "../../service/datapackDeps";
import {
    listResourcePackVersions,
    readResourcePack,
    removeResourcePack,
    selectCustomResourcePack,
    selectModrinthResourcePack,
} from "../../service/resourcepack";
import { liveResourcePackDeps } from "../../service/resourcepackDeps";
import { installModpack, listModpackVersions, readModpack, removeModpack } from "../../service/modpacks";
import { discardUpload, uploadDatapacks, uploadModpack, uploadPlugins } from "../../service/addonUploads";
import { liveUploadDeps } from "../../service/addonUploadDeps";
import { liveModpackDeps } from "../../service/modpackDeps";
import { assertPlayerName, assertSingleLine } from "../../core/players";
import { isServerSoftware, SOFTWARE } from "../../software/catalog";
import { INSTALL_OWNED_CONFIG_KEYS } from "../../software/installRecord";
import { providerFor } from "./providers";
import { isSupportedMcVersion, MIN_SUPPORTED_MC_VERSION, versionSupports } from "../../lib/versionProfile";
import { gamerulesFor } from "../../core/gamerules";

const loaderDeps = (ctx: Server) => ({ serverDir: () => ctx.root() });

// how Floodgate names Bedrock players here; null when it is not installed
const bedrockNaming = (ctx: Server) =>
    readBedrockNaming(minecraftSoftware(ctx.state.serverSoftware), loaderDeps(ctx));

// What the calls and the blocks of a Minecraft server both run.

// "Banned pxlkt: reason" and "Unbanned pxlkt" (1.12 adds "player")
async function banCommand(ctx: Server, verb: "ban" | "pardon", name: string, command: string): Promise<void> {
    const done = new RegExp(`\\b${verb === "ban" ? "Banned" : "Unbanned"} (player )?${nameInAnswer(name)}\\b`, "i");
    await answeredCommand(ctx, command, done, verb === "ban" ? `the ban of ${name}` : `the pardon of ${name}`, { list: "banned", name, on: verb === "ban" });
}

/** Kicks or bans a player, with the reason they see when one is given, once the server has; a ban once it has recorded it. */
export async function punishPlayer(ctx: Server, verb: "kick" | "ban", player: unknown, reason?: unknown): Promise<void> {
    const name = assertPlayerName(player);
    const why = reason ? assertSingleLine(String(reason).trim(), `${verb} reason`) : "";
    const command = why ? `${verb} ${name} ${why}` : `${verb} ${name}`;
    if (verb === "ban") await banCommand(ctx, "ban", name, command);
    // "Kicked pxlkt: reason"; 1.12 says "Kicked pxlkt from the game"
    else await answeredCommand(ctx, command, new RegExp(`\\bKicked ${nameInAnswer(name)}\\b`, "i"), `the kick of ${name}`);
}

/** Pardons or kills a player, once the server has; a pardon once it has recorded it. */
export async function playerCommand(ctx: Server, verb: "pardon" | "kill", player: unknown): Promise<void> {
    const name = assertPlayerName(player);
    if (verb === "pardon") await banCommand(ctx, "pardon", name, `pardon ${name}`);
    else await answeredCommand(ctx, `kill ${name}`, new RegExp(`\\bKilled ${nameInAnswer(name)}\\b`, "i"), `the kill of ${name}`);
}

/** Makes a player an operator or whitelisted, or takes it back; edits the lists' files while offline. */
export async function flagPlayer(ctx: Server, flag: PlayerFlag, player: unknown, on: boolean, uuid?: string): Promise<void> {
    await setPlayerFlag(ctx, await bedrockNaming(ctx), flag, player, on, uuid);
}

/** Makes a world the one the server starts with; a new name is made on the next start. */
export async function activateWorld(ctx: Server, levelName: unknown, seed?: string, createOnly = false): Promise<SetActiveWorldResult> {
    if (!levelName || typeof levelName !== "string") throw new Error("World name is required");
    const result = await setActiveWorld(ctx, levelName, seed, createOnly);
    return result;
}

/** Moves a world's folders to the trash. */
export async function removeWorld(ctx: Server, levelName: unknown): Promise<void> {
    if (!levelName || typeof levelName !== "string") throw new Error("World name is required");
    await deleteActiveWorldDirs(ctx, levelName);
}

/** Moves one plugin's jar to the trash. */
export async function removePlugin(ctx: Server, filename: unknown): Promise<void> {
    if (!filename || typeof filename !== "string") throw new Error("Filename is required");
    await deletePlugin(ctx, filename);
}

/**
 * Turns crossplay on or off, for the Crossplay tab and Blocks alike. On
 * installs whichever of Geyser and Floodgate is missing, as the Plugins tab
 * installs anything (checked and recorded, so updates show there), then has
 * Bedrock players log in through Floodgate and claims their ports. Off moves
 * both jars to the trash and gives the ports back; their settings folders
 * stay, so turning it back on keeps them.
 */
export async function setCrossplay(ctx: Server, on: unknown): Promise<CrossplayView> {
    if (typeof on !== "boolean") throw new Error("Say whether crossplay is on or off");
    if (isInstallRunning(ctx)) throw new Error(`A server install is running; turn crossplay ${on ? "on" : "off"} once it finishes.`);
    const software = minecraftSoftware(ctx.state.serverSoftware);
    const platform = CROSSPLAY[software];
    if (!platform) throw new Error(`Crossplay needs Paper, Fabric or NeoForge, not ${SOFTWARE[software].name}.`);
    const jars = await findCrossplayJars(software, loaderDeps(ctx));
    if (!on) {
        if (jars.geyser) await deletePlugin(ctx, jars.geyser);
        if (jars.floodgate) await deletePlugin(ctx, jars.floodgate);
        await ctx.ports.release(BEDROCK_PORT_NAME);
        await ctx.ports.release(NETHERNET_PORT_NAME);
        return readCrossplay(software, loaderDeps(ctx));
    }
    const target = pluginTarget(ctx.state);
    if (!jars.geyser) await installPluginBuild(GEYSER_MODRINTH_ID, undefined, target, livePluginInstallDeps(ctx));
    if (!jars.floodgate) {
        const floodgate = platform.floodgate;
        if (floodgate.kind === "modrinth") await installPluginBuild(floodgate.projectId, undefined, target, livePluginInstallDeps(ctx));
        else {
            const { kind, project, platform: build, filename } = floodgate;
            const latest = await resolveGeyserMCLatest({ kind, project, platform: build }, filename);
            await ctx.files.download({ url: latest.url, targetPath: `${pluginDirName(software)}/${latest.filename}`, sha256: latest.sha256, appId: PANEL_ID });
            await recordPluginInstalls(ctx, {
                set: { [latest.filename]: { projectId: project, slug: project, version: latest.versionNumber, title: "Floodgate", source: { kind, project, platform: build } } },
            });
        }
    }
    await prepareCrossplay(software, loaderDeps(ctx));
    await claimBedrockPorts(software, livePortDeps(ctx));
    return readCrossplay(software, loaderDeps(ctx));
}

/** Installs a server software for a Minecraft version over the stopped server; a `signal` that aborts stops its download. */
export async function installVersion(ctx: Server, rawSoftware: unknown, rawVersion: unknown, signal?: AbortSignal) {
    if (!isServerSoftware(rawSoftware)) {
        throw new Error(`Unknown server software: ${JSON.stringify(rawSoftware)}`);
    }
    const version = assertSingleLine(rawVersion, "version", 64);
    if (!isSupportedMcVersion(version)) {
        throw new Error(
            `Minecraft ${version} is below Paperboard's minimum supported version (${MIN_SUPPORTED_MC_VERSION}).`,
        );
    }
    // the owner enforces offline, not just the button
    if (ctx.state.serverStatus !== "offline") {
        throw new Error("Stop the server before switching versions");
    }
    const outcome = await installServerSoftware(ctx, rawSoftware, version, liveInstallDeps(ctx, signal));
    return outcome;
}

/** The name the server's player files give a UUID. */
export async function playerForUuid(ctx: Server, uuid: unknown): Promise<string> {
    if (!uuid || typeof uuid !== "string") throw new Error("UUID is required");
    const name = await usernameFromUuid(ctx, uuid);
    if (!name) throw new Error(`No username on file for UUID ${uuid}`);
    return name;
}

// option list for a gamerule's name input: every rule the server's version
// knows, so a block can never send a rule the server has never heard of
export function gameruleNameOptions(version: string): { label: string; value: string }[] {
    return gamerulesFor(version).map((rule) => ({ label: rule.name, value: rule.name }));
}

export const minecraftCalls: ServerCalls = {
    ...sharedCalls,
    setActiveWorld: (ctx: Server, inputs: { levelName: string; seed?: string; createOnly?: boolean }) =>
        activateWorld(ctx, inputs?.levelName, inputs?.seed, inputs?.createOnly === true),
    setGamerule: (ctx: Server, inputs: { name?: string; value?: string }) => {
        if (!inputs?.name || !inputs?.value) throw new Error("Game rule name and value are required");
        return setGamerule(ctx, inputs.name, inputs.value);
    },
    deleteWorld: async (ctx: Server, inputs: { levelName: string }) => {
        await removeWorld(ctx, inputs?.levelName);
        return true;
    },
    deletePlugin: async (ctx: Server, inputs: { filename: string }) => {
        await removePlugin(ctx, inputs?.filename);
        return true;
    },
    kickPlayer: async (
        ctx: Server,
        inputs: { player: string; reason?: string },
    ) => {
        await punishPlayer(ctx, "kick", inputs?.player, inputs?.reason);
        return true;
    },
    banPlayer: async (
        ctx: Server,
        inputs: { player: string; reason?: string },
    ) => {
        await punishPlayer(ctx, "ban", inputs?.player, inputs?.reason);
        return true;
    },
    // player-flag calls: every one validates at this boundary — the UI
    // may never compose console commands from raw player names. Validated
    // kick/ban above set the pattern; op/deop/whitelist/pardon/kill follow it.
    // Op and whitelist also work while the server is stopped: setPlayerFlag
    // edits ops.json / whitelist.json then.
    opPlayer: async (ctx: Server, inputs: { player: string; uuid?: string }) => {
        // uuid is an optional input for the panel's own roster
        await flagPlayer(ctx, "op", inputs?.player, true, inputs?.uuid);
        return true;
    },
    deopPlayer: async (ctx: Server, inputs: { player: string; uuid?: string }) => {
        // uuid is an optional input for the panel's own roster
        await flagPlayer(ctx, "op", inputs?.player, false, inputs?.uuid);
        return true;
    },
    whitelistPlayer: async (ctx: Server, inputs: { player: string; uuid?: string }) => {
        // uuid is an optional input for the panel's own roster
        await flagPlayer(ctx, "whitelist", inputs?.player, true, inputs?.uuid);
        return true;
    },
    unwhitelistPlayer: async (ctx: Server, inputs: { player: string; uuid?: string }) => {
        // uuid is an optional input for the panel's own roster
        await flagPlayer(ctx, "whitelist", inputs?.player, false, inputs?.uuid);
        return true;
    },
    pardonPlayer: async (ctx: Server, inputs: { player: string }) => {
        await playerCommand(ctx, "pardon", inputs?.player);
        return true;
    },
    killPlayer: async (ctx: Server, inputs: { player: string }) => {
        await playerCommand(ctx, "kill", inputs?.player);
        return true;
    },
    // every call on the panel's contract is answered here, so a missing
    // one is a contract-test failure, not a silent no-op
    killConflictingProcess: async (
        ctx: Server,
        inputs: { port?: string },
    ) => {
        // a failed kill throws why
        await killConflictingProcess(ctx, inputs?.port);
    },
    resetWorldFiles: (ctx: Server) => resetWorldFiles(ctx),
    clearActiveIssue: async (ctx: Server) => {
        clearActiveIssue(ctx);
        return true;
    },
    retryRecovery: async (ctx: Server) => {
        if (isInstallRunning(ctx)) throw new Error("An install is running; retry when it finishes.");
        const settled = await settleInterruptedWork(ctx);
        if (!settled) throw new Error(ctx.state.recoveryBlock ?? "The interrupted work could not be cleaned up.");
        return true;
    },
    writeServerProperties: async (ctx: Server, inputs: { values: Record<string, string> }) => {
        await writeServerProperties(ctx, inputs.values);
        return true;
    },
    updatePanelConfig: async (
        ctx: Server,
        inputs: { patch?: Record<string, unknown> },
    ) => {
        const patch = inputs?.patch ?? {};
        // what is installed is written by install-server-version alone:
        // a patch claiming another software or launch would make the
        // panel launch and later delete files it never installed
        for (const key of INSTALL_OWNED_CONFIG_KEYS) {
            if (Object.prototype.hasOwnProperty.call(patch, key)) {
                throw new Error(`"${key}" is set by installing a server version, not by a config patch`);
            }
        }
        await updatePanelConfig(ctx, patch);
        return true;
    },
    listWorldDirs: async (ctx) => {
        return listWorldDirs(ctx);
    },
    exportWorld: async (ctx, inputs) => exportWorld(ctx, inputs?.levelName),
    importWorld: async (ctx, inputs) => importWorld(ctx, inputs?.file, inputs?.levelName),
    discardWorldTransfer: async (ctx, inputs) => {
        await discardWorldTransfer(ctx, inputs?.file);
        return true;
    },
    listWorlds: async (ctx) => {
        return listWorlds(ctx);
    },
    installServerVersion: async (
        ctx: Server,
        inputs: { software: string; version: string },
    ) => {
        return installVersion(ctx, inputs?.software, inputs?.version);
    },
    // fetched here, not in the panel page: upstream indexes such as
    // files.minecraftforge.net send no CORS headers, and the service
    // already owns every other call to these hosts
    listSoftwareVersions: async (ctx: Server, inputs: { software?: string }) => {
        const software = inputs?.software;
        if (!isServerSoftware(software)) {
            throw new Error(`Unknown server software: ${JSON.stringify(software)}`);
        }
        return providerFor(software).listVersions();
    },
    readLoaderSettings: async (ctx: Server) =>
        readLoaderSettings(minecraftSoftware(ctx.state.serverSoftware), loaderDeps(ctx)),
    writeLoaderSetting: async (ctx: Server, inputs: { id?: string; value?: string }) => {
        if (isInstallRunning(ctx)) {
            throw new Error("A server install is running; change loader settings once it finishes.");
        }
        return writeLoaderSetting(minecraftSoftware(ctx.state.serverSoftware), inputs?.id, inputs?.value, loaderDeps(ctx));
    },
    readCrossplay: async (ctx: Server) => {
        const software = minecraftSoftware(ctx.state.serverSoftware);
        // a Geyser set up before Paperboard let RakNet clients in shows,
        // and gets on its next start, the setup it would get today
        if (!isInstallRunning(ctx) && (await findCrossplayJars(software, loaderDeps(ctx))).geyser) {
            await settleBedrockTransport(software, loaderDeps(ctx));
        }
        return readCrossplay(software, loaderDeps(ctx));
    },
    writeCrossplaySetting: async (ctx: Server, inputs: { id?: string; value?: string }) => {
        if (isInstallRunning(ctx)) {
            throw new Error("A server install is running; change crossplay settings once it finishes.");
        }
        return writeCrossplaySetting(minecraftSoftware(ctx.state.serverSoftware), inputs?.id, inputs?.value, loaderDeps(ctx));
    },
    setCrossplay: async (ctx: Server, inputs: { on?: boolean }) => setCrossplay(ctx, inputs?.on),
    readServerIcon: async (ctx) => readServerIcon(loaderDeps(ctx)),
    setServerIcon: async (ctx, inputs) => setServerIcon(inputs?.png, loaderDeps(ctx)),
    removeServerIcon: async (ctx) => {
        await removeServerIcon(loaderDeps(ctx));
        return true;
    },
    locateAddonConfig: async (ctx: Server, inputs: { filename?: string }) =>
        locateAddonConfig(inputs?.filename, minecraftSoftware(ctx.state.serverSoftware), loaderDeps(ctx)),
    listMapRegions: async (ctx: Server) => {
        return listMapRegions(ctx);
    },
    renderMapTile: async (
        ctx: Server,
        inputs: { dimension: string; rx: number; rz: number; since?: number },
    ) => {
        return renderMapTile(
            ctx,
            inputs?.dimension as MapDimension,
            Number(inputs?.rx),
            Number(inputs?.rz),
            typeof inputs?.since === "number" ? inputs.since : undefined,
        );
    },
    listInstalledPlugins: async (ctx: Server) => {
        return listInstalledPlugins(ctx);
    },
    recordPluginInstalls: async (ctx: Server, inputs: { set?: unknown; remove?: unknown }) => {
        await recordPluginInstalls(ctx, inputs);
        return true;
    },
    previewPluginInstall: (ctx: Server, inputs: Parameters<typeof previewPluginInstall>[0]) =>
        previewPluginInstall(inputs ?? {}, pluginTarget(ctx.state), livePluginInstallDeps(ctx)),
    installPluginVersion: (ctx: Server, inputs: Parameters<typeof installPluginVersion>[0]) =>
        installPluginVersion(inputs ?? {}, pluginTarget(ctx.state), livePluginInstallDeps(ctx)),
    uninstallAllPlugins: async (ctx: Server) => {
        return uninstallAllPlugins(ctx);
    },
    listDatapacks: async (ctx: Server) => listDatapacks(liveDatapackDeps(ctx)),
    listDatapackVersions: async (ctx: Server, inputs: { projectId?: string }) =>
        listDatapackVersions(inputs?.projectId, ctx.state.serverVersion, liveDatapackDeps(ctx)),
    installDatapack: async (ctx: Server, inputs: { projectId?: string; versionId?: string }) => {
        if (!versionSupports(ctx.state.serverVersion, "datapacks")) {
            throw new Error("Datapacks need Minecraft 1.13 or newer.");
        }
        return installDatapack(
            { projectId: inputs?.projectId, versionId: inputs?.versionId },
            ctx.state.serverVersion,
            liveDatapackDeps(ctx),
        );
    },
    removeDatapack: async (ctx: Server, inputs: { name?: string }) => {
        await removeDatapack(inputs?.name, liveDatapackDeps(ctx));
        return true;
    },
    readResourcePack: async (ctx: Server) => readResourcePack(liveResourcePackDeps(ctx)),
    listResourcePackVersions: async (ctx: Server, inputs: { projectId?: string }) =>
        listResourcePackVersions(inputs?.projectId, ctx.state.serverVersion, liveResourcePackDeps(ctx)),
    selectResourcePack: async (
        ctx: Server,
        inputs: { projectId?: string; versionId?: string; url?: string },
    ) => {
        const deps = liveResourcePackDeps(ctx);
        if (inputs?.projectId && inputs?.url) throw new Error("Choose a Modrinth pack or a URL, not both");
        if (inputs?.url) return selectCustomResourcePack({ url: inputs.url }, deps);
        return selectModrinthResourcePack(
            { projectId: inputs?.projectId, versionId: inputs?.versionId },
            ctx.state.serverVersion,
            deps,
        );
    },
    removeResourcePack: async (ctx: Server) => {
        await removeResourcePack(liveResourcePackDeps(ctx));
        return true;
    },
    readModpack: async (ctx) => ({ modpack: await readModpack(liveModpackDeps(ctx)) }),
    listModpackVersions: (ctx, { projectId }) => listModpackVersions(projectId, minecraftSoftware(ctx.state.serverSoftware), liveModpackDeps(ctx)),
    installModpack: async (ctx, { projectId, versionId }) => {
        // checked and claimed with no await between: a start cannot slip in
        if (ctx.state.serverStatus !== "offline") {
            throw new Error("Stop the server before installing a modpack");
        }
        return withInstallLock(ctx, () => installModpack({ projectId, versionId }, minecraftSoftware(ctx.state.serverSoftware), liveModpackDeps(ctx)));
    },
    removeModpack: async (ctx) => {
        if (ctx.state.serverStatus !== "offline") {
            throw new Error("Stop the server before removing the modpack");
        }
        return withInstallLock(ctx, () => removeModpack(liveModpackDeps(ctx)));
    },
    uploadPlugins: async (ctx: Server, inputs: { stage?: string }) =>
        withInstallLock(ctx, () => uploadPlugins(inputs?.stage, minecraftSoftware(ctx.state.serverSoftware), liveUploadDeps(ctx))),
    uploadDatapacks: async (ctx: Server, inputs: { stage?: string }) => {
        if (!versionSupports(ctx.state.serverVersion, "datapacks")) {
            throw new Error("Datapacks need Minecraft 1.13 or newer.");
        }
        return withInstallLock(ctx, () => uploadDatapacks(inputs?.stage, liveUploadDeps(ctx)));
    },
    uploadModpack: async (ctx: Server, inputs: { stage?: string }) => {
        if (ctx.state.serverStatus !== "offline") {
            throw new Error("Stop the server before installing a modpack");
        }
        const outcome = await withInstallLock(ctx, () => uploadModpack(inputs?.stage, minecraftSoftware(ctx.state.serverSoftware), liveModpackDeps(ctx)));
        return outcome;
    },
    discardAddonUpload: async (ctx: Server, inputs: { stage?: string }) => {
        await discardUpload(inputs?.stage, liveUploadDeps(ctx));
        return true;
    },
    deletePlayerData: async (
        ctx: Server,
        // uuid stays an optional input for the panel's own player
        // list; flow authors only ever name a player
        inputs: { player: string; uuid?: string },
    ) => {
        await deletePlayerData(ctx, inputs?.player, inputs?.uuid);
        return true;
    },
    getPlayerSkin: async (
        ctx: Server,
        inputs: { player?: string; uuid?: string; size?: number },
    ) => {
        return getHeadDataUrl(ctx, {
            name: inputs?.player,
            uuid: inputs?.uuid,
            size: inputs?.size,
            naming: () => bedrockNaming(ctx),
        });
    },
    queryPlayerStats: async (
        ctx: Server,
        inputs: { player: string },
    ) => {
        queryPlayerStats(ctx, inputs?.player);
        return true;
    },
    queryOnlinePlayers: async (ctx: Server) => {
        queryOnlinePlayers(ctx);
        return true;
    },
    queryPlayerPositions: async (ctx: Server) => {
        queryPlayerPositions(ctx);
        return true;
    },
    listRoster: async (ctx) => listRoster(ctx),
    currentPlayerNames: async (ctx: Server, inputs: { uuids?: unknown }) =>
        currentPlayerNames(ctx, inputs?.uuids, await bedrockNaming(ctx)),
    readBedrockNaming: async (ctx: Server) => bedrockNaming(ctx),
    listPlayerStats: async (ctx: Server) => {
        return listPlayerStats(ctx);
    },
    // game rules: the service owns the console and the config, so the UI
    // never writes gamerule commands itself — offline edits persist and
    // re-apply at next boot instead of looking applied and vanishing
    queryGamerules: async (ctx: Server) => {
        const names = gameruleNameOptions(ctx.state.serverVersion).map(
            (option) => option.value,
        );
        return queryGamerules(ctx, names);
    },
    readGameOptions: (ctx: Server) => readGameOptions(ctx),
    writeGameOptions: (ctx: Server, inputs: { patch?: unknown }) => writeGameOptions(ctx, inputs?.patch),
};

