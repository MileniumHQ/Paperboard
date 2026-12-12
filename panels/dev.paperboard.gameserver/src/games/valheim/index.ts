import type { GameDefinition, GameOption, OptionSection } from "../types";
import { gameArt } from "../art";
import { AUTOMATION_CALLS, AUTOMATION_TAB } from "../automation";
import { hostRoutes } from "../host";
import { t } from "../../lang";

/** Steam's id for the Valheim Dedicated Server; SteamCMD downloads it anonymously. */
export const VALHEIM_APP_ID = 896660;
/** The game's own id, which the server reports to Steam as it runs (start_server.sh's SteamAppId). */
export const VALHEIM_CLIENT_APP_ID = 892970;
/** The server turns a player away once ten are on (ZNet.RPC_PeerInfo); no option changes it. */
export const VALHEIM_MAX_PLAYERS = 10;
/** The server's password rule (FejdStartup.m_minimumPasswordLength). */
export const VALHEIM_PASSWORD_MIN = 5;

/** An option, and the server argument that carries it at each start. */
export type ValheimOption = GameOption & { arg?: string };

const modifiers = (): OptionSection => ({
    title: t("games.valheim.options.modifiers.title"),
    description: t("games.valheim.options.modifiers.description"),
});
const normal = () => ({ value: "default", label: t("games.valheim.options.normal") }) as const;
const choice = (value: string, label: string) => ({ value, label });
/** A world modifier and the values the server takes for it (WorldModifierOption), Normal first. */
const modifier = (id: string, label: string, description: string, choices: { value: string; label: string }[]): ValheimOption => ({
    id, label, description, kind: "select", default: "default", restartRequired: true, section: modifiers(), choices: [normal(), ...choices],
});
/** A world modifier switch (`-setkey`). */
const key = (id: string, label: string, description: string): ValheimOption => ({ id, label, description, kind: "boolean", default: false, restartRequired: true, section: modifiers() });
const advanced = { tab: "advanced", restartRequired: true } as const;

export const PRESETS = ["normal", "casual", "easy", "hard", "hardcore", "immersive", "hammer"] as const;
export const MODIFIERS = ["combat", "deathpenalty", "resources", "raids", "portals"] as const;
export const KEYS = ["nobuildcost", "playerevents", "passivemobs", "nomap"] as const;

export const options = (): readonly ValheimOption[] => [
    { id: "name", label: t("games.valheim.options.serverName"), description: t("games.valheim.options.serverNameDescription"), kind: "text", maxLength: 64, default: t("games.valheim.options.serverNameDefault"), restartRequired: true },
    { id: "world", label: t("games.valheim.options.world"), description: t("games.valheim.options.worldDescription"), kind: "text", maxLength: 40, default: t("games.valheim.options.worldDefault"), restartRequired: true },
    { id: "password", label: t("games.shared.options.joinPassword"), description: t("games.valheim.options.joinPasswordDescription"), kind: "secret", restartRequired: true },
    { id: "port", label: t("games.shared.options.port"), description: t("games.valheim.options.portDescription"), kind: "number", min: 1024, max: 65534, default: 2456, restartRequired: true, joinPort: true },
    { id: "public", label: t("games.valheim.options.public"), description: t("games.valheim.options.publicDescription"), kind: "boolean", default: false, restartRequired: true },
    { id: "crossplay", label: t("games.valheim.options.crossplay"), description: t("games.valheim.options.crossplayDescription"), kind: "boolean", default: false, restartRequired: true },
    {
        id: "preset", label: t("games.valheim.options.preset.label"), description: t("games.valheim.options.preset.description"), kind: "select", default: "normal", restartRequired: true, section: modifiers(),
        choices: [choice("normal", t("games.valheim.options.preset.normal")), choice("casual", t("games.valheim.options.preset.casual")), choice("easy", t("games.valheim.options.preset.easy")), choice("hard", t("games.valheim.options.preset.hard")), choice("hardcore", t("games.valheim.options.preset.hardcore")), choice("immersive", t("games.valheim.options.preset.immersive")), choice("hammer", t("games.valheim.options.preset.hammer"))],
    },
    modifier("combat", t("games.valheim.options.modifiers.combat.label"), t("games.valheim.options.modifiers.combat.description"), [choice("veryeasy", t("games.valheim.options.modifiers.combat.veryeasy")), choice("easy", t("games.valheim.options.modifiers.combat.easy")), choice("hard", t("games.valheim.options.modifiers.combat.hard")), choice("veryhard", t("games.valheim.options.modifiers.combat.veryhard"))]),
    modifier("deathpenalty", t("games.valheim.options.modifiers.deathpenalty.label"), t("games.valheim.options.modifiers.deathpenalty.description"), [choice("casual", t("games.valheim.options.modifiers.deathpenalty.casual")), choice("veryeasy", t("games.valheim.options.modifiers.deathpenalty.veryeasy")), choice("easy", t("games.valheim.options.modifiers.deathpenalty.easy")), choice("hard", t("games.valheim.options.modifiers.deathpenalty.hard")), choice("hardcore", t("games.valheim.options.modifiers.deathpenalty.hardcore"))]),
    modifier("resources", t("games.valheim.options.modifiers.resources.label"), t("games.valheim.options.modifiers.resources.description"), [choice("muchless", t("games.valheim.options.modifiers.resources.muchless")), choice("less", t("games.valheim.options.modifiers.resources.less")), choice("more", t("games.valheim.options.modifiers.resources.more")), choice("muchmore", t("games.valheim.options.modifiers.resources.muchmore")), choice("most", t("games.valheim.options.modifiers.resources.most"))]),
    modifier("raids", t("games.valheim.options.modifiers.raids.label"), t("games.valheim.options.modifiers.raids.description"), [choice("none", t("games.valheim.options.modifiers.raids.none")), choice("muchless", t("games.valheim.options.modifiers.raids.muchless")), choice("less", t("games.valheim.options.modifiers.raids.less")), choice("more", t("games.valheim.options.modifiers.raids.more")), choice("muchmore", t("games.valheim.options.modifiers.raids.muchmore"))]),
    modifier("portals", t("games.valheim.options.modifiers.portals.label"), t("games.valheim.options.modifiers.portals.description"), [choice("casual", t("games.valheim.options.modifiers.portals.casual")), choice("hard", t("games.valheim.options.modifiers.portals.hard")), choice("veryhard", t("games.valheim.options.modifiers.portals.veryhard"))]),
    key("nobuildcost", t("games.valheim.options.modifiers.nobuildcost.label"), t("games.valheim.options.modifiers.nobuildcost.description")),
    key("playerevents", t("games.valheim.options.modifiers.playerevents.label"), t("games.valheim.options.modifiers.playerevents.description")),
    key("passivemobs", t("games.valheim.options.modifiers.passivemobs.label"), t("games.valheim.options.modifiers.passivemobs.description")),
    key("nomap", t("games.valheim.options.modifiers.nomap.label"), t("games.valheim.options.modifiers.nomap.description")),
    { id: "saveinterval", label: t("games.valheim.options.autosaveMinutes"), description: t("games.valheim.options.autosaveMinutesDescription"), kind: "number", min: 1, max: 240, default: 30, ...advanced },
    { id: "backups", label: t("games.valheim.options.worldBackups"), description: t("games.valheim.options.worldBackupsDescription"), kind: "number", min: 0, max: 20, default: 4, ...advanced },
    { id: "backupshort", label: t("games.valheim.options.firstBackupMinutes"), description: t("games.valheim.options.firstBackupMinutesDescription"), kind: "number", min: 5, max: 1440, default: 120, ...advanced },
    { id: "backuplong", label: t("games.valheim.options.laterBackupMinutes"), description: t("games.valheim.options.laterBackupMinutesDescription"), kind: "number", min: 5, max: 10080, default: 720, ...advanced },
];

export const valheim: GameDefinition = {
    id: "valheim", name: "Valheim", icon: "forest", art: gameArt("valheim"),
    softwareLabel: ({ version }) => (version ? `Valheim ${version}` : "Valheim"),
    // the Windows server saves only when Ctrl+C reaches its console, which Paperboard can't send it yet; macOS has no server
    hostSupport: (host, game) => {
        if (host.os === "win32" && host.arch === "x64") return { supported: false, reason: t("games.valheim.windowsRefusal") };
        return hostRoutes(() => t("games.shared.dedicatedServer", { game: "Valheim" }), { os: ["linux"], arch: ["x64"] })(host, game);
    },
    describe() {
        return {
            options: options(), optionsWhileRunning: "next-start", backupWhileRunning: "offline",
            // the server reads no console input; admins and bans are its list files
            control: { kind: "none" }, widgets: ["status"],
            packages: [{ id: "steamcmd", purpose: t("games.source.steamcmdPurpose", { game: "Valheim" }) }],
            calls: ["startServer", "stopServer", "restartServer", "loadConfig", "listServerFiles", "readServerFile", "writeServerFile", "listLogFiles", "readLogFile", "readGameOptions", "writeGameOptions", "steamInstall", "steamInfo", "steamSize", "steamLatest", "valheimSession", "valheimPlayers", "valheimList", ...AUTOMATION_CALLS],
            tabs: [
                { id: "overview", label: t("games.shared.tabs.overview"), icon: "dashboard", owner: "game", variant: "fill", compactVariant: "page" },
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
