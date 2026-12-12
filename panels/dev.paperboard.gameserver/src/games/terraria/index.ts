import type { GameDefinition, GameOption, OptionSection } from "../types";
import { gameArt } from "../art";
import { AUTOMATION_CALLS, AUTOMATION_TAB } from "../automation";
import { hostRoutes } from "../host";
import { XNA_4 } from "../windowsRuntime";
import { softwareName, terrariaSoftware, tmodloaderReleases } from "./catalog";
import { t } from "../../lang";

export const options = (): readonly GameOption[] => [
    { id: "maxplayers", label: t("games.shared.options.maximumPlayers"), kind: "number", min: 1, max: 255, default: 8, restartRequired: true },
    { id: "password", label: t("games.shared.options.joinPassword"), kind: "secret", restartRequired: true },
    { id: "port", label: t("games.shared.options.port"), description: t("games.terraria.options.portDescription"), kind: "number", min: 1, max: 65535, default: 7777, restartRequired: true, joinPort: true },
    { id: "autocreate", label: t("games.terraria.options.worldSize"), kind: "select", choices: [{ value: "1", label: t("games.terraria.options.sizeSmall") }, { value: "2", label: t("games.terraria.options.sizeMedium") }, { value: "3", label: t("games.terraria.options.sizeLarge") }], default: "1", restartRequired: true, scope: "world" },
    { id: "difficulty", label: t("games.terraria.options.difficulty"), kind: "select", choices: [{ value: "0", label: t("games.terraria.options.difficultyClassic") }, { value: "1", label: t("games.terraria.options.difficultyExpert") }, { value: "2", label: t("games.terraria.options.difficultyMaster") }, { value: "3", label: t("games.terraria.options.difficultyJourney") }], default: "0", restartRequired: true, scope: "world" },
    { id: "seed", label: t("games.terraria.options.seed"), description: t("games.terraria.options.seedDescription"), kind: "text", default: "", restartRequired: true, scope: "world" },
    { id: "motd", label: t("games.terraria.options.motd"), kind: "text", default: "", restartRequired: false, scope: "overview" },
    { id: "secure", label: t("games.terraria.options.cheatProtection"), kind: "boolean", default: true, restartRequired: true },
    ...journeyPermissions(),
];
function journeyPermissions(): GameOption[] {
    const section: OptionSection = { title: t("games.terraria.options.journey.title"), description: t("games.terraria.options.journey.description") };
    // Terraria's CreativePowerManager names; each defaults to everyone
    const powers: [string, string][] = [
        ["time_setfrozen", t("games.terraria.options.journey.freezeTime")], ["time_setdawn", t("games.terraria.options.journey.timeToDawn")], ["time_setnoon", t("games.terraria.options.journey.timeToNoon")],
        ["time_setdusk", t("games.terraria.options.journey.timeToDusk")], ["time_setmidnight", t("games.terraria.options.journey.timeToMidnight")], ["time_setspeed", t("games.terraria.options.journey.timeSpeed")],
        ["godmode", t("games.terraria.options.journey.godmode")], ["increaseplacementrange", t("games.terraria.options.journey.placementRange")], ["setdifficulty", t("games.terraria.options.journey.difficulty")],
        ["setspawnrate", t("games.terraria.options.journey.enemySpawnRate")], ["biomespread_setfrozen", t("games.terraria.options.journey.freezeBiomeSpread")],
        ["rain_setstrength", t("games.terraria.options.journey.rainStrength")], ["rain_setfrozen", t("games.terraria.options.journey.freezeRain")],
        ["wind_setstrength", t("games.terraria.options.journey.windStrength")], ["wind_setfrozen", t("games.terraria.options.journey.freezeWind")],
    ];
    return powers.map(([power, label]) => ({
        id: `journeypermission_${power}`, label, kind: "select", section, default: "2", restartRequired: true,
        choices: [{ value: "2", label: t("games.terraria.options.journey.everyone") }, { value: "1", label: t("games.terraria.options.journey.hostOnly") }, { value: "0", label: t("games.terraria.options.journey.noOne") }],
    }));
}
/** The options a new world is generated with, asked for in New World rather than Options. */
export const WORLD_GENERATION: readonly string[] = options().filter(o => o.scope === "world").map(o => o.id);
/** Mod calls a tModLoader server adds; a vanilla server refuses them. */
export const MOD_CALLS = ["terrariaMods", "terrariaModSearch", "terrariaModItems", "terrariaModInstall", "terrariaModRemove", "terrariaModUpload", "terrariaModUpdates", "discardAddonUpload"] as const;
export const terraria: GameDefinition = {
    id: "terraria", name: "Terraria", icon: "landscape", art: gameArt("terraria"),
    softwareLabel: ({ software, version }) => `${softwareName(terrariaSoftware(software))} ${version}`.trim(),
    // the publisher's ZIP has a Mac server too; no Mac has run it here yet
    hostSupport: hostRoutes(() => t("games.shared.dedicatedServer", { game: "Terraria" }), { os: ["linux", "win32"], arch: ["x64"] }),
    describe({ software: raw, version }) {
        const software = terrariaSoftware(raw);
        const modded = software === "tmodloader";
        // the runtime of the installed release; before setup, the newest
        const runtime = (tmodloaderReleases.find(r => r.version === version) ?? tmodloaderReleases[0]).runtime;
        return {
            options: options(), optionsWhileRunning: "locked", backupWhileRunning: "offline", control: { kind: "stdin" }, widgets: ["status", "console"],
            packages: modded ? [{ id: runtime, purpose: t("games.terraria.dotnetPurpose") }] : [XNA_4.package],
            calls: ["startServer", "stopServer", "restartServer", "runCommand", "loadConfig", "sayChat", "listServerFiles", "readServerFile", "writeServerFile", "listLogFiles", "readLogFile", "readGameOptions", "writeGameOptions", "terrariaVersions", "terrariaInstall", "terrariaWorlds", "terrariaWorld", "terrariaWorldDelete", "terrariaWorldInspect", "terrariaWorldImport", "terrariaWorldDiscard", "saveWorld", "terrariaMotd", "terrariaPlayers", "terrariaKick", "terrariaBan", "terrariaUnban", ...AUTOMATION_CALLS, ...(modded ? MOD_CALLS : [])],
            tabs: [
                { id: "overview", label: t("games.shared.tabs.overview"), icon: "dashboard", owner: "game", variant: "fill", compactVariant: "page" },
                { id: "chat", label: t("games.shared.tabs.chat"), icon: "chat", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill" },
                { id: "players", label: t("games.shared.tabs.players"), icon: "group", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill", width: "full" },
                { id: "worlds", label: t("games.shared.tabs.worlds"), icon: "public", group: t("games.shared.tabGroups.world"), owner: "game" },
                { id: "versions", label: t("games.shared.tabs.versions"), icon: "deployed_code", group: t("games.shared.tabGroups.software"), owner: "game" },
                ...(modded ? [{ id: "mods", label: t("games.shared.tabs.mods"), icon: "extension", group: t("games.shared.tabGroups.software"), owner: "game" } as const] : []),
                { id: "options", label: t("games.shared.tabs.options"), icon: "tune", group: t("games.shared.tabGroups.server"), owner: "shared" },
                { id: "files", label: t("games.shared.tabs.files"), icon: "folder", group: t("games.shared.tabGroups.server"), owner: "shared", variant: "fill" },
                { id: "logs", label: t("games.shared.tabs.logs"), icon: "description", group: t("games.shared.tabGroups.server"), owner: "shared", variant: "fill" },
                { id: "backups", label: t("games.shared.tabs.backups"), icon: "backup", group: t("games.shared.tabGroups.server"), owner: "shared" },
                AUTOMATION_TAB,
            ],
        };
    },
};
