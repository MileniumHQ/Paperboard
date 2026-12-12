import type { GameDefinition, GameOption, OptionSection } from "../types";
import { gameArt } from "../art";
import { AUTOMATION_CALLS, AUTOMATION_TAB } from "../automation";
import { hostRoutes } from "../host";
import { t } from "../../lang";

export const FACTORIO_DEFAULT_PORT = 34197;

/** An option, and the key of server-settings.json that carries it, when one does. */
export type FactorioOption = GameOption & { setting?: string };

const listing = (): OptionSection => ({
    title: t("games.factorio.options.listing.title"),
    description: t("games.factorio.options.listing.description"),
});
const gameplay = (): OptionSection => ({ title: t("games.source.options.gameplay") });
const advanced = { tab: "advanced" } as const;

/** The game's own map presets (data/base/prototypes/map-gen-presets.lua), with its English names. */
export const presets = () => [
    { value: "default", label: t("games.factorio.presets.default") },
    { value: "rich-resources", label: t("games.factorio.presets.richResources") },
    { value: "marathon", label: t("games.factorio.presets.marathon") },
    { value: "death-world", label: t("games.factorio.presets.deathWorld") },
    { value: "death-world-marathon", label: t("games.factorio.presets.deathWorldMarathon") },
    { value: "rail-world", label: t("games.factorio.presets.railWorld") },
    { value: "ribbon-world", label: t("games.factorio.presets.ribbonWorld") },
    { value: "lakes", label: t("games.factorio.presets.lakes") },
    { value: "island", label: t("games.factorio.presets.island") },
] as const;

export const options = (): readonly FactorioOption[] => [
    { id: "name", label: t("games.shared.options.serverName"), description: t("games.factorio.options.serverNameDescription"), kind: "text", maxLength: 50, default: t("games.factorio.options.serverNameDefault"), restartRequired: true, setting: "name" },
    { id: "description", label: t("games.factorio.options.descriptionLabel"), description: t("games.factorio.options.descriptionNote"), kind: "text", maxLength: 500, default: "", restartRequired: true, setting: "description" },
    { id: "password", label: t("games.shared.options.joinPassword"), kind: "secret", restartRequired: true },
    { id: "port", label: t("games.shared.options.port"), description: t("games.factorio.options.portDescription"), kind: "number", min: 1024, max: 65535, default: FACTORIO_DEFAULT_PORT, restartRequired: true, joinPort: true },
    { id: "maxPlayers", label: t("games.shared.options.maximumPlayers"), description: t("games.factorio.options.maximumPlayersDescription"), kind: "number", min: 0, max: 65535, default: 0, restartRequired: true, setting: "max_players" },
    { id: "verifyUsers", label: t("games.factorio.options.verifyPlayers"), description: t("games.factorio.options.verifyPlayersDescription"), kind: "boolean", default: true, restartRequired: true, setting: "require_user_verification" },
    { id: "whitelist", label: t("games.factorio.options.whitelist"), description: t("games.factorio.options.whitelistDescription"), kind: "boolean", default: false, restartRequired: true },
    { id: "lan", label: t("games.factorio.options.showOnTheLocalNetwork"), kind: "boolean", default: true, restartRequired: true, section: listing() },
    { id: "public", label: t("games.factorio.options.listPublicly"), description: t("games.factorio.options.listPubliclyDescription"), kind: "boolean", default: false, restartRequired: true, section: listing() },
    { id: "username", label: t("games.factorio.options.factorioComUsername"), kind: "text", maxLength: 100, default: "", restartRequired: true, section: listing(), setting: "username" },
    { id: "token", label: t("games.factorio.options.factorioComToken"), description: t("games.factorio.options.factorioComTokenDescription"), kind: "secret", noun: t("gameOptions.tokenNoun"), restartRequired: true, section: listing() },
    {
        id: "allowCommands", label: t("games.factorio.options.luaCommands"), description: t("games.factorio.options.luaCommandsDescription"), kind: "select",
        choices: [{ value: "admins-only", label: t("games.factorio.options.admins") }, { value: "true", label: t("games.factorio.options.everyone") }, { value: "false", label: t("games.factorio.options.noOne") }],
        default: "admins-only", restartRequired: true, section: gameplay(), setting: "allow_commands",
    },
    { id: "autoPause", label: t("games.factorio.options.pauseWhenEmpty"), description: t("games.factorio.options.pauseWhenEmptyDescription"), kind: "boolean", default: true, restartRequired: true, section: gameplay(), setting: "auto_pause" },
    { id: "autoPauseConnect", label: t("games.factorio.options.pauseWhileSomeoneJoins"), kind: "boolean", default: false, restartRequired: true, section: gameplay(), setting: "auto_pause_when_players_connect" },
    { id: "onlyAdminsPause", label: t("games.factorio.options.onlyAdminsCanPause"), kind: "boolean", default: true, restartRequired: true, section: gameplay(), setting: "only_admins_can_pause_the_game" },
    { id: "afkKick", label: t("games.factorio.options.kickIdlePlayers"), description: t("games.factorio.options.kickIdlePlayersDescription"), kind: "number", min: 0, max: 1440, default: 0, restartRequired: true, section: gameplay(), setting: "afk_autokick_interval" },
    { id: "autosaveInterval", label: t("games.factorio.options.autosaveMinutes"), description: t("games.factorio.options.autosaveMinutesDescription"), kind: "number", min: 0, max: 1440, default: 10, restartRequired: true, setting: "autosave_interval", ...advanced },
    { id: "autosaveSlots", label: t("games.factorio.options.autosavesKept"), description: t("games.factorio.options.autosavesKeptDescription"), kind: "number", min: 1, max: 100, default: 5, restartRequired: true, setting: "autosave_slots", ...advanced },
    { id: "returningPlayers", label: t("games.factorio.options.returningPlayersJoinAFullServer"), kind: "boolean", default: false, restartRequired: true, setting: "ignore_player_limit_for_returning_players", ...advanced },
    { id: "uploadSlots", label: t("games.factorio.options.uploadSlots"), description: t("games.factorio.options.uploadSlotsDescription"), kind: "number", min: 0, max: 100, default: 5, restartRequired: true, setting: "max_upload_slots", ...advanced },
    { id: "uploadSpeed", label: t("games.factorio.options.uploadSpeedLimit"), description: t("games.factorio.options.uploadSpeedLimitDescription"), kind: "number", min: 0, max: 1_000_000, default: 0, restartRequired: true, setting: "max_upload_in_kilobytes_per_second", ...advanced },
    { id: "preset", label: t("games.factorio.options.mapPreset"), description: t("games.factorio.options.mapPresetDescription"), kind: "select", choices: presets(), default: "default", restartRequired: true, scope: "world" },
    { id: "seed", label: t("games.factorio.options.seed"), description: t("games.factorio.options.seedDescription"), kind: "text", maxLength: 10, default: "", restartRequired: true, scope: "world" },
    { id: "spaceAge", label: t("games.factorio.options.spaceAge"), description: t("games.factorio.options.spaceAgeDescription"), kind: "boolean", default: true, restartRequired: true, scope: "world" },
];

/** The options a new map is made with, asked for in New World rather than Options. */
export const MAP_GENERATION: readonly string[] = options().filter((o) => o.scope === "world").map((o) => o.id);

export const factorio: GameDefinition = {
    id: "factorio", name: "Factorio", icon: "factory", art: gameArt("factorio"),
    softwareLabel: ({ version }) => (version ? `Factorio ${version}` : "Factorio"),
    // Wube publishes the headless server for Linux only, for x64 and arm64; the arm64 build hasn't been run here
    hostSupport: (host, game) => {
        if (host.os === "linux" && host.arch === "arm64") return { supported: false, reason: t("games.factorio.armRefusal") };
        return hostRoutes(() => t("games.factorio.headlessServer"), { os: ["linux"], arch: ["x64"] })(host, game);
    },
    describe() {
        return {
            options: options(), optionsWhileRunning: "locked", backupWhileRunning: "offline", control: { kind: "rcon", placeholder: t("games.factorio.consolePlaceholder") }, widgets: ["status", "console"],
            packages: [],
            calls: [
                "startServer", "stopServer", "restartServer", "runCommand", "loadConfig", "sayChat", "saveWorld",
                "listServerFiles", "readServerFile", "writeServerFile", "listLogFiles", "readLogFile", "readGameOptions", "writeGameOptions",
                "factorioRelease", "factorioInstall", "factorioStatus",
                "factorioWorlds", "factorioWorld", "factorioWorldDelete", "factorioWorldInspect", "factorioWorldImport", "factorioWorldDiscard",
                "factorioPlayers", "factorioKick", "factorioBan", "factorioUnban", "factorioList",
                ...AUTOMATION_CALLS,
            ],
            tabs: [
                { id: "overview", label: t("games.shared.tabs.overview"), icon: "dashboard", owner: "game", variant: "fill", compactVariant: "page" },
                { id: "chat", label: t("games.shared.tabs.chat"), icon: "chat", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill" },
                { id: "players", label: t("games.shared.tabs.players"), icon: "group", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill", width: "full" },
                { id: "worlds", label: t("games.shared.tabs.worlds"), icon: "public", group: t("games.shared.tabGroups.world"), owner: "game" },
                { id: "versions", label: t("games.shared.tabs.versions"), icon: "deployed_code", group: t("games.shared.tabGroups.software"), owner: "game" },
                { id: "options", label: t("games.shared.tabs.options"), icon: "tune", group: t("games.shared.tabGroups.server"), owner: "shared" },
                { id: "files", label: t("games.shared.tabs.files"), icon: "folder", group: t("games.shared.tabGroups.server"), owner: "shared", variant: "fill" },
                { id: "logs", label: t("games.shared.tabs.logs"), icon: "description", group: t("games.shared.tabGroups.server"), owner: "shared", variant: "fill" },
                { id: "backups", label: t("games.shared.tabs.backups"), icon: "backup", group: t("games.shared.tabGroups.server"), owner: "shared" },
                AUTOMATION_TAB,
                { id: "advanced", label: t("games.shared.tabs.advanced"), icon: "settings", group: t("games.shared.tabGroups.server"), owner: "shared" },
            ],
        };
    },
};
