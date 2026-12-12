import type { OptionSection } from "../types";
import { sourceGame, type SourceGameSpec, type SourceOption } from "../source";
import { t } from "../../lang";

/** Steam's id for Counter-Strike 2. Its dedicated server is the game's own download, run with -dedicated. */
export const CS2_APP_ID = 730;

/**
 * A way to play: the game_type and game_mode the server starts with, and the
 * config the game runs for it. The game runs `gamemode_<cfg>.cfg` after
 * server.cfg and `gamemode_<cfg>_server.cfg` after that, so the last is where
 * a server's own settings hold.
 */
export const MODES = {
    competitive: { get label() { return t("games.cs2.modes.competitive"); }, type: 0, mode: 1, cfg: "competitive" },
    casual: { get label() { return t("games.cs2.modes.casual"); }, type: 0, mode: 0, cfg: "casual" },
    wingman: { get label() { return t("games.cs2.modes.wingman"); }, type: 0, mode: 2, cfg: "competitive2v2" },
    deathmatch: { get label() { return t("games.cs2.modes.deathmatch"); }, type: 1, mode: 2, cfg: "deathmatch" },
    armsrace: { get label() { return t("games.cs2.modes.armsRace"); }, type: 1, mode: 0, cfg: "armsrace" },
} as const;
export type Cs2Mode = keyof typeof MODES;

const advanced = { tab: "advanced" } as const;

const options = (): readonly SourceOption[] => {
    const gameplay: OptionSection = { title: t("games.source.options.gameplay") };
    return [
        { id: "hostname", label: t("games.source.options.serverName"), kind: "text", maxLength: 64, default: t("games.cs2.options.serverNameDefault"), restartRequired: false, cvar: "hostname" },
        { id: "password", label: t("games.source.options.joinPassword"), kind: "secret", restartRequired: false },
        { id: "maxplayers", label: t("games.source.options.maximumPlayers"), kind: "number", min: 2, max: 64, default: 10, restartRequired: true },
        { id: "port", label: t("games.source.options.port"), description: t("games.source.options.portDescription"), kind: "number", min: 1, max: 65535, default: 27015, restartRequired: true, joinPort: true },
        { id: "internet", label: t("games.source.options.internetServer"), description: t("games.source.options.internetDescription"), kind: "boolean", default: true, restartRequired: true },
        { id: "map", label: t("games.source.options.map"), kind: "text", maxLength: 64, default: "de_dust2", restartRequired: true, scope: "overview" },
        { id: "gamemode", label: t("games.source.options.gameMode"), kind: "select", default: "competitive", restartRequired: true, choices: Object.entries(MODES).map(([value, { label }]) => ({ value, label })) },
        { id: "bot_quota", label: t("games.source.options.bots"), description: t("games.cs2.options.botsDescription"), kind: "number", min: 0, max: 32, default: 0, restartRequired: false, section: gameplay, cvar: "bot_quota" },
        {
            id: "bot_difficulty", label: t("games.cs2.options.botDifficulty"), kind: "select", default: "1", restartRequired: false, section: gameplay, cvar: "bot_difficulty",
            choices: [{ value: "0", label: t("games.cs2.options.botDifficultyChoices.easy") }, { value: "1", label: t("games.cs2.options.botDifficultyChoices.normal") }, { value: "2", label: t("games.cs2.options.botDifficultyChoices.hard") }, { value: "3", label: t("games.cs2.options.botDifficultyChoices.expert") }],
        },
        { id: "mp_autoteambalance", label: t("games.source.options.teamBalance"), description: t("games.source.options.teamBalanceDescription"), kind: "boolean", default: true, restartRequired: false, section: gameplay, cvar: "mp_autoteambalance" },
        { id: "token", label: t("games.source.options.token"), description: t("games.cs2.options.tokenDescription"), kind: "secret", noun: t("gameOptions.tokenNoun"), restartRequired: true, ...advanced },
    ];
};

export const CS2: SourceGameSpec = {
    id: "counter-strike-2",
    name: "Counter-Strike 2",
    icon: "sports_esports",
    appId: CS2_APP_ID,
    gameDir: "game/csgo",
    binaries: { linux: { executable: "game/bin/linuxsteamrt64/cs2", libraryDir: "game/bin/linuxsteamrt64" } },
    // the server reads its console on stdin; its remote console runs commands but answers with nothing
    control: "stdin",
    defaultPort: 27015,
    get options() { return options(); },
    get mapModes() { return { de: t("games.cs2.mapModes.bombDefusal"), cs: t("games.cs2.mapModes.hostageRescue"), ar: t("games.cs2.mapModes.armsRace") }; },
    // it plays the map it is on, round after round; there is no map cycle file
    rotation: false,
    // the 640×360 screenshot the game's map picker shows
    installPictures: { archive: "pak01_dir.vpk", path: "panorama/images/map_icons/screenshots/360p/{map}_png.vtex_c" },
};

export const cs2 = sourceGame(CS2);
