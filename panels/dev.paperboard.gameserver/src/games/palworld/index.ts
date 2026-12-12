import type { GameDefinition, GameOption, OptionSection } from "../types";
import { gameArt } from "../art";
import { AUTOMATION_CALLS, AUTOMATION_TAB } from "../automation";
import { hostRoutes } from "../host";
import { VISUAL_CPP_X64 } from "../windowsRuntime";
import type { IniType } from "./ini";
import { t } from "../../lang";

/** Steam's id for the Palworld Dedicated Server; SteamCMD downloads it anonymously. */
export const PALWORLD_APP_ID = 2394010;

/** An option and the PalWorldSettings.ini key that stores it; options without one live in the panel's settings or the vault. */
export type PalworldOption = GameOption & { ini?: { key: string; type: IniType } };

const ini = (key: string, type: IniType) => ({ ini: { key, type } });
const balance = (): OptionSection => ({ title: t("games.palworld.options.balance.title"), description: t("games.palworld.options.balance.description") });
const rate = (key: string, label: string, max = 5, min = 0.1): PalworldOption => ({ id: key, label, kind: "number", min, max, step: 0.1, default: 1, restartRequired: true, section: balance(), ...ini(key, "float") });
const advanced = { tab: "advanced" } as const;

export const options = (): readonly PalworldOption[] => [
    { id: "ServerName", label: t("games.shared.options.serverName"), kind: "text", maxLength: 64, default: t("games.palworld.options.serverNameDefault"), restartRequired: true, ...ini("ServerName", "string") },
    { id: "ServerDescription", label: t("games.palworld.options.description"), kind: "text", maxLength: 256, default: "", restartRequired: true, scope: "overview", ...ini("ServerDescription", "string") },
    { id: "password", label: t("games.shared.options.joinPassword"), kind: "secret", restartRequired: true },
    { id: "ServerPlayerMaxNum", label: t("games.shared.options.maximumPlayers"), kind: "number", min: 1, max: 32, default: 32, restartRequired: true, ...ini("ServerPlayerMaxNum", "int") },
    { id: "port", label: t("games.shared.options.port"), description: t("games.palworld.options.portDescription"), kind: "number", min: 1, max: 65535, default: 8211, restartRequired: true, joinPort: true },
    { id: "community", label: t("games.palworld.options.communityServer"), description: t("games.palworld.options.communityServerDescription"), kind: "boolean", default: false, restartRequired: true },
    {
        id: "DeathPenalty", label: t("games.palworld.options.deathPenalty"), description: t("games.palworld.options.deathPenaltyDescription"), kind: "select", default: "Item", restartRequired: true, ...ini("DeathPenalty", "enum"),
        choices: [{ value: "None", label: t("games.palworld.options.nothing") }, { value: "Item", label: t("games.palworld.options.itemsNotEquipment") }, { value: "ItemAndEquipment", label: t("games.palworld.options.itemsAndEquipment") }, { value: "All", label: t("games.palworld.options.itemsEquipmentAndPals") }],
    },
    { id: "bIsPvP", label: t("games.palworld.options.pvp"), description: t("games.palworld.options.pvpDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bIsPvP", "bool") },
    { id: "bEnablePlayerToPlayerDamage", label: t("games.palworld.options.playerDamage"), description: t("games.palworld.options.playerDamageDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bEnablePlayerToPlayerDamage", "bool") },
    { id: "bEnableFriendlyFire", label: t("games.palworld.options.friendlyFire"), description: t("games.palworld.options.friendlyFireDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bEnableFriendlyFire", "bool") },
    { id: "bHardcore", label: t("games.palworld.options.hardcore"), description: t("games.palworld.options.hardcoreDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bHardcore", "bool") },
    { id: "bPalLost", label: t("games.palworld.options.losePalsOnDeath"), description: t("games.palworld.options.losePalsOnDeathDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bPalLost", "bool") },
    { id: "bEnableInvaderEnemy", label: t("games.palworld.options.raids"), description: t("games.palworld.options.raidsDescription"), kind: "boolean", default: true, restartRequired: true, ...ini("bEnableInvaderEnemy", "bool") },
    { id: "bEnableFastTravel", label: t("games.palworld.options.fastTravel"), kind: "boolean", default: true, restartRequired: true, ...ini("bEnableFastTravel", "bool") },
    { id: "bIsStartLocationSelectByMap", label: t("games.palworld.options.chooseStartLocation"), description: t("games.palworld.options.chooseStartLocationDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bIsStartLocationSelectByMap", "bool") },
    { id: "bShowPlayerList", label: t("games.palworld.options.playerList"), description: t("games.palworld.options.playerListDescription"), kind: "boolean", default: false, restartRequired: true, ...ini("bShowPlayerList", "bool") },
    { id: "bIsShowJoinLeftMessage", label: t("games.palworld.options.joinAndLeaveMessages"), description: t("games.palworld.options.joinAndLeaveMessagesDescription"), kind: "boolean", default: true, restartRequired: true, ...ini("bIsShowJoinLeftMessage", "bool") },
    { id: "bEnableVoiceChat", label: t("games.palworld.options.voiceChat"), kind: "boolean", default: false, restartRequired: true, ...ini("bEnableVoiceChat", "bool") },
    rate("ExpRate", t("games.palworld.options.experience"), 20),
    rate("PalCaptureRate", t("games.palworld.options.captureRate"), 2, 0.5),
    rate("PalSpawnNumRate", t("games.palworld.options.palSpawns"), 3, 0.5),
    rate("DayTimeSpeedRate", t("games.palworld.options.daySpeed")),
    rate("NightTimeSpeedRate", t("games.palworld.options.nightSpeed")),
    rate("PalDamageRateAttack", t("games.palworld.options.damageByPals")),
    rate("PalDamageRateDefense", t("games.palworld.options.damageToPals")),
    rate("PlayerDamageRateAttack", t("games.palworld.options.damageByPlayers")),
    rate("PlayerDamageRateDefense", t("games.palworld.options.damageToPlayers")),
    rate("PlayerStomachDecreaceRate", t("games.palworld.options.playerHunger")),
    rate("PlayerStaminaDecreaceRate", t("games.palworld.options.playerStaminaUse")),
    rate("PalStomachDecreaceRate", t("games.palworld.options.palHunger")),
    rate("PalStaminaDecreaceRate", t("games.palworld.options.palStaminaUse")),
    rate("WorkSpeedRate", t("games.palworld.options.workSpeed")),
    rate("CollectionDropRate", t("games.palworld.options.gatheredItems"), 3, 0.5),
    rate("EnemyDropItemRate", t("games.palworld.options.enemyDrops"), 3, 0.5),
    rate("PalEggDefaultHatchingTime", t("games.palworld.options.eggHatchingHours"), 240, 0),
    { id: "adminPassword", label: t("games.palworld.options.adminPassword"), description: t("games.palworld.options.adminPasswordDescription"), kind: "secret", restartRequired: true, ...advanced },
    { id: "BaseCampMaxNumInGuild", label: t("games.palworld.options.basesPerGuild"), kind: "number", min: 1, max: 10, default: 4, restartRequired: true, ...advanced, ...ini("BaseCampMaxNumInGuild", "int") },
    { id: "BaseCampWorkerMaxNum", label: t("games.palworld.options.palsPerBase"), description: t("games.palworld.options.palsPerBaseDescription"), kind: "number", min: 1, max: 50, default: 15, restartRequired: true, ...advanced, ...ini("BaseCampWorkerMaxNum", "int") },
    { id: "GuildPlayerMaxNum", label: t("games.palworld.options.playersPerGuild"), kind: "number", min: 1, max: 100, default: 20, restartRequired: true, ...advanced, ...ini("GuildPlayerMaxNum", "int") },
    { id: "AutoSaveSpan", label: t("games.palworld.options.autosaveSeconds"), description: t("games.palworld.options.autosaveSecondsDescription"), kind: "number", min: 30, max: 3600, default: 30, restartRequired: true, ...advanced, ...ini("AutoSaveSpan", "float") },
    { id: "bIsUseBackupSaveData", label: t("games.palworld.options.worldBackups"), description: t("games.palworld.options.worldBackupsDescription"), kind: "boolean", default: true, restartRequired: true, ...advanced, ...ini("bIsUseBackupSaveData", "bool") },
    { id: "DropItemMaxNum", label: t("games.palworld.options.droppedItems"), description: t("games.palworld.options.droppedItemsDescription"), kind: "number", min: 100, max: 10000, default: 3000, restartRequired: true, ...advanced, ...ini("DropItemMaxNum", "int") },
    { id: "MaxBuildingLimitNum", label: t("games.palworld.options.buildingsPerPlayer"), description: t("games.palworld.options.buildingsPerPlayerDescription"), kind: "number", min: 0, max: 100000, default: 0, restartRequired: true, ...advanced, ...ini("MaxBuildingLimitNum", "int") },
    { id: "ChatPostLimitPerMinute", label: t("games.palworld.options.chatMessagesPerMinute"), kind: "number", min: 1, max: 600, default: 30, restartRequired: true, ...advanced, ...ini("ChatPostLimitPerMinute", "int") },
    { id: "SupplyDropSpan", label: t("games.palworld.options.supplyDropMinutes"), description: t("games.palworld.options.supplyDropMinutesDescription"), kind: "number", min: 1, max: 1440, default: 180, restartRequired: true, ...advanced, ...ini("SupplyDropSpan", "int") },
    { id: "bAllowClientMod", label: t("games.palworld.options.moddedPlayers"), description: t("games.palworld.options.moddedPlayersDescription"), kind: "boolean", default: true, restartRequired: true, ...advanced, ...ini("bAllowClientMod", "bool") },
    { id: "bUseAuth", label: t("games.palworld.options.verifyPlayers"), description: t("games.palworld.options.verifyPlayersDescription"), kind: "boolean", default: true, restartRequired: true, ...advanced, ...ini("bUseAuth", "bool") },
];

export const palworld: GameDefinition = {
    id: "palworld", name: "Palworld", icon: "pets", art: gameArt("palworld"),
    softwareLabel: ({ version }) => (version ? `Palworld ${version}` : "Palworld"),
    hostSupport: hostRoutes(() => t("games.shared.dedicatedServer", { game: "Palworld" }), { os: ["linux", "win32"], arch: ["x64"] }),
    describe() {
        return {
            options: options(), optionsWhileRunning: "next-start", backupWhileRunning: "offline",
            // Palworld reads no console input; Paperboard reaches it over its REST API
            control: { kind: "broadcast" }, widgets: ["status"],
            packages: [{ id: "steamcmd", purpose: t("games.source.steamcmdPurpose", { game: "Palworld" }) }, VISUAL_CPP_X64.package],
            calls: ["startServer", "stopServer", "restartServer", "loadConfig", "sayChat", "saveWorld", "listServerFiles", "readServerFile", "writeServerFile", "listLogFiles", "readLogFile", "readGameOptions", "writeGameOptions", "steamInstall", "steamInfo", "steamSize", "steamLatest", "palworldMetrics", "palworldPlayers", "palworldKick", "palworldBan", "palworldUnban", ...AUTOMATION_CALLS],
            tabs: [
                { id: "overview", label: t("games.shared.tabs.overview"), icon: "dashboard", owner: "game", variant: "fill", compactVariant: "page" },
                { id: "chat", label: t("games.shared.tabs.chat"), icon: "chat", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill" },
                { id: "players", label: t("games.shared.tabs.players"), icon: "group", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill", width: "full" },
                { id: "versions", label: t("games.shared.tabs.updates"), icon: "update", group: t("games.shared.tabGroups.software"), owner: "game" },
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
