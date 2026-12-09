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
import { updatePanelConfig } from "./config";
import { mergeBlocks } from "../../service/blocks";


/** Minecraft's types, beside the shared ones (its worlds are the shared World); the panel registers them. */
export const minecraftBlockTypes: BlockTypeDefinition[] = [
    {
        id: "plugin",
        name: "Plugin",
        icon: "extension",
        base: "object",
        fields: {
            file: { type: "text", name: "File" },
            name: { type: "text", name: "Name" },
            version: { type: "text", name: "Version", description: "Empty for a plugin Paperboard did not install" },
        },
    },
    {
        id: "datapack",
        name: "Datapack",
        icon: "deployed_code",
        base: "object",
        fields: {
            name: { type: "text", name: "Name", description: "Its file or folder in the world's datapacks folder" },
            title: { type: "text", name: "Title", description: "Empty for a datapack Paperboard did not install" },
            version: { type: "text", name: "Version", description: "Empty for a datapack Paperboard did not install" },
        },
    },
    {
        id: "modpack",
        name: "Modpack",
        icon: "package_2",
        base: "object",
        fields: {
            title: { type: "text", name: "Title" },
            version: { type: "text", name: "Version" },
            minecraft: { type: "text", name: "Minecraft Version" },
        },
    },
    {
        id: "player-statistics",
        name: "Player Statistics",
        icon: "leaderboard",
        base: "object",
        fields: {
            player: { type: "player", name: "Player" },
            "play-time": { type: "duration", name: "Play Time" },
            deaths: { type: "number", name: "Deaths" },
            "mob-kills": { type: "number", name: "Mob Kills" },
            "player-kills": { type: "number", name: "Player Kills" },
            jumps: { type: "number", name: "Jumps" },
            "blocks-mined": { type: "number", name: "Blocks Mined" },
            distance: { type: "number", name: "Distance", description: "In blocks" },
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

const player = { type: "player", name: "Player" } as const;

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
        name: "Version",
        optional: true,
        description: "A version Modrinth lists for it on this server; the newest when left out",
        choices: async (_ctx, inputs) => (typeof inputs[project] === "string" ? versionChoices(await list(inputs[project] as string)) : []),
    };
}

/** The version numbered `number` of those listed, or the newest without one; throws naming what has none. */
function pickVersion<T extends { versionNumber: string }>(versions: readonly T[], number: string | undefined, what: string): T {
    const picked = number === undefined ? versions[0] : versions.find((v) => v.versionNumber === number);
    if (!picked) throw new Error(number === undefined ? `${what} has no version for this server` : `${what} has no version ${number} for this server`);
    return picked;
}

/** Commands that do one thing to one player. */
function playerCommands(ctx: Server): BlockCommandDefinition[] {
    const simple = (id: string, name: string, icon: string, text: string, run: (player: string) => Promise<void>): BlockCommandDefinition => ({
        id, name, category: "Players", icon, text, inputs: { player }, run: ({ player }: { player: string }) => run(player),
    });
    const withReason = (verb: "kick" | "ban", name: string, icon: string, description: string): BlockCommandDefinition => ({
        id: `${verb}-player`,
        name,
        category: "Players",
        icon,
        description,
        text: `${verb === "kick" ? "Kick" : "Ban"} {player} because {reason}`,
        inputs: { player, reason: { type: "text", name: "Reason", optional: true } },
        run: ({ player, reason }: { player: string; reason?: string }) => punishPlayer(ctx, verb, player, reason),
    });
    return [
        withReason("kick", "Kick Player", "person_remove", "Disconnects a player from the server, with a reason they see"),
        withReason("ban", "Ban Player", "gavel", "Bans a player from the server, with a reason they see"),
        simple("pardon-player", "Pardon Player", "undo", "Pardon {player}", (p) => playerCommand(ctx, "pardon", p)),
        simple("kill-player", "Kill Player", "heart_broken", "Kill {player}", (p) => playerCommand(ctx, "kill", p)),
        simple("op-player", "Make Operator", "shield", "Make {player} an operator", (p) => flagPlayer(ctx, "op", p, true)),
        simple("deop-player", "Remove Operator", "shield_person", "Remove {player} as an operator", (p) => flagPlayer(ctx, "op", p, false)),
        simple("whitelist-player", "Add to Whitelist", "verified_user", "Add {player} to the whitelist", (p) => flagPlayer(ctx, "whitelist", p, true)),
        simple("unwhitelist-player", "Remove from Whitelist", "person_off", "Remove {player} from the whitelist", (p) => flagPlayer(ctx, "whitelist", p, false)),
        {
            ...simple("delete-player-data", "Delete Player Data", "delete", "Delete the data of {player}", (p) => deletePlayerData(ctx, p)),
            description: "Moves a player's inventory, position, advancements and statistics to the trash; they start over on their next join",
        },
    ];
}

/** The game rule blocks; the dropdown asks for the rules of the version the server has when it opens. */
function gameruleBlocks(ctx: Server): { command: BlockCommandDefinition; value: BlockValueDefinition } {
    const rule = {
        type: "text",
        name: "Game Rule",
        choices: () => gamerulesFor(ctx.state.serverVersion).map((rule) => ({ label: rule.name, value: rule.name })),
    };
    return {
        command: {
            id: "set-game-rule",
            name: "Set Game Rule",
            category: "Game Rules",
            icon: "list_alt_check",
            description: "Sets a game rule now, or for the next start when the server is offline",
            text: "Set game rule {rule} to {value}",
            inputs: { rule, value: { type: "text", name: "Value" } },
            run: async ({ rule, value }: { rule: string; value: string }) => {
                await setGamerule(ctx, rule, value);
            },
        },
        value: {
            id: "game-rule",
            name: "Game Rule",
            category: "Game Rules",
            icon: "list_alt_check",
            description: "A game rule's value, as the running server last reported it",
            text: "Game rule {rule}",
            inputs: { rule },
            type: "text",
            read: ({ rule }: { rule: string }) => {
                const value = ctx.state.gamerules[rule];
                if (value === undefined) throw new Error(`The server has not reported ${rule} yet; start it first`);
                return value;
            },
        },
    };
}

export function minecraftBlocks(ctx: Server): BlockSet {
    return mergeBlocks(coreBlocks(ctx), fileBlocks(ctx), loaderBlocks(ctx));
}

function coreBlocks(ctx: Server): BlockSet {
    const world = { type: "text", name: "World" } as const;
    const roster = (id: string, name: string, icon: string, flag: "whitelisted" | "op" | "banned"): BlockValueDefinition => ({
        id, name, category: "Players", icon, type: "list<player>",
        read: async () => (await listListed(ctx)).filter((entry) => entry[flag]).map((entry) => entry.name),
    });
    const rules = gameruleBlocks(ctx);
    return {
        commands: [
            ...playerCommands(ctx),
            rules.command,
            {
                id: "switch-world",
                name: "Switch World",
                category: "Worlds",
                icon: "public",
                description: "Makes a world on this server the one it starts with; the server must be stopped",
                text: "Switch to world {world}",
                inputs: { world },
                run: async ({ world }: { world: string }) => {
                    if (!(await listWorlds(ctx)).some((w) => w.name.toLowerCase() === world.toLowerCase())) {
                        throw new Error(`This server has no world named "${world}"; Create World makes one`);
                    }
                    await activateWorld(ctx, world);
                },
            },
            {
                id: "create-world",
                name: "Create World",
                category: "Worlds",
                icon: "add_location_alt",
                description: "Makes a new world the one the server starts with; it generates on the next start",
                text: "Create world {world} from seed {seed}",
                inputs: { world, seed: { type: "text", name: "Seed", optional: true } },
                run: async ({ world, seed }: { world: string; seed?: string }) => {
                    await activateWorld(ctx, world, seed, true);
                },
            },
            {
                id: "delete-world",
                name: "Delete World",
                category: "Worlds",
                icon: "delete",
                description: "Moves a world, with its Nether and End, to the trash; the server must be stopped",
                text: "Delete world {world}",
                inputs: { world },
                run: ({ world }: { world: string }) => removeWorld(ctx, world),
            },
            {
                id: "reset-world",
                name: "Reset the World",
                category: "Worlds",
                icon: "restart_alt",
                description: "Moves the active world to the trash, so the next start generates it fresh",
                run: () => resetWorldFiles(ctx),
            },
            {
                id: "install-software",
                name: "Install Server Software",
                category: "Server",
                icon: "deployed_code",
                description: "Installs a server software for a Minecraft version over this one; the server must be stopped",
                text: "Install {software} {version}",
                inputs: {
                    software: { type: "text", name: "Software", choices: SOFTWARE_IDS.map((value) => ({ label: SOFTWARE_NAMES[value], value })) },
                    version: {
                        type: "text",
                        name: "Version",
                        maxLength: 64,
                        // the releases of the software picked beside it; a snapshot is typed in
                        anyValue: true,
                        choices: async (_ctx, { software }) => {
                            if (!isServerSoftware(software)) return [];
                            const versions = await runGameCall(ctx, "listSoftwareVersions", { software });
                            return versions.filter((v) => v.installable && v.type === "release").map((v) => ({ label: v.id, value: v.id }));
                        },
                    },
                },
                run: async ({ software, version }: { software: string; version: string }) => {
                    await installVersion(ctx, software, version);
                    // the setup wizard's last step: a server made from Blocks can start now
                    if (ctx.settings.configured !== true) await updatePanelConfig(ctx, { configured: true });
                },
            },
            needsCall(ctx, "deletePlugin", {
                id: "install-plugin",
                name: "Install Plugin",
                category: "Plugins",
                icon: "download",
                description: "Installs a build of a Modrinth plugin or mod for this server's software and Minecraft version, the newest unless one is picked; it loads when the server next starts",
                text: "Install plugin {plugin} version {version}",
                inputs: {
                    plugin: { type: "text", name: "Modrinth Project", description: "Its id or the name in its Modrinth address, such as essentialsx" },
                    version: versionInput("plugin", async (plugin) => (await pluginBuilds(plugin, pluginTarget(ctx.state), livePluginInstallDeps(ctx))).builds),
                },
                output: "plugin",
                run: async ({ plugin, version }: { plugin: string; version?: string }) => {
                    return installPluginBuild(plugin, version, pluginTarget(ctx.state), livePluginInstallDeps(ctx));
                },
            }),
            needsCall(ctx, "deletePlugin", {
                id: "delete-plugin",
                name: "Delete Plugin",
                category: "Plugins",
                icon: "delete",
                description: "Moves a plugin's file to the trash",
                text: "Delete plugin {file}",
                inputs: { file: { type: "text", name: "File" } },
                run: ({ file }: { file: string }) => removePlugin(ctx, file),
            }),
            needsCall(ctx, "uninstallAllPlugins", {
                id: "uninstall-plugins",
                name: "Uninstall Every Plugin",
                category: "Plugins",
                icon: "delete_sweep",
                description: "Moves every plugin and mod to the trash, and gives how many went",
                output: "number",
                outputName: "Plugins Removed",
                run: () => uninstallAllPlugins(ctx),
            }),
            needsCall(ctx, "installDatapack", {
                id: "install-datapack",
                name: "Install Datapack",
                category: "Datapacks",
                icon: "download",
                description: "Installs a build of a Modrinth datapack for this server's Minecraft version into the active world, the newest unless one is picked",
                text: "Install datapack {datapack} version {version}",
                inputs: {
                    datapack: { type: "text", name: "Modrinth Project", description: "Its id or the name in its Modrinth address, such as terralith" },
                    version: versionInput("datapack", (datapack) => runGameCall(ctx, "listDatapackVersions", { projectId: datapack })),
                },
                output: "datapack",
                run: async ({ datapack, version }: { datapack: string; version?: string }) => {
                    const versionId = version === undefined ? undefined : pickVersion(await runGameCall(ctx, "listDatapackVersions", { projectId: datapack }), version, datapack).id;
                    const installed = await runGameCall(ctx, "installDatapack", { projectId: datapack, ...(versionId ? { versionId } : {}) });
                    const listing = await runGameCall(ctx, "listDatapacks", undefined);
                    const pack = listing.packs.find((p) => p.name === installed.name);
                    if (!pack) throw new Error(`${installed.name} was installed, but the active world doesn't list it`);
                    return { name: pack.name, title: pack.record?.title ?? "", version: pack.record?.version ?? "" };
                },
            }),
            needsCall(ctx, "removeDatapack", {
                id: "remove-datapack",
                name: "Remove Datapack",
                category: "Datapacks",
                icon: "delete",
                description: "Moves a datapack out of the active world into the trash",
                text: "Remove datapack {datapack}",
                inputs: { datapack: { type: "text", name: "Datapack", description: "Its name, as Datapacks lists it" } },
                run: async ({ datapack }: { datapack: string }) => {
                    // the tab removes what it listed; a block can name anything, so it is checked first
                    const listing = await runGameCall(ctx, "listDatapacks", undefined);
                    if (!listing.packs.some((p) => p.name === datapack)) throw new Error(`The active world has no datapack named ${datapack}`);
                    await runGameCall(ctx, "removeDatapack", { name: datapack });
                },
            }),
            needsCall(ctx, "installModpack", {
                id: "install-modpack",
                name: "Install Modpack",
                category: "Modpack",
                icon: "package_2",
                description: "Installs a Modrinth modpack in place of the server's mods, while the server is stopped; with no version, its newest",
                text: "Install modpack {modpack} version {version}",
                inputs: {
                    modpack: { type: "text", name: "Modrinth Project", description: "Its id or the name in its Modrinth address" },
                    version: versionInput("modpack", (modpack) => runGameCall(ctx, "listModpackVersions", { projectId: modpack })),
                },
                run: async ({ modpack, version }: { modpack: string; version?: string }) => {
                    const chosen = pickVersion(await runGameCall(ctx, "listModpackVersions", { projectId: modpack }), version, modpack);
                    await runGameCall(ctx, "installModpack", { projectId: modpack, versionId: chosen.id });
                },
            }),
            needsCall(ctx, "removeModpack", {
                id: "remove-modpack",
                name: "Remove Modpack",
                category: "Modpack",
                icon: "delete",
                description: "Moves the modpack's files to the trash, keeping the server software, while the server is stopped",
                run: async () => {
                    await runGameCall(ctx, "removeModpack", undefined);
                },
            }),
            needsCall(ctx, "selectResourcePack", {
                id: "set-resource-pack",
                name: "Set Resource Pack",
                category: "Resource Pack",
                icon: "palette",
                description: "Offers players a build of a Modrinth resource pack for this server's Minecraft version when they join, the newest unless one is picked, in place of the one it offered",
                text: "Set the resource pack to {pack} version {version}",
                inputs: {
                    pack: { type: "text", name: "Modrinth Project", description: "Its id or the name in its Modrinth address" },
                    version: versionInput("pack", (pack) => runGameCall(ctx, "listResourcePackVersions", { projectId: pack })),
                },
                run: async ({ pack, version }: { pack: string; version?: string }) => {
                    const versionId = version === undefined ? undefined : pickVersion(await runGameCall(ctx, "listResourcePackVersions", { projectId: pack }), version, pack).id;
                    await runGameCall(ctx, "selectResourcePack", { projectId: pack, ...(versionId ? { versionId } : {}) });
                },
            }),
            needsCall(ctx, "selectResourcePack", {
                id: "set-resource-pack-address",
                name: "Set Resource Pack Address",
                category: "Resource Pack",
                icon: "link",
                description: "Offers players the resource pack at an address when they join, in place of the one it offered",
                text: "Set the resource pack to the one at {address}",
                inputs: { address: { type: "url", name: "Address" } },
                run: async ({ address }: { address: string }) => {
                    await runGameCall(ctx, "selectResourcePack", { url: address });
                },
            }),
            needsCall(ctx, "removeResourcePack", {
                id: "remove-resource-pack",
                name: "Remove Resource Pack",
                category: "Resource Pack",
                icon: "delete",
                description: "Stops offering players a resource pack when they join",
                run: async () => {
                    await runGameCall(ctx, "removeResourcePack", undefined);
                },
            }),
        ],
        values: [
            rules.value,
            needsCall(ctx, "listDatapacks", {
                id: "datapacks",
                name: "Datapacks",
                category: "Datapacks",
                icon: "deployed_code",
                description: "The datapacks in the active world",
                type: "list<datapack>",
                read: async () => {
                    const listing = await runGameCall(ctx, "listDatapacks", undefined);
                    return listing.packs.map((pack) => ({ name: pack.name, title: pack.record?.title ?? "", version: pack.record?.version ?? "" }));
                },
            }),
            needsCall(ctx, "readModpack", {
                id: "modpack",
                name: "Modpack",
                category: "Modpack",
                icon: "package_2",
                description: "The modpack the server runs; none when it runs none",
                type: "modpack",
                optional: true,
                read: async () => {
                    const { modpack } = await runGameCall(ctx, "readModpack", undefined);
                    return modpack ? { title: modpack.title, version: modpack.versionNumber, minecraft: modpack.mcVersion } : null;
                },
            }),
            needsCall(ctx, "readResourcePack", {
                id: "resource-pack",
                name: "Resource Pack",
                category: "Resource Pack",
                icon: "palette",
                description: "The address of the resource pack players are offered when they join; none when it offers none",
                type: "url",
                optional: true,
                read: async () => (await runGameCall(ctx, "readResourcePack", undefined)).url || null,
            }),
            roster("whitelisted-players", "Whitelisted Players", "verified_user", "whitelisted"),
            roster("operators", "Operators", "shield", "op"),
            roster("banned-players", "Banned Players", "gavel", "banned"),
            {
                id: "player-by-uuid",
                name: "Player by UUID",
                category: "Players",
                icon: "badge",
                description: "The player a UUID belongs to, from the server's player files",
                text: "Player with UUID {uuid}",
                inputs: { uuid: { type: "text", name: "UUID" } },
                type: "player",
                read: ({ uuid }: { uuid: string }) => playerForUuid(ctx, uuid),
            },
            needsCall(ctx, "listPlayerStats", {
                id: "player-statistics",
                name: "Player Statistics",
                category: "Players",
                icon: "leaderboard",
                description: "Every player's statistics in the active world, as of its last save",
                type: "list<player-statistics>",
                read: async () => (await listPlayerStats(ctx)).map(statisticsValue),
            }),
            needsCall(ctx, "listPlayerStats", {
                id: "statistics-of",
                name: "Statistics of Player",
                category: "Players",
                icon: "leaderboard",
                description: "A player's statistics in the active world, as of its last save",
                text: "Statistics of {player}",
                inputs: { player },
                type: "player-statistics",
                read: async ({ player }: { player: string }) => {
                    const stats = (await listPlayerStats(ctx)).find((s) => s.name.toLowerCase() === player.toLowerCase());
                    if (!stats) throw new Error(`The active world has no statistics for ${player}`);
                    return statisticsValue(stats);
                },
            }),
            {
                id: "worlds",
                name: "Worlds",
                category: "Worlds",
                icon: "public",
                type: "list<world>",
                read: async () => (await listWorlds(ctx)).map((w) => ({ name: w.name, active: w.active, generated: w.generated, nether: w.hasNether, end: w.hasEnd })),
            },
            {
                id: "active-world",
                name: "Active World",
                category: "Worlds",
                icon: "public",
                description: "The name of the world the server starts with",
                type: "text",
                read: () => resolveLevelName(ctx),
            },
            {
                id: "plugins",
                name: "Plugins",
                category: "Plugins",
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
