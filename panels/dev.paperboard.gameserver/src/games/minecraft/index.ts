import semver from "semver";
import type { GameDefinition, GameOptions, GameTab } from "../types";
import { gameArt } from "../art";
import { AUTOMATION_TAB } from "../automation";
import { SOFTWARE, type ServerSoftwareType } from "../../software/catalog";
import { CROSSPLAY } from "../../software/crossplay";
import { MODPACK_LOADER } from "../../core/modpack";
import { versionSupports, type CapabilityName } from "../../lib/versionProfile";
import { SOFTWARE_NAMES, getRequiredJavaVersion } from "../../lib/software";
import { minecraftOptions } from "./options";
import { minecraftEula } from "./eula";
import { MINECRAFT_CALLS, type CallName } from "../../service/contract";
import { t } from "../../lang";

export function minecraftSoftware(value: string): ServerSoftwareType {
    if (!Object.hasOwn(SOFTWARE, value)) throw new Error(`Unsupported Minecraft software: ${value}`);
    return value as ServerSoftwareType;
}
const tab = (id: string, label: string, icon: string, group?: string, extra: Partial<GameTab> = {}): GameTab =>
    ({ id, label, icon, group, owner: "game", ...extra });

export const minecraft: GameDefinition = {
    id: "minecraft",
    name: "Minecraft",
    art: gameArt("minecraft"),
    icon: "grass",
    eula: minecraftEula,
    hostSupport: () => ({ supported: true }),
    softwareLabel: ({ software, version }) => `${SOFTWARE_NAMES[minecraftSoftware(software)]} ${version}`,
    describe({ software: raw, version }: GameOptions) {
        const software = minecraftSoftware(raw);
        const ready = (cap: CapabilityName) => !semver.coerce(version) || versionSupports(version, cap);
        const tabs: GameTab[] = [
            tab("overview", t("games.shared.tabs.overview"), "dashboard", undefined, { variant: "fill", compactVariant: "page" }),
            tab("chat", t("games.shared.tabs.chat"), "chat", t("games.shared.tabGroups.play"), { variant: "fill" }),
            ...(ready("playerStats") ? [tab("players", t("games.shared.tabs.players"), "group", t("games.shared.tabGroups.play"), { variant: "fill", width: "full" })] : []),
            ...(ready("mapRendering") ? [tab("map", t("games.shared.tabs.map"), "map", t("games.shared.tabGroups.play"), { variant: "full" })] : []),
            ...(CROSSPLAY[software] ? [tab("crossplay", t("games.minecraft.tabs.crossplay"), "devices", t("games.shared.tabGroups.play"))] : []),
            ...(ready("worldManager") ? [tab("worlds", t("games.minecraft.tabs.worlds"), "public", t("games.shared.tabGroups.world"))] : []),
            tab("gamerules", t("games.minecraft.tabs.gameRules"), "list_alt_check", t("games.shared.tabGroups.world")),
            ...(ready("datapacks") ? [tab("datapacks", t("games.minecraft.tabs.datapacks"), "dataset", t("games.shared.tabGroups.world"))] : []),
            tab("resourcepack", t("games.minecraft.tabs.resourcePack"), "texture", t("games.shared.tabGroups.world")),
            tab("versions", t("games.shared.tabs.versions"), "deployed_code", t("games.shared.tabGroups.software")),
            ...(software !== "vanilla" ? [tab("loader", t("games.minecraft.tabs.loader"), "settings_applications", t("games.shared.tabGroups.software"))] : []),
            ...(SOFTWARE[software].addons ? [tab("plugins", SOFTWARE[software].addons?.kind === "mod" ? t("games.shared.tabs.mods") : t("games.minecraft.tabs.plugins"), "extension", t("games.shared.tabGroups.software"))] : []),
            ...(MODPACK_LOADER[software] ? [tab("modpacks", t("games.minecraft.tabs.modpacks"), "package_2", t("games.shared.tabGroups.software"))] : []),
            tab("options", t("games.shared.tabs.options"), "tune", t("games.shared.tabGroups.server"), { owner: "shared" }),
            tab("files", t("games.shared.tabs.files"), "folder", t("games.shared.tabGroups.server"), { owner: "shared", variant: "fill" }),
            tab("logs", t("games.shared.tabs.logs"), "description", t("games.shared.tabGroups.server"), { owner: "shared", variant: "fill" }),
            tab("backups", t("games.shared.tabs.backups"), "backup", t("games.shared.tabGroups.server"), { owner: "shared" }),
            AUTOMATION_TAB,
            tab("advanced", t("games.shared.tabs.advanced"), "settings", t("games.shared.tabGroups.server"), { owner: "shared" }),
        ];
        // Roster/moderation remains supported independently of the statistics tab.
        // Call names stay stable; optional game features are checked here
        // as well as in their file/console adapters.
        const unavailable = new Set<CallName>();
        if (!ready("mapRendering")) for (const id of ["listMapRegions", "renderMapTile"] as const) unavailable.add(id);
        if (!ready("datapacks")) for (const id of ["listDatapacks", "listDatapackVersions", "installDatapack", "removeDatapack", "uploadDatapacks"] as const) unavailable.add(id);
        if (!CROSSPLAY[software]) for (const id of ["readCrossplay", "writeCrossplaySetting", "setCrossplay"] as const) unavailable.add(id);
        // Read-only discovery can still report an empty/unsupported view (Versions
        // counts the previous loader's add-ons before a switch). Mutations cannot.
        if (!SOFTWARE[software].addons) for (const id of ["deletePlugin", "uninstallAllPlugins", "uploadPlugins", "locateAddonConfig"] as const) unavailable.add(id);
        if (!MODPACK_LOADER[software]) for (const id of ["listModpackVersions", "installModpack", "removeModpack", "uploadModpack"] as const) unavailable.add(id);
        if (software === "vanilla") for (const id of ["writeLoaderSetting"] as const) unavailable.add(id);
        if (!ready("playerStats")) unavailable.add("listPlayerStats");
        const java = getRequiredJavaVersion(version);
        return {
            options: minecraftOptions(version),
            optionsWhileRunning: "next-start",
            backupWhileRunning: "quiesce",
            control: { kind: "stdin" },
            tabs,
            calls: MINECRAFT_CALLS.filter((id) => !unavailable.has(id)),
            widgets: ["status", "players", "console", "motd"],
            packages: java ? [{ id: java, purpose: t("games.minecraft.javaPurpose") }] : [],
            nameBook: "usercache.json",
        };
    },
};
