import type { GameDefinition, GameOption, OptionSection } from "../types";
import { gameArt } from "../art";
import { AUTOMATION_CALLS, AUTOMATION_TAB } from "../automation";
import { hostRoutes } from "../host";
import { t } from "../../lang";

/** Steam's id for the Rust Dedicated Server, which SteamCMD downloads anonymously; the game itself is app 252490. */
export const RUST_APP_ID = 258550;

/**
 * An option and the server variable that holds it, given on the command line
 * at each start and, when restartRequired is false, set at once on a running
 * server over its remote console. Options without one are ports and the
 * password, kept in the panel's settings and the vault.
 */
export type RustOption = GameOption & { convar?: string };

const map = (): OptionSection => ({ title: t("games.rust.options.map.title"), description: t("games.rust.options.map.description") });
const advanced = { tab: "advanced" } as const;

export const options = (): readonly RustOption[] => [
    { id: "hostname", label: t("games.shared.options.serverName"), kind: "text", maxLength: 64, default: t("games.rust.options.serverNameDefault"), restartRequired: false, convar: "server.hostname" },
    { id: "description", label: t("games.rust.options.description"), description: t("games.rust.options.descriptionDescription"), kind: "text", maxLength: 512, default: "", restartRequired: false, convar: "server.description" },
    { id: "maxplayers", label: t("games.shared.options.maximumPlayers"), kind: "number", min: 1, max: 500, default: 50, restartRequired: false, convar: "server.maxplayers" },
    { id: "port", label: t("games.shared.options.port"), description: t("games.rust.options.portDescription"), kind: "number", min: 1, max: 65535, default: 28015, restartRequired: true, joinPort: true },
    {
        id: "gamemode", label: t("games.rust.options.gameMode"), kind: "select", default: "vanilla", restartRequired: true, convar: "server.gamemode",
        choices: [{ value: "vanilla", label: t("games.rust.options.vanilla") }, { value: "softcore", label: t("games.rust.options.softcore") }, { value: "hardcore", label: t("games.rust.options.hardcore") }],
    },
    { id: "pve", label: t("games.rust.options.pve"), description: t("games.rust.options.pveDescription"), kind: "boolean", default: false, restartRequired: false, convar: "server.pve" },
    { id: "worldsize", label: t("games.rust.options.mapSize"), description: t("games.rust.options.mapSizeDescription"), kind: "slider", min: 1000, max: 6000, step: 500, unit: "m", marks: [1000, 3000, 4500, 6000], default: 3000, restartRequired: true, section: map(), convar: "server.worldsize" },
    { id: "seed", label: t("games.rust.options.mapSeed"), description: t("games.rust.options.mapSeedDescription"), kind: "number", min: 0, max: 2147483647, restartRequired: true, section: map(), convar: "server.seed" },
    { id: "saveinterval", label: t("games.rust.options.autosaveSeconds"), description: t("games.rust.options.autosaveSecondsDescription"), kind: "number", min: 60, max: 3600, default: 600, restartRequired: false, convar: "server.saveinterval", ...advanced },
    { id: "rconPassword", label: t("games.source.options.rconPassword"), description: t("games.rust.options.rconPasswordDescription"), kind: "secret", restartRequired: true, ...advanced },
];

/** What the Map tab shows: the map the server makes and plays, and whether it has been made yet. */
export interface RustMapView {
    size: number;
    seed: number;
    /** the map's files are in the server folder: the server has started on it */
    made: boolean;
    /** players' learned blueprints are in the server folder */
    blueprints: boolean;
}

/** What a wipe leaves: the new map, and whether it moved an old map to the trash. */
export interface RustWipeResult extends RustMapView {
    trashed: boolean;
}

export const rust: GameDefinition = {
    id: "rust", name: "Rust", icon: "forest", art: gameArt("rust"),
    softwareLabel: ({ version }) => (version ? `Rust ${version}` : "Rust"),
    hostSupport: hostRoutes(() => t("games.shared.dedicatedServer", { game: "Rust" }), { os: ["linux", "win32"], arch: ["x64"] }),
    describe() {
        return {
            options: options(), optionsWhileRunning: "next-start", backupWhileRunning: "offline",
            // Rust reads no console input; commands go over its WebSocket remote console
            control: { kind: "rcon" }, widgets: ["status", "console"],
            packages: [{ id: "steamcmd", purpose: t("games.source.steamcmdPurpose", { game: "Rust" }) }],
            calls: ["startServer", "stopServer", "restartServer", "runCommand", "loadConfig", "sayChat", "saveWorld", "listServerFiles", "readServerFile", "writeServerFile", "listLogFiles", "readLogFile", "readGameOptions", "writeGameOptions", "steamInstall", "steamInfo", "steamSize", "steamLatest", "rustMetrics", "rustPlayers", "rustKick", "rustBan", "rustUnban", "rustMap", "rustMapPicture", "rustMapDraw", "rustWipe", ...AUTOMATION_CALLS],
            tabs: [
                { id: "overview", label: t("games.shared.tabs.overview"), icon: "dashboard", owner: "game", variant: "fill", compactVariant: "page" },
                { id: "chat", label: t("games.shared.tabs.chat"), icon: "chat", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill" },
                { id: "players", label: t("games.shared.tabs.players"), icon: "group", group: t("games.shared.tabGroups.play"), owner: "game", variant: "fill", width: "full" },
                { id: "map", label: t("games.shared.tabs.map"), icon: "map", group: t("games.shared.tabGroups.play"), owner: "game" },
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
