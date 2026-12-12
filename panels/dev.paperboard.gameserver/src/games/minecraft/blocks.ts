// Minecraft's own blocks, beside the ones every game shares (service/blocks.ts).
// Each runs what the matching call runs, from calls.ts.
import type { Server } from "../../service/server";
import type { BlockCommandDefinition, BlockSet, BlockTypeDefinition, BlockValueDefinition } from "../../service/api";
import { needsCall, playerEvents, runGameCall } from "../../service/blocks";
import { listListed } from "../../service/playerLists";
import { listPlayerStats } from "../../service/playerStats";
import { listWorlds, resolveLevelName } from "../../service/worlds";
import { installPluginBuild, listInstalledPlugins, livePluginInstallDeps, pluginBuilds, pluginTarget, uninstallAllPlugins } from "../../service/plugins";
import { deletePlayerData } from "../../service/players";
import { setGamerule } from "../../service/gamerules";
import type { PlayerStatSummary } from "../../core/playerStats";
import { gamerulesFor } from "../../core/gamerules";
import { isServerSoftware, SOFTWARE_IDS } from "../../software/catalog";
import { SOFTWARE_NAMES } from "../../lib/software";
import {
    activateWorld,
    flagPlayer,
    installVersion,
    playerCommand,
    playerForUuid,
    punishPlayer,
    removePlugin,
    removeWorld,
} from "./calls";
import { resetWorldFiles } from "../../service/diagnostics";
import type { BlockChoice, BlockInputDefinition } from "@mileniumhq/paperapi";
import { fileBlocks } from "./fileBlocks";
import { loaderBlocks } from "./loaderBlocks";
import { mergeBlocks } from "../../service/blocks";
import { t } from "../../lang";


/** Minecraft's types, beside the shared ones (its worlds are the shared World); the panel registers them. */
export const minecraftBlockTypes: BlockTypeDefinition[] = [
    {
        id: "plugin",
        name: t("games.minecraft.blocks.plugin.name"),
        icon: "extension",
        base: "object",
        fields: {
            file: { type: "text", name: t("games.minecraft.blocks.plugin.fields.file.name") },
            name: { type: "text", name: t("games.minecraft.blocks.plugin.fields.name.name") },
            version: { type: "text", name: t("games.minecraft.blocks.plugin.fields.version.name"), description: t("games.minecraft.blocks.plugin.fields.version.description") },
        },
    },
    {
        id: "datapack",
        name: t("games.minecraft.blocks.datapack.name"),
        icon: "deployed_code",
        base: "object",
        fields: {
            name: { type: "text", name: t("games.minecraft.blocks.datapack.fields.name.name"), description: t("games.minecraft.blocks.datapack.fields.name.description") },
            title: { type: "text", name: t("games.minecraft.blocks.datapack.fields.title.name"), description: t("games.minecraft.blocks.datapack.fields.title.description") },
            version: { type: "text", name: t("games.minecraft.blocks.datapack.fields.version.name"), description: t("games.minecraft.blocks.datapack.fields.version.description") },
        },
    },
    {
        id: "modpack",
        name: t("games.minecraft.blocks.modpack.name"),
        icon: "package_2",
        base: "object",
        fields: {
            title: { type: "text", name: t("games.minecraft.blocks.modpack.fields.title.name") },
            version: { type: "text", name: t("games.minecraft.blocks.modpack.fields.version.name") },
            minecraft: { type: "text", name: t("games.minecraft.blocks.modpack.fields.minecraft.name") },
        },
    },
    {
        id: "player-statistics",
        name: t("games.minecraft.blocks.playerStatistics.name"),
        icon: "leaderboard",
        base: "object",
        fields: {
            player: { type: "player", name: t("games.minecraft.blocks.playerStatistics.fields.player.name") },
            "play-time": { type: "duration", name: t("games.minecraft.blocks.playerStatistics.fields.playTime.name") },
            deaths: { type: "number", name: t("games.minecraft.blocks.playerStatistics.fields.deaths.name") },
            "mob-kills": { type: "number", name: t("games.minecraft.blocks.playerStatistics.fields.mobKills.name") },
            "player-kills": { type: "number", name: t("games.minecraft.blocks.playerStatistics.fields.playerKills.name") },
            jumps: { type: "number", name: t("games.minecraft.blocks.playerStatistics.fields.jumps.name") },
            "blocks-mined": { type: "number", name: t("games.minecraft.blocks.playerStatistics.fields.blocksMined.name") },
            distance: { type: "number", name: t("games.minecraft.blocks.playerStatistics.fields.distance.name") },
        },
    },
];

// a tick is 50 ms; the stats count distance in centimetres, a block is a metre
const statisticsValue = (stats: PlayerStatSummary) => ({
    player: stats.name,
    "play-time": stats.playTimeTicks * 50,
    deaths: stats.deaths,
    "mob-kills": stats.mobKills,
    "player-kills": stats.playerKills,
    jumps: stats.jumps,
    "blocks-mined": stats.blocksMined,
    distance: stats.distanceCm / 100,
});

const player = { type: "player", get name() { return t("games.minecraft.blocks.playerInput"); } } as const;

/** Each version once, by its number: the newest first, as Modrinth lists them. */
const versionChoices = (versions: readonly { versionNumber: string }[]): BlockChoice[] =>
    [...new Set(versions.map((v) => v.versionNumber))].map((number) => ({ label: number, value: number }));

/**
 * A Modrinth project's version, picked from the ones it has for this server
 * once the project is named beside it; the newest when left out.
 */
function versionInput(project: string, list: (project: string) => Promise<readonly { versionNumber: string }[]>): BlockInputDefinition {
    return {
        type: "text",
        name: t("games.minecraft.blocks.versionInput.name"),
        optional: true,
        description: t("games.minecraft.blocks.versionInput.description"),
        choices: async (_ctx, inputs) => (typeof inputs[project] === "string" ? versionChoices(await list(inputs[project] as string)) : []),
        follows: [project],
    };
}

/** The version numbered `number` of those listed, or the newest without one; throws naming what has none. */
function pickVersion<T extends { versionNumber: string }>(versions: readonly T[], number: string | undefined, what: string): T {
    const picked = number === undefined ? versions[0] : versions.find((v) => v.versionNumber === number);
    if (!picked) throw new Error(number === undefined ? t("games.minecraft.blocks.noVersion", { what }) : t("games.minecraft.blocks.noVersionNumbered", { what, number }));
    return picked;
}

/** Commands that do one thing to one player. */
function playerCommands(ctx: Server): BlockCommandDefinition[] {
    const simple = (id: string, name: string, icon: string, text: string, run: (player: string) => Promise<void>): BlockCommandDefinition => ({
        id, name, category: t("blocks.categories.players"), icon, text, inputs: { player }, run: ({ player }: { player: string }) => run(player),
    });
    const withReason = (verb: "kick" | "ban", name: string, icon: string, description: string): BlockCommandDefinition => ({
        id: `${verb}-player`,
        name,
        category: t("blocks.categories.players"),
        icon,
        description,
        text: verb === "kick" ? t("games.minecraft.blocks.kickPlayer.text") : t("games.minecraft.blocks.banPlayer.text"),
        inputs: { player, reason: { type: "text", name: t("games.minecraft.blocks.reasonInput"), optional: true } },
        run: ({ player, reason }: { player: string; reason?: string }) => punishPlayer(ctx, verb, player, reason),
    });
    return [
        withReason("kick", t("games.minecraft.blocks.kickPlayer.name"), "person_remove", t("games.minecraft.blocks.kickPlayer.description")),
        withReason("ban", t("games.minecraft.blocks.banPlayer.name"), "gavel", t("games.minecraft.blocks.banPlayer.description")),
        simple("pardon-player", t("games.minecraft.blocks.pardonPlayer.name"), "undo", t("games.minecraft.blocks.pardonPlayer.text"), (p) => playerCommand(ctx, "pardon", p)),
        simple("kill-player", t("games.minecraft.blocks.killPlayer.name"), "heart_broken", t("games.minecraft.blocks.killPlayer.text"), (p) => playerCommand(ctx, "kill", p)),
        simple("op-player", t("games.minecraft.blocks.opPlayer.name"), "shield", t("games.minecraft.blocks.opPlayer.text"), (p) => flagPlayer(ctx, "op", p, true)),
        simple("deop-player", t("games.minecraft.blocks.deopPlayer.name"), "shield_person", t("games.minecraft.blocks.deopPlayer.text"), (p) => flagPlayer(ctx, "op", p, false)),
        simple("whitelist-player", t("games.minecraft.blocks.whitelistPlayer.name"), "verified_user", t("games.minecraft.blocks.whitelistPlayer.text"), (p) => flagPlayer(ctx, "whitelist", p, true)),
        simple("unwhitelist-player", t("games.minecraft.blocks.unwhitelistPlayer.name"), "person_off", t("games.minecraft.blocks.unwhitelistPlayer.text"), (p) => flagPlayer(ctx, "whitelist", p, false)),
        {
            ...simple("delete-player-data", t("games.minecraft.blocks.deletePlayerData.name"), "delete", t("games.minecraft.blocks.deletePlayerData.text"), (p) => deletePlayerData(ctx, p)),
            description: t("games.minecraft.blocks.deletePlayerData.description"),
        },
    ];
}

/** The game rule blocks; the dropdown asks for the rules of the version the server has when it opens. */
function gameruleBlocks(ctx: Server): { command: BlockCommandDefinition; value: BlockValueDefinition } {
    const rule = {
        type: "text",
        name: t("games.minecraft.blocks.gameRuleInput"),
        choices: () => gamerulesFor(ctx.state.serverVersion).map((rule) => ({ label: rule.name, value: rule.name })),
    };
    return {
        command: {
            id: "set-game-rule",
            name: t("games.minecraft.blocks.setGameRule.name"),
            category: t("serviceMain.categories.gameRules"),
            icon: "list_alt_check",
            description: t("games.minecraft.blocks.setGameRule.description"),
            text: t("games.minecraft.blocks.setGameRule.text"),
            inputs: { rule, value: { type: "text", name: t("games.minecraft.blocks.setGameRule.inputs.value.name") } },
            run: async ({ rule, value }: { rule: string; value: string }) => {
                await setGamerule(ctx, rule, value);
            },
        },
        value: {
            id: "game-rule",
            name: t("games.minecraft.blocks.gameRule.name"),
            category: t("serviceMain.categories.gameRules"),
            icon: "list_alt_check",
            description: t("games.minecraft.blocks.gameRule.description"),
            text: t("games.minecraft.blocks.gameRule.text"),
            inputs: { rule },
            type: "text",
            read: ({ rule }: { rule: string }) => {
                const value = ctx.state.gamerules[rule];
                if (value === undefined) throw new Error(t("games.minecraft.blocks.gameRule.notReported", { rule }));
                return value;
            },
        },
    };
}

export function minecraftBlocks(ctx: Server): BlockSet {
    return mergeBlocks(coreBlocks(ctx), fileBlocks(ctx), loaderBlocks(ctx));
}

function coreBlocks(ctx: Server): BlockSet {
    const world = { type: "text", name: t("games.minecraft.blocks.worldInput") } as const;
    const roster = (id: string, name: string, icon: string, flag: "whitelisted" | "op" | "banned"): BlockValueDefinition => ({
        id, name, category: t("blocks.categories.players"), icon, type: "list<player>",
        read: async () => (await listListed(ctx)).filter((entry) => entry[flag]).map((entry) => entry.name),
    });
    const rules = gameruleBlocks(ctx);
    return {
        commands: [
            ...playerCommands(ctx),
            rules.command,
            {
                id: "switch-world",
                name: t("games.minecraft.blocks.switchWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "public",
                description: t("games.minecraft.blocks.switchWorld.description"),
                text: t("games.minecraft.blocks.switchWorld.text"),
                inputs: { world },
                run: async ({ world }: { world: string }) => {
                    if (!(await listWorlds(ctx)).some((w) => w.name.toLowerCase() === world.toLowerCase())) {
                        throw new Error(t("games.minecraft.blocks.switchWorld.noWorld", { world }));
                    }
                    await activateWorld(ctx, world);
                },
            },
            {
                id: "create-world",
                name: t("games.minecraft.blocks.createWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "add_location_alt",
                description: t("games.minecraft.blocks.createWorld.description"),
                text: t("games.minecraft.blocks.createWorld.text"),
                inputs: { world, seed: { type: "text", name: t("games.minecraft.blocks.createWorld.inputs.seed.name"), optional: true } },
                run: async ({ world, seed }: { world: string; seed?: string }) => {
                    await activateWorld(ctx, world, seed, true);
                },
            },
            {
                id: "delete-world",
                name: t("games.minecraft.blocks.deleteWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "delete",
                description: t("games.minecraft.blocks.deleteWorld.description"),
                text: t("games.minecraft.blocks.deleteWorld.text"),
                inputs: { world },
                run: ({ world }: { world: string }) => removeWorld(ctx, world),
            },
            {
                id: "reset-world",
                name: t("games.minecraft.blocks.resetWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "restart_alt",
                description: t("games.minecraft.blocks.resetWorld.description"),
                run: () => resetWorldFiles(ctx),
            },
            {
                id: "install-software",
                name: t("games.minecraft.blocks.installSoftware.name"),
                category: t("blocks.categories.server"),
                icon: "deployed_code",
                description: t("games.minecraft.blocks.installSoftware.description"),
                text: t("games.minecraft.blocks.installSoftware.text"),
                inputs: {
                    software: { type: "text", name: t("games.minecraft.blocks.installSoftware.inputs.software.name"), choices: SOFTWARE_IDS.map((value) => ({ label: SOFTWARE_NAMES[value], value })) },
                    version: {
                        type: "text",
                        name: t("games.minecraft.blocks.installSoftware.inputs.version.name"),
                        maxLength: 64,
                        // the releases of the software picked beside it; a snapshot is typed in
                        anyValue: true,
                        choices: async (_ctx, { software }) => {
                            if (!isServerSoftware(software)) return [];
                            const versions = await runGameCall(ctx, "listSoftwareVersions", { software });
                            return versions.filter((v) => v.installable && v.type === "release").map((v) => ({ label: v.id, value: v.id }));
                        },
                        follows: ["software"],
                    },
                },
                run: async ({ software, version }: { software: string; version: string }, run) => {
                    await installVersion(ctx, software, version, run.signal);
                },
            },
            needsCall(ctx, "deletePlugin", {
                id: "install-plugin",
                name: t("games.minecraft.blocks.installPlugin.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "download",
                description: t("games.minecraft.blocks.installPlugin.description"),
                text: t("games.minecraft.blocks.installPlugin.text"),
                inputs: {
                    plugin: { type: "text", name: t("games.minecraft.blocks.installPlugin.inputs.plugin.name"), description: t("games.minecraft.blocks.installPlugin.inputs.plugin.description") },
                    version: versionInput("plugin", async (plugin) => (await pluginBuilds(plugin, pluginTarget(ctx.state), livePluginInstallDeps(ctx))).builds),
                },
                output: "plugin",
                run: async ({ plugin, version }: { plugin: string; version?: string }) => {
                    return installPluginBuild(plugin, version, pluginTarget(ctx.state), livePluginInstallDeps(ctx));
                },
            }),
            needsCall(ctx, "deletePlugin", {
                id: "delete-plugin",
                name: t("games.minecraft.blocks.deletePlugin.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "delete",
                description: t("games.minecraft.blocks.deletePlugin.description"),
                text: t("games.minecraft.blocks.deletePlugin.text"),
                inputs: { file: { type: "text", name: t("games.minecraft.blocks.deletePlugin.inputs.file.name") } },
                run: ({ file }: { file: string }) => removePlugin(ctx, file),
            }),
            needsCall(ctx, "uninstallAllPlugins", {
                id: "uninstall-plugins",
                name: t("games.minecraft.blocks.uninstallPlugins.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "delete_sweep",
                description: t("games.minecraft.blocks.uninstallPlugins.description"),
                output: "number",
                outputName: t("games.minecraft.blocks.uninstallPlugins.outputName"),
                run: () => uninstallAllPlugins(ctx),
            }),
            needsCall(ctx, "installDatapack", {
                id: "install-datapack",
                name: t("games.minecraft.blocks.installDatapack.name"),
                category: t("serviceMain.categories.datapacks"),
                icon: "download",
                description: t("games.minecraft.blocks.installDatapack.description"),
                text: t("games.minecraft.blocks.installDatapack.text"),
                inputs: {
                    datapack: { type: "text", name: t("games.minecraft.blocks.installDatapack.inputs.datapack.name"), description: t("games.minecraft.blocks.installDatapack.inputs.datapack.description") },
                    version: versionInput("datapack", (datapack) => runGameCall(ctx, "listDatapackVersions", { projectId: datapack })),
                },
                output: "datapack",
                run: async ({ datapack, version }: { datapack: string; version?: string }) => {
                    const versionId = version === undefined ? undefined : pickVersion(await runGameCall(ctx, "listDatapackVersions", { projectId: datapack }), version, datapack).id;
                    const installed = await runGameCall(ctx, "installDatapack", { projectId: datapack, ...(versionId ? { versionId } : {}) });
                    const listing = await runGameCall(ctx, "listDatapacks", undefined);
                    const pack = listing.packs.find((p) => p.name === installed.name);
                    if (!pack) throw new Error(t("games.minecraft.blocks.installDatapack.notListed", { name: installed.name }));
                    return { name: pack.name, title: pack.record?.title ?? "", version: pack.record?.version ?? "" };
                },
            }),
            needsCall(ctx, "removeDatapack", {
                id: "remove-datapack",
                name: t("games.minecraft.blocks.removeDatapack.name"),
                category: t("serviceMain.categories.datapacks"),
                icon: "delete",
                description: t("games.minecraft.blocks.removeDatapack.description"),
                text: t("games.minecraft.blocks.removeDatapack.text"),
                inputs: { datapack: { type: "text", name: t("games.minecraft.blocks.removeDatapack.inputs.datapack.name"), description: t("games.minecraft.blocks.removeDatapack.inputs.datapack.description") } },
                run: async ({ datapack }: { datapack: string }) => {
                    // the tab removes what it listed; a block can name anything, so it is checked first
                    const listing = await runGameCall(ctx, "listDatapacks", undefined);
                    if (!listing.packs.some((p) => p.name === datapack)) throw new Error(t("games.minecraft.blocks.removeDatapack.noDatapack", { datapack }));
                    await runGameCall(ctx, "removeDatapack", { name: datapack });
                },
            }),
            needsCall(ctx, "installModpack", {
                id: "install-modpack",
                name: t("games.minecraft.blocks.installModpack.name"),
                category: t("serviceMain.categories.modpack"),
                icon: "package_2",
                description: t("games.minecraft.blocks.installModpack.description"),
                text: t("games.minecraft.blocks.installModpack.text"),
                inputs: {
                    modpack: { type: "text", name: t("games.minecraft.blocks.installModpack.inputs.modpack.name"), description: t("games.minecraft.blocks.installModpack.inputs.modpack.description") },
                    version: versionInput("modpack", (modpack) => runGameCall(ctx, "listModpackVersions", { projectId: modpack })),
                },
                run: async ({ modpack, version }: { modpack: string; version?: string }) => {
                    const chosen = pickVersion(await runGameCall(ctx, "listModpackVersions", { projectId: modpack }), version, modpack);
                    await runGameCall(ctx, "installModpack", { projectId: modpack, versionId: chosen.id });
                },
            }),
            needsCall(ctx, "removeModpack", {
                id: "remove-modpack",
                name: t("games.minecraft.blocks.removeModpack.name"),
                category: t("serviceMain.categories.modpack"),
                icon: "delete",
                description: t("games.minecraft.blocks.removeModpack.description"),
                run: async () => {
                    await runGameCall(ctx, "removeModpack", undefined);
                },
            }),
            needsCall(ctx, "selectResourcePack", {
                id: "set-resource-pack",
                name: t("games.minecraft.blocks.setResourcePack.name"),
                category: t("serviceMain.categories.resourcePack"),
                icon: "palette",
                description: t("games.minecraft.blocks.setResourcePack.description"),
                text: t("games.minecraft.blocks.setResourcePack.text"),
                inputs: {
                    pack: { type: "text", name: t("games.minecraft.blocks.setResourcePack.inputs.pack.name"), description: t("games.minecraft.blocks.setResourcePack.inputs.pack.description") },
                    version: versionInput("pack", (pack) => runGameCall(ctx, "listResourcePackVersions", { projectId: pack })),
                },
                run: async ({ pack, version }: { pack: string; version?: string }) => {
                    const versionId = version === undefined ? undefined : pickVersion(await runGameCall(ctx, "listResourcePackVersions", { projectId: pack }), version, pack).id;
                    await runGameCall(ctx, "selectResourcePack", { projectId: pack, ...(versionId ? { versionId } : {}) });
                },
            }),
            needsCall(ctx, "selectResourcePack", {
                id: "set-resource-pack-address",
                name: t("games.minecraft.blocks.setResourcePackAddress.name"),
                category: t("serviceMain.categories.resourcePack"),
                icon: "link",
                description: t("games.minecraft.blocks.setResourcePackAddress.description"),
                text: t("games.minecraft.blocks.setResourcePackAddress.text"),
                inputs: { address: { type: "url", name: t("games.minecraft.blocks.setResourcePackAddress.inputs.address.name") } },
                run: async ({ address }: { address: string }) => {
                    await runGameCall(ctx, "selectResourcePack", { url: address });
                },
            }),
            needsCall(ctx, "removeResourcePack", {
                id: "remove-resource-pack",
                name: t("games.minecraft.blocks.removeResourcePack.name"),
                category: t("serviceMain.categories.resourcePack"),
                icon: "delete",
                description: t("games.minecraft.blocks.removeResourcePack.description"),
                run: async () => {
                    await runGameCall(ctx, "removeResourcePack", undefined);
                },
            }),
        ],
        values: [
            rules.value,
            needsCall(ctx, "listDatapacks", {
                id: "datapacks",
                name: t("games.minecraft.blocks.datapacks.name"),
                category: t("serviceMain.categories.datapacks"),
                icon: "deployed_code",
                description: t("games.minecraft.blocks.datapacks.description"),
                type: "list<datapack>",
                read: async () => {
                    const listing = await runGameCall(ctx, "listDatapacks", undefined);
                    return listing.packs.map((pack) => ({ name: pack.name, title: pack.record?.title ?? "", version: pack.record?.version ?? "" }));
                },
            }),
            needsCall(ctx, "readModpack", {
                id: "modpack",
                name: t("games.minecraft.blocks.modpack.name"),
                category: t("serviceMain.categories.modpack"),
                icon: "package_2",
                description: t("games.minecraft.blocks.modpack.description"),
                type: "modpack",
                optional: true,
                read: async () => {
                    const { modpack } = await runGameCall(ctx, "readModpack", undefined);
                    return modpack ? { title: modpack.title, version: modpack.versionNumber, minecraft: modpack.mcVersion } : null;
                },
            }),
            needsCall(ctx, "readResourcePack", {
                id: "resource-pack",
                name: t("games.minecraft.blocks.resourcePack.name"),
                category: t("serviceMain.categories.resourcePack"),
                icon: "palette",
                description: t("games.minecraft.blocks.resourcePack.description"),
                type: "url",
                optional: true,
                read: async () => (await runGameCall(ctx, "readResourcePack", undefined)).url || null,
            }),
            roster("whitelisted-players", t("games.minecraft.blocks.whitelistedPlayers.name"), "verified_user", "whitelisted"),
            roster("operators", t("games.minecraft.blocks.operators.name"), "shield", "op"),
            roster("banned-players", t("games.minecraft.blocks.bannedPlayers.name"), "gavel", "banned"),
            {
                id: "player-by-uuid",
                name: t("games.minecraft.blocks.playerByUuid.name"),
                category: t("blocks.categories.players"),
                icon: "badge",
                description: t("games.minecraft.blocks.playerByUuid.description"),
                text: t("games.minecraft.blocks.playerByUuid.text"),
                inputs: { uuid: { type: "text", name: t("games.minecraft.blocks.playerByUuid.inputs.uuid.name") } },
                type: "player",
                read: ({ uuid }: { uuid: string }) => playerForUuid(ctx, uuid),
            },
            needsCall(ctx, "listPlayerStats", {
                id: "player-statistics",
                name: t("games.minecraft.blocks.allPlayersStatistics.name"),
                category: t("blocks.categories.players"),
                icon: "leaderboard",
                description: t("games.minecraft.blocks.allPlayersStatistics.description"),
                type: "list<player-statistics>",
                read: async () => (await listPlayerStats(ctx)).map(statisticsValue),
            }),
            needsCall(ctx, "listPlayerStats", {
                id: "statistics-of",
                name: t("games.minecraft.blocks.statisticsOf.name"),
                category: t("blocks.categories.players"),
                icon: "leaderboard",
                description: t("games.minecraft.blocks.statisticsOf.description"),
                text: t("games.minecraft.blocks.statisticsOf.text"),
                inputs: { player },
                type: "player-statistics",
                read: async ({ player }: { player: string }) => {
                    const stats = (await listPlayerStats(ctx)).find((s) => s.name.toLowerCase() === player.toLowerCase());
                    if (!stats) throw new Error(t("games.minecraft.blocks.statisticsOf.noStats", { player }));
                    return statisticsValue(stats);
                },
            }),
            {
                id: "worlds",
                name: t("games.minecraft.blocks.worlds.name"),
                category: t("blocks.categories.worlds"),
                icon: "public",
                type: "list<world>",
                read: async () => (await listWorlds(ctx)).map((w) => ({ name: w.name, active: w.active, generated: w.generated, nether: w.hasNether, end: w.hasEnd })),
            },
            {
                id: "active-world",
                name: t("games.minecraft.blocks.activeWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "public",
                description: t("games.minecraft.blocks.activeWorld.description"),
                type: "text",
                read: () => resolveLevelName(ctx),
            },
            {
                id: "plugins",
                name: t("games.minecraft.blocks.plugins.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "extension",
                type: "list<plugin>",
                read: async () => {
                    const { plugins, warning } = await listInstalledPlugins(ctx);
                    if (warning) throw new Error(warning);
                    return plugins.map((p) => ({ file: p.filename, name: p.record?.title ?? p.record?.slug ?? p.filename, version: p.record?.version ?? "" }));
                },
            },
        ],
        events: playerEvents(),
    };
}
