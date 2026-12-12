import semver from "semver";
import type { GameOption } from "../types";
import { versionSupports, type CapabilityName } from "../../lib/versionProfile";
import { t } from "../../lang";

/** The Java heap the server is given, stored in the server's settings rather than server.properties. */
export const RAM_OPTION = "ramGB";
export const MIN_RAM_GB = 0.5;
export const MAX_RAM_GB = 16;
export const RAM_STEP_GB = 0.1;

type Field = GameOption & { capability?: CapabilityName };

/**
 * Minecraft's options for one version: server.properties keys (by their own
 * names) and the memory allocation. A key this version doesn't read is left
 * out, not shown with an apology. Difficulty and game mode apply to a
 * running server at once; everything else is read when it starts.
 */
export function minecraftOptions(version: string): GameOption[] {
    // before setup there is no version: every option is offered
    const has = (capability: CapabilityName) => !semver.coerce(version) || versionSupports(version, capability);
    // pre-1.14 server.properties stores 0-3; 1.14+ stores names
    const named = has("namedGameSettings");
    const choices = (names: [string, string][]) => names.map(([value, label], i) => ({ value: named ? value : String(i), label }));
    const advanced = { tab: "advanced" };
    const fields: Field[] = [
        { id: "server-port", label: t("games.shared.options.port"), kind: "number", min: 1, max: 65535, default: 25565, restartRequired: true, joinPort: true },
        { id: "difficulty", label: t("games.minecraft.options.difficulty"), kind: "select", choices: choices([["peaceful", t("games.minecraft.options.difficultyPeaceful")], ["easy", t("games.minecraft.options.difficultyEasy")], ["normal", t("games.minecraft.options.difficultyNormal")], ["hard", t("games.minecraft.options.difficultyHard")]]), default: named ? "easy" : "1", restartRequired: false },
        { id: "gamemode", label: t("games.minecraft.options.gameMode"), kind: "select", choices: choices([["survival", t("games.minecraft.options.modeSurvival")], ["creative", t("games.minecraft.options.modeCreative")], ["adventure", t("games.minecraft.options.modeAdventure")], ["spectator", t("games.minecraft.options.modeSpectator")]]), default: named ? "survival" : "0", restartRequired: false },
        { id: "max-players", label: t("games.minecraft.options.maxPlayers"), kind: "number", min: 1, max: 2147483647, default: 20, restartRequired: true },
        { id: "allow-nether", label: t("games.minecraft.options.allowNether"), kind: "boolean", default: true, restartRequired: true, capability: "propertyAllowNether" },
        { id: "pvp", label: t("games.minecraft.options.pvp"), kind: "boolean", default: true, restartRequired: true, capability: "propertyPvp" },
        { id: "force-gamemode", label: t("games.minecraft.options.forceGameMode"), description: t("games.minecraft.options.forceGameModeDescription"), kind: "boolean", default: false, restartRequired: true },
        // 26.3 turned the whitelist on for new servers
        { id: "white-list", label: t("games.minecraft.options.whitelist"), description: t("games.minecraft.options.whitelistDescription"), kind: "boolean", default: has("whitelistOnByDefault") && Boolean(semver.coerce(version)), restartRequired: true },

        { ...advanced, id: RAM_OPTION, label: t("games.minecraft.options.memory"), description: t("games.minecraft.options.memoryDescription", { min: MIN_RAM_GB, max: MAX_RAM_GB, step: RAM_STEP_GB }), kind: "slider", min: MIN_RAM_GB, max: MAX_RAM_GB, step: RAM_STEP_GB, unit: "GB", marks: ramMarks(), default: 4, restartRequired: true },
        { ...advanced, id: "view-distance", label: t("games.minecraft.options.renderDistance"), description: t("games.minecraft.options.renderDistanceDescription"), kind: "slider", min: 2, max: 32, unit: t("games.minecraft.options.chunks"), default: 10, restartRequired: true },
        { ...advanced, id: "simulation-distance", label: t("games.minecraft.options.simulationDistance"), description: t("games.minecraft.options.simulationDistanceDescription"), kind: "slider", min: 2, max: 32, unit: t("games.minecraft.options.chunks"), default: 10, restartRequired: true, capability: "simulationDistance" },
        { ...advanced, id: "online-mode", label: t("games.minecraft.options.onlineMode"), description: t("games.minecraft.options.onlineModeDescription"), kind: "boolean", default: true, restartRequired: true },
        { ...advanced, id: "enable-command-block", label: t("games.minecraft.options.commandBlocks"), kind: "boolean", default: false, restartRequired: true, capability: "propertyEnableCommandBlock" },
        { ...advanced, id: "function-permission-level", label: t("games.minecraft.options.functionPermission"), description: t("games.minecraft.options.functionPermissionDescription"), kind: "number", min: 1, max: 4, default: 2, restartRequired: true, capability: "functionPermissionLevel" },
        { ...advanced, id: "enforce-secure-profile", label: t("games.minecraft.options.secureProfile"), description: t("games.minecraft.options.secureProfileDescription"), kind: "boolean", default: true, restartRequired: true, capability: "enforceSecureProfile" },
        { ...advanced, id: "allow-flight", label: t("games.minecraft.options.allowFlight"), description: t("games.minecraft.options.allowFlightDescription"), kind: "boolean", default: false, restartRequired: true },
        { ...advanced, id: "op-permission-level", label: t("games.minecraft.options.opPermission"), description: t("games.minecraft.options.opPermissionDescription"), kind: "number", min: 0, max: 4, default: 4, restartRequired: true },
        { ...advanced, id: "sync-chunk-writes", label: t("games.minecraft.options.syncChunkWrites"), description: t("games.minecraft.options.syncChunkWritesDescription"), kind: "boolean", default: true, restartRequired: true, capability: "syncChunkWrites" },
        { ...advanced, id: "entity-broadcast-range-percentage", label: t("games.minecraft.options.entityBroadcast"), description: t("games.minecraft.options.entityBroadcastDescription"), kind: "number", min: 10, max: 500, default: 100, restartRequired: true, capability: "entityBroadcastRange" },
        { ...advanced, id: "network-compression-threshold", label: t("games.minecraft.options.compression"), description: t("games.minecraft.options.compressionDescription"), kind: "number", min: -1, max: 1024, default: 256, restartRequired: true },
        { ...advanced, id: "rate-limit", label: t("games.minecraft.options.rateLimit"), description: t("games.minecraft.options.rateLimitDescription"), kind: "number", min: 0, max: 2147483647, default: 0, restartRequired: true, capability: "rateLimit" },
        { ...advanced, id: "enable-status", label: t("games.minecraft.options.serverListPing"), description: t("games.minecraft.options.serverListPingDescription"), kind: "boolean", default: true, restartRequired: true, capability: "enableStatus" },
        { ...advanced, id: "hide-online-players", label: t("games.minecraft.options.hideOnline"), description: t("games.minecraft.options.hideOnlineDescription"), kind: "boolean", default: false, restartRequired: true, capability: "hideOnlinePlayers" },
        { ...advanced, id: "accepts-transfers", label: t("games.minecraft.options.acceptTransfers"), description: t("games.minecraft.options.acceptTransfersDescription"), kind: "boolean", default: false, restartRequired: true, capability: "acceptsTransfers" },
        { ...advanced, id: "log-ips", label: t("games.minecraft.options.logIps"), description: t("games.minecraft.options.logIpsDescription"), kind: "boolean", default: true, restartRequired: true, capability: "logIps" },
    ];
    return fields.filter((f) => !f.capability || has(f.capability)).map(({ capability: _, ...field }) => field as GameOption);
}

// a tick at the smallest size and at every fourth gigabyte
function ramMarks(): number[] {
    return [MIN_RAM_GB, ...Array.from({ length: Math.floor(MAX_RAM_GB / 4) }, (_, i) => (i + 1) * 4)];
}

/** A server.properties string as the option's value; an unparseable one throws rather than showing a default over it. */
export function fromProperty(field: GameOption, raw: string): unknown {
    switch (field.kind) {
        case "boolean":
            if (raw !== "true" && raw !== "false") throw new Error(t("games.minecraft.options.notBoolean", { key: field.id, value: raw }));
            return raw === "true";
        case "number":
        case "slider": {
            const value = Number(raw);
            if (raw.trim() === "" || !Number.isInteger(value)) throw new Error(t("games.minecraft.options.notWholeNumber", { key: field.id, value: raw }));
            return value;
        }
        default:
            return raw;
    }
}

export const toProperty = (value: unknown): string => String(value);
