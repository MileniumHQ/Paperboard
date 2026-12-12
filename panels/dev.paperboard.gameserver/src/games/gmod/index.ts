import type { OptionSection } from "../types";
import { sourceGame, type SourceGameSpec, type SourceOption } from "../source";
import { t } from "../../lang";

const advanced = { tab: "advanced" } as const;

const options = (): readonly SourceOption[] => {
    const sandbox: OptionSection = { title: t("games.gmod.sandbox.title"), description: t("games.gmod.sandbox.description") };
    return [
        { id: "hostname", label: t("games.source.options.serverName"), kind: "text", maxLength: 64, default: t("games.gmod.options.serverNameDefault"), restartRequired: false, cvar: "hostname" },
        { id: "password", label: t("games.source.options.joinPassword"), kind: "secret", restartRequired: false },
        { id: "maxplayers", label: t("games.source.options.maximumPlayers"), kind: "number", min: 2, max: 128, default: 16, restartRequired: true },
        { id: "port", label: t("games.source.options.port"), description: t("games.source.options.portDescriptionRcon"), kind: "number", min: 1, max: 65535, default: 27015, restartRequired: true, joinPort: true },
        { id: "internet", label: t("games.source.options.internetServer"), description: t("games.source.options.internetDescription"), kind: "boolean", default: true, restartRequired: true },
        { id: "map", label: t("games.source.options.map"), kind: "text", maxLength: 64, default: "gm_construct", restartRequired: true, scope: "overview" },
        { id: "gamemode", label: t("games.source.options.gameMode"), description: t("games.gmod.options.gameModeDescription"), kind: "text", maxLength: 64, default: "sandbox", restartRequired: true },
        { id: "workshopCollection", label: t("games.gmod.options.workshopCollection"), description: t("games.gmod.options.workshopCollectionDescription"), kind: "text", maxLength: 200, default: "", restartRequired: true },
        { id: "sbox_noclip", label: t("games.gmod.options.noclip"), description: t("games.gmod.options.noclipDescription"), kind: "boolean", default: true, restartRequired: false, section: sandbox, cvar: "sbox_noclip" },
        { id: "sbox_godmode", label: t("games.gmod.options.godMode"), description: t("games.gmod.options.godModeDescription"), kind: "boolean", default: false, restartRequired: false, section: sandbox, cvar: "sbox_godmode" },
        { id: "sbox_playershurtplayers", label: t("games.gmod.options.playerDamage"), description: t("games.gmod.options.playerDamageDescription"), kind: "boolean", default: true, restartRequired: false, section: sandbox, cvar: "sbox_playershurtplayers" },
        { id: "sbox_weapons", label: t("games.gmod.options.startingWeapons"), description: t("games.gmod.options.startingWeaponsDescription"), kind: "boolean", default: true, restartRequired: false, section: sandbox, cvar: "sbox_weapons" },
        { id: "sbox_maxprops", label: t("games.gmod.options.propsPerPlayer"), kind: "number", min: 0, max: 10000, default: 200, restartRequired: false, section: sandbox, cvar: "sbox_maxprops" },
        { id: "rconPassword", label: t("games.source.options.rconPassword"), description: t("games.source.options.rconPasswordDescription"), kind: "secret", restartRequired: true, ...advanced },
        { id: "token", label: t("games.source.options.token"), description: t("games.gmod.options.tokenDescription"), kind: "secret", noun: t("gameOptions.tokenNoun"), restartRequired: true, ...advanced },
    ];
};

/** Steam's id for the Garry's Mod Dedicated Server; the game itself is app 4000. */
export const GMOD_APP_ID = 4020;

export const GMOD: SourceGameSpec = {
    id: "garrys-mod",
    name: "Garry's Mod",
    icon: "construction",
    appId: GMOD_APP_ID,
    // the public branch's Linux server is 32-bit: it needs 32-bit system libraries, and
    // holds its console output where stdbuf (a 64-bit library) can't reach it. Players on
    // either branch join a server on either.
    branch: "x86-64",
    gameDir: "garrysmod",
    // the game's thumbnails, and those a map someone adds brings
    installPictures: { archive: "garrysmod_dir.vpk", path: "maps/thumb/{map}.png", loose: "maps/thumb/{map}.png" },
    binaries: { linux: { executable: "bin/linux64/srcds", libraryDir: "bin/linux64" }, win32: { executable: "srcds_win64.exe" } },
    steamIds: "steam2",
    rconReadsTls: true,
    // add-ons and what they save, and the database the game keeps players' data in
    keeps: { folders: ["addons", "data"], files: ["sv.db"] },
    offlineBackups: true,
    defaultPort: 27015,
    get options() { return options(); },
};

export const gmod = sourceGame(GMOD);
