// The made-up servers, players and consoles Game Server's scenes show. Every
// name here is made up for these screenshots; none is a real person's.

export const PANEL = "dev.paperboard.gameserver";
export const SERVERS_DIRECTORY = "servers-5b10c4d2e8f3";
export const LOCAL_IP = "192.168.1.20";

/** a stored server's folder, under the panel's own */
export const serverDir = (id: string) => `${SERVERS_DIRECTORY}/${id}`;

export interface Player {
    name: string;
    uuid: string;
    /** an operator */
    op: boolean;
    /** where they stand on the map: x, y, z */
    at: [number, number, number];
    /** health 0–20, food 0–20, level, progress through it 0–1 */
    live: { health: number; food: number; level: number; progress: number };
    /** what their stats file says */
    stats: { deaths: number; mobKills: number; playerKills: number; playHours: number; jumps: number; km: number; mined: number };
    /** their skin: hair, skin, shirt, trousers, eyes */
    look: { hair: string; skin: string; shirt: string; legs: string; eyes: string; hat?: string };
}

export const PLAYERS: Player[] = [
    {
        name: "pxlkt", uuid: "3f6b2a1c-8d4e-4b7a-9c21-5e0f7a9d3b64", op: true, at: [412, 71, 236],
        live: { health: 20, food: 18, level: 31, progress: 0.42 },
        stats: { deaths: 3, mobKills: 412, playerKills: 7, playHours: 86.4, jumps: 18_204, km: 912.6, mined: 23_118 },
        look: { hair: "#e86aa8", skin: "#f3c9a6", shirt: "#3f7fd8", legs: "#2c3550", eyes: "#2b2140", hat: "#f48ec0" },
    },
    {
        name: "KatPilot", uuid: "a81d47e2-3c95-4f1b-8e66-2d7b90c4f518", op: true, at: [-77, 88, -202],
        live: { health: 17, food: 20, level: 24, progress: 0.18 },
        stats: { deaths: 9, mobKills: 288, playerKills: 2, playHours: 64.1, jumps: 12_930, km: 640.2, mined: 15_472 },
        look: { hair: "#3a2a20", skin: "#d9a27c", shirt: "#e0a83a", legs: "#4a3d2c", eyes: "#3b6e3a" },
    },
    {
        name: "CamMatcha", uuid: "5c0e93b7-71a4-4d2f-b5e8-94a1c63f0d27", op: false, at: [110, 66, 110],
        live: { health: 20, food: 14, level: 12, progress: 0.66 },
        stats: { deaths: 14, mobKills: 96, playerKills: 0, playHours: 31.7, jumps: 6_481, km: 288.4, mined: 9_310 },
        look: { hair: "#9cc56b", skin: "#f1d2b6", shirt: "#e9f2dd", legs: "#5e7a3c", eyes: "#3a4a28" },
    },
    {
        name: "_aze0", uuid: "e4b2c617-0f3d-4a9e-8b71-c25d9a3e6f80", op: false, at: [-365, 74, 10],
        live: { health: 13, food: 9, level: 19, progress: 0.31 },
        stats: { deaths: 21, mobKills: 503, playerKills: 11, playHours: 52.9, jumps: 15_026, km: 744.9, mined: 6_088 },
        look: { hair: "#22305c", skin: "#c58c62", shirt: "#4a5cc0", legs: "#1f2440", eyes: "#7fd3ff" },
    },
    {
        name: "AshSmirks", uuid: "1d7f5a38-b2c6-4e04-9f13-7a86e2b0c94d", op: false, at: [335, 92, 172],
        live: { health: 20, food: 20, level: 8, progress: 0.9 },
        stats: { deaths: 5, mobKills: 61, playerKills: 1, playHours: 18.2, jumps: 4_377, km: 151.3, mined: 4_902 },
        look: { hair: "#c9c2bb", skin: "#f5d0c0", shirt: "#e25b5b", legs: "#3b2f35", eyes: "#4a3030" },
    },
    {
        name: "NineToFiver", uuid: "b93a06d1-5e28-4c7f-a4d0-18f6b27e93c5", op: false, at: [-327, 69, 385],
        live: { health: 18, food: 16, level: 15, progress: 0.05 },
        stats: { deaths: 7, mobKills: 174, playerKills: 0, playHours: 27.5, jumps: 7_812, km: 362.7, mined: 12_640 },
        look: { hair: "#f0c050", skin: "#e7b892", shirt: "#f7e9c8", legs: "#3a5a8c", eyes: "#3a2a14" },
    },
    {
        name: "Shade7Sides", uuid: "72e8c4a9-d013-4b6e-85f2-3c9b04a7d1e6", op: false, at: [460, 63, -77],
        live: { health: 20, food: 19, level: 27, progress: 0.57 },
        stats: { deaths: 2, mobKills: 337, playerKills: 4, playHours: 47.3, jumps: 10_118, km: 558.1, mined: 19_255 },
        look: { hair: "#15151c", skin: "#8d5a3b", shirt: "#26262e", legs: "#15151c", eyes: "#e0e0ff" },
    },
];

/** the Minecraft server's console, as its history keeps it: times are hh:mm:ss on the stage's clock (10:30) */
export const MINECRAFT_CONSOLE: string[] = [
    "[09:58:12 INFO]: Starting minecraft server version 26.3",
    "[09:58:12 INFO]: Loading properties",
    "[09:58:13 INFO]: This server is running Paper version 26.3-118 (MC: 26.3)",
    "[09:58:15 INFO]: Server Ping Player Sample Count: 12",
    "[09:58:15 INFO]: Using 4 threads for Netty based IO",
    "[09:58:17 INFO]: Default game type: SURVIVAL",
    "[09:58:17 INFO]: Starting Minecraft server on *:25565",
    "[09:58:18 INFO]: [LuckPerms] Loading server plugin LuckPerms v5.5.17",
    "[09:58:18 INFO]: [WorldEdit] Loading server plugin WorldEdit v7.3.15",
    "[09:58:18 INFO]: [Chunky] Loading server plugin Chunky v1.4.40",
    "[09:58:18 INFO]: [voicechat] Loading server plugin voicechat v2.6.6",
    "[09:58:21 INFO]: Preparing level \"world\"",
    "[09:58:24 INFO]: Preparing spawn area: 100%",
    "[09:58:24 INFO]: Done (11.482s)! For help, type \"help\"",
    "[10:02:41 INFO]: pxlkt joined the game",
    "[10:03:05 INFO]: KatPilot joined the game",
    "[10:03:19 INFO]: <KatPilot> morning! anyone seen my elytra?",
    "[10:03:32 INFO]: <pxlkt> check the end city chest by spawn",
    "[10:06:48 INFO]: CamMatcha joined the game",
    "[10:09:10 INFO]: _aze0 joined the game",
    "[10:09:27 INFO]: <_aze0> heading to the ocean monument, who's in",
    "[10:11:02 INFO]: AshSmirks joined the game",
    "[10:11:40 INFO]: <CamMatcha> me! bringing doors",
    "[10:14:16 INFO]: [Server] Welcome to Block Builders! Spawn shops are open.",
    "[10:17:53 INFO]: NineToFiver joined the game",
    "[10:18:30 INFO]: <NineToFiver> the cherry grove build is done, come see",
    "[10:21:09 INFO]: Set the time to 1000",
    "[10:24:45 INFO]: Shade7Sides joined the game",
    "[10:25:12 INFO]: <Shade7Sides> hi all",
    "[10:26:58 INFO]: <AshSmirks> pxlkt can you tp me to the farm?",
    "[10:27:20 INFO]: Teleported AshSmirks to pxlkt",
    "[10:28:44 INFO]: <AshSmirks> thanks!",
];

/** the commands typed into that console, after the line each followed */
export const MINECRAFT_COMMANDS: Record<number, string> = {
    13: "say Welcome to Block Builders! Spawn shops are open.",
    25: "time set day",
    29: "tp AshSmirks pxlkt",
};

/** where Modrinth keeps add-ons' icons; on the stage the stand-in answers there with shots/pictures.ts' drawings */
export const MODRINTH_CDN = "cdn.modrinth.com";
export type IconName = "cube" | "key" | "mic" | "wand" | "pickaxe" | "shield" | "arrows" | "tree";
export const iconUrl = (icon: IconName) => `https://${MODRINTH_CDN}/data/${icon}/icon.png`;

/** Plugins installed from Modrinth: the jar, the project and version it came from */
export const PLUGINS: { file: string; projectId: string; slug: string; version: string; title: string; icon: IconName }[] = [
    { file: "Chunky-Bukkit-1.4.40.jar", projectId: "fALzjamp", slug: "chunky", version: "1.4.40", title: "Chunky", icon: "cube" },
    { file: "LuckPerms-Bukkit-5.5.17.jar", projectId: "Vebnzrzj", slug: "luckperms", version: "5.5.17", title: "LuckPerms", icon: "key" },
    { file: "voicechat-bukkit-2.6.6.jar", projectId: "9eGKb6K1", slug: "simple-voice-chat", version: "bukkit-2.6.6", title: "Simple Voice Chat", icon: "mic" },
    { file: "worldedit-bukkit-7.3.15.jar", projectId: "1u6JkXh5", slug: "worldedit", version: "7.3.15", title: "WorldEdit", icon: "wand" },
];

/** what Modrinth's plugin search finds, most downloaded first, as its search answers */
export const MODRINTH_HITS = [
    { project_id: "OhduvhIc", slug: "veinminer", title: "VeinMiner", description: "Mine a whole vein of ore by breaking one block.", downloads: 1_284_000, follows: 2_110, icon: "pickaxe" },
    { project_id: "9eGKb6K1", slug: "simple-voice-chat", title: "Simple Voice Chat", description: "Proximity voice chat: hear the players near you.", downloads: 9_870_000, follows: 9_420, icon: "mic" },
    { project_id: "Lu3KuzdV", slug: "coreprotect", title: "CoreProtect", description: "Log who placed and broke each block, and roll griefing back.", downloads: 3_560_000, follows: 4_870, icon: "shield" },
    { project_id: "P1OZGk5p", slug: "viaversion", title: "ViaVersion", description: "Let players on newer game versions join an older server.", downloads: 7_410_000, follows: 5_230, icon: "arrows" },
    { project_id: "fALzjamp", slug: "chunky", title: "Chunky", description: "Generate the world ahead of time, so exploring stays smooth.", downloads: 6_020_000, follows: 6_740, icon: "cube" },
    { project_id: "MubyTbnA", slug: "timber", title: "Timber", description: "Fell a whole tree by chopping its trunk.", downloads: 842_000, follows: 1_380, icon: "tree" },
].map(({ icon, ...hit }) => ({ ...hit, icon_url: iconUrl(icon as IconName) }));

/** Valheim's join password, from the vault */
export const VALHEIM_PASSWORD = "longships";

/** the vikings on Northwind: their character and the account they came with, Steam or (crossplay) a PlayFab socket and platform id */
export const VIKINGS: { name: string; steamId?: string; crossplay?: { socket: string; platformId: string } }[] = [
    { name: "KatPilot", steamId: "76561198041736205" },
    { name: "pxlkt", steamId: "76561198112093847" },
    { name: "Shade7Sides", crossplay: { socket: "6F3A91C2D04B7E58", platformId: "Xbox_2535417302155864" } },
    { name: "CamMatcha", steamId: "76561198203648115" },
];

export interface SteamPlayer { name: string; steamId: string; minutes: number; ping: number }
const steam = (name: string, n: number, minutes: number, ping: number): SteamPlayer => ({ name, steamId: `765611980${String(41_736_205 + n * 7_919_311).padStart(8, "0")}`, minutes, ping });

/** who is on each running Steam game, by server id */
export const STEAM_PLAYERS: Record<string, SteamPlayer[]> = {
    "gear-works": [steam("CamMatcha", 1, 142, 0), steam("NineToFiver", 2, 96, 0), steam("pxlkt", 3, 38, 0)],
    "last-light": [steam("_aze0", 4, 212, 38), steam("Shade7Sides", 5, 187, 44), steam("AshSmirks", 6, 75, 61), steam("KatPilot", 7, 51, 29), steam("NineToFiver", 2, 12, 52)],
    "journeys-end": [steam("AshSmirks", 6, 64, 0), steam("CamMatcha", 1, 64, 0)],
    "retake-club": [steam("_aze0", 4, 41, 23), steam("KatPilot", 7, 41, 31), steam("Shade7Sides", 5, 38, 27), steam("pxlkt", 3, 22, 19), steam("NineToFiver", 2, 9, 35), steam("AshSmirks", 6, 9, 42)],
    "payload-fridays": [steam("Shade7Sides", 5, 58, 33), steam("CamMatcha", 1, 44, 41), steam("KatPilot", 7, 30, 28), steam("_aze0", 4, 17, 25)],
    "sandbox-sundays": [steam("NineToFiver", 2, 26, 47), steam("pxlkt", 3, 26, 21)],
};

export interface ServerSeed {
    id: string;
    name: string;
    game: string;
    /** when it was made, days before the stage's now */
    madeDaysAgo: number;
    settings: Record<string, unknown>;
    /** its game's process, running since this long ago ("3h 12m"); left out for a server that's off */
    up?: string;
}

/** Game Server's servers, in the order they were made */
export const SERVERS: ServerSeed[] = [
    { id: "block-builders", name: "Block Builders SMP", game: "minecraft", madeDaysAgo: 92, up: "32m", settings: { configured: true, software: "paper", version: "26.3", ramGB: 6 } },
    { id: "northwind", name: "Northwind", game: "valheim", madeDaysAgo: 61, up: "1d 4h 18m", settings: { configured: true, name: "Northwind", world: "Northwind", public: true, crossplay: true, preset: "hard", combat: "default", deathpenalty: "casual", resources: "more", raids: "less", version: "0.221.4" } },
    { id: "gear-works", name: "Gear Works", game: "factorio", madeDaysAgo: 48, up: "2h 41m", settings: { configured: true, version: "2.1.25", name: "Gear Works", maxPlayers: 8 } },
    { id: "last-light", name: "Last Light", game: "rust", madeDaysAgo: 37, up: "3d 3h 23m", settings: { configured: true, version: "Build 20718430" } },
    { id: "journeys-end", name: "Journey's End", game: "terraria", madeDaysAgo: 30, up: "1h 9m", settings: { configured: true, version: "1.4.5.3", maxplayers: 8 } },
    { id: "pal-island", name: "Pal Island", game: "palworld", madeDaysAgo: 22, settings: { configured: true, version: "Build 20512894" } },
    { id: "payload-fridays", name: "Payload Fridays", game: "team-fortress-2", madeDaysAgo: 15, up: "4h 2m", settings: { configured: true, hostname: "Payload Fridays", maxplayers: 24, map: "pl_upward", version: "Build 20622105" } },
    { id: "retake-club", name: "Retake Club", game: "counter-strike-2", madeDaysAgo: 9, up: "47m", settings: { configured: true, hostname: "Retake Club", maxplayers: 12, version: "Build 20742366" } },
    { id: "sandbox-sundays", name: "Sandbox Sundays", game: "garrys-mod", madeDaysAgo: 4, up: "6h 30m", settings: { configured: true, hostname: "Sandbox Sundays", maxplayers: 16, version: "Build 20589017" } },
];

const PROCESSES: Record<string, string> = {
    minecraft: "mc-server",
    valheim: "valheim-server",
    factorio: "factorio-server",
    rust: "rust-server",
    terraria: "terraria-server",
    palworld: "palworld-server",
    "team-fortress-2": "team-fortress-2-server",
    "counter-strike-2": "counter-strike-2-server",
    "garrys-mod": "garrys-mod-server",
};

/** the processes of the servers that are on, as the daemon names them */
export const RUNNING = SERVERS.filter((s) => s.up).map((s) => `${s.id}-${PROCESSES[s.game]}`);

/** what the vault holds for the servers: the passwords they started with */
export const SECRETS: Record<string, string> = {
    "northwind-valheim-join-password": VALHEIM_PASSWORD,
    "gear-works-factorio-rcon-password": "a8f2c71e40d9",
    "last-light-rust-rcon-password": "5be09d3a71c4",
    "payload-fridays-team-fortress-2-rcon-password": "c3d9e1077fa2",
    "sandbox-sundays-garrys-mod-rcon-password": "91e4b6a0d8c3",
};
