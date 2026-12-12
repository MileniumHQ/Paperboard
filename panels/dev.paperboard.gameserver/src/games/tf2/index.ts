import type { OptionSection } from "../types";
import { sourceGame, type SourceGameSpec, type SourceOption } from "../source";
import { t } from "../../lang";

const advanced = { tab: "advanced" } as const;

const options = (): readonly SourceOption[] => {
    const gameplay: OptionSection = { title: t("games.source.options.gameplay") };
    return [
        { id: "hostname", label: t("games.source.options.serverName"), kind: "text", maxLength: 64, default: t("games.tf2.options.serverNameDefault"), restartRequired: false, cvar: "hostname" },
        { id: "password", label: t("games.source.options.joinPassword"), kind: "secret", restartRequired: false },
        { id: "maxplayers", label: t("games.source.options.maximumPlayers"), kind: "number", min: 2, max: 32, default: 24, restartRequired: true },
        { id: "port", label: t("games.source.options.port"), description: t("games.source.options.portDescriptionRcon"), kind: "number", min: 1, max: 65535, default: 27015, restartRequired: true, joinPort: true },
        { id: "internet", label: t("games.source.options.internetServer"), description: t("games.source.options.internetDescription"), kind: "boolean", default: true, restartRequired: true },
        { id: "map", label: t("games.source.options.map"), kind: "text", maxLength: 64, default: "ctf_2fort", restartRequired: true, scope: "overview" },
        { id: "mp_timelimit", label: t("games.tf2.options.timeLimit"), description: t("games.tf2.options.timeLimitDescription"), kind: "number", min: 0, max: 600, default: 0, restartRequired: false, section: gameplay, cvar: "mp_timelimit" },
        { id: "mp_winlimit", label: t("games.tf2.options.winLimit"), description: t("games.tf2.options.winLimitDescription"), kind: "number", min: 0, max: 100, default: 0, restartRequired: false, section: gameplay, cvar: "mp_winlimit" },
        { id: "tf_bot_quota", label: t("games.source.options.bots"), description: t("games.tf2.options.botsDescription"), kind: "number", min: 0, max: 31, default: 0, restartRequired: false, section: gameplay, cvar: "tf_bot_quota" },
        { id: "mp_autoteambalance", label: t("games.source.options.teamBalance"), description: t("games.source.options.teamBalanceDescription"), kind: "boolean", default: true, restartRequired: false, section: gameplay, cvar: "mp_autoteambalance" },
        { id: "tf_weapon_criticals", label: t("games.tf2.options.randomCrits"), kind: "boolean", default: true, restartRequired: false, section: gameplay, cvar: "tf_weapon_criticals" },
        { id: "mp_friendlyfire", label: t("games.tf2.options.friendlyFire"), description: t("games.tf2.options.friendlyFireDescription"), kind: "boolean", default: false, restartRequired: false, section: gameplay, cvar: "mp_friendlyfire" },
        { id: "sv_alltalk", label: t("games.tf2.options.allTalk"), description: t("games.tf2.options.allTalkDescription"), kind: "boolean", default: false, restartRequired: false, section: gameplay, cvar: "sv_alltalk" },
        { id: "rconPassword", label: t("games.source.options.rconPassword"), description: t("games.source.options.rconPasswordDescription"), kind: "secret", restartRequired: true, ...advanced },
        { id: "token", label: t("games.source.options.token"), description: t("games.tf2.options.tokenDescription"), kind: "secret", noun: t("gameOptions.tokenNoun"), restartRequired: true, ...advanced },
    ];
};

export const TF2: SourceGameSpec = {
    id: "team-fortress-2",
    name: "Team Fortress 2",
    icon: "sports_esports",
    appId: 232250,
    gameDir: "tf",
    binaries: { linux: { executable: "srcds_linux64", libraryDir: "bin/linux64" }, win32: { executable: "srcds_win64.exe" } },
    // replay_srv.so links it; Debian and Ubuntu have it, Arch and Fedora don't
    get libraryPackages() { return { "libcurl-gnutls.so.4": { id: "libcurl-gnutls", purpose: t("games.tf2.curlPurpose") } }; },
    sourcemod: true,
    defaultPort: 27015,
    get options() { return options(); },
    get roleNames() { return { heavyweapons: t("games.tf2.roleHeavy") }; },
    get mapModes() {
        return {
            arena: t("games.tf2.mapModes.arena"), cp: t("games.tf2.mapModes.controlPoint"), cppl: t("games.tf2.mapModes.controlPointPayload"), ctf: t("games.tf2.mapModes.captureTheFlag"), koth: t("games.tf2.mapModes.kingOfTheHill"), "2koth": t("games.tf2.mapModes.kingOfTheHill"),
            mvm: t("games.tf2.mapModes.mannVsMachine"), pass: t("games.tf2.mapModes.passTime"), pd: t("games.tf2.mapModes.playerDestruction"), pl: t("games.tf2.mapModes.payload"), plr: t("games.tf2.mapModes.payloadRace"), rd: t("games.tf2.mapModes.robotDestruction"),
            sd: t("games.tf2.mapModes.specialDelivery"), tc: t("games.tf2.mapModes.territorialControl"), tow: t("games.tf2.mapModes.tugOfWar"), tr: t("games.tf2.mapModes.training"), vsh: t("games.tf2.mapModes.versusSaxtonHale"), zi: t("games.tf2.mapModes.zombieInfection"),
        };
    },
    // the server ships no map pictures; the wiki shows one of each map it installs
    get mapPictures() { return { name: t("games.tf2.mapPicturesName"), endpoint: "tf2-wiki", path: "/wiki/List_of_maps" } as const; },
    workshop: { game: "tf2" },
};

export const tf2 = sourceGame(TF2);
