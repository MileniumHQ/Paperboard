// Game Server on a stage: its own service, with the servers it would run
// standing in for the games. The servers shots.ts marks running answer what
// each game would (who is on, their health, where they stand) from
// shots/data.ts; the skins Mojang would serve are drawn in shots/pictures.ts.
// Nothing else is replaced: the servers, their files, the console, the map
// and the backups are the real service's.
import * as fs from "node:fs";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { processApi, secretsApi, system, type StreamSubscription } from "@mileniumhq/paperapi";
import { RustRcon } from "../src/games/rust/webrcon";
import { SourceRcon } from "../src/games/source/rcon";
import { TEST_TRUSTED_ORIGINS_ENV } from "@mileniumhq/paperapi/net";
import { LOCAL_IP, MODRINTH_CDN, PLAYERS, RUNNING, SECRETS, STEAM_PLAYERS, type IconName } from "./data";
import { iconPng, skinPng } from "./pictures";

export { default } from "../src/service";

// ─── the games' processes ────────────────────────────────────────────

type Listener<T> = (value: T) => void;
const dataListeners = new Map<string, Set<Listener<string>>>();
const exitListeners = new Map<string, Set<Listener<number | undefined>>>();
const running = new Set(RUNNING);

function subscribe<T>(listeners: Map<string, Set<Listener<T>>>, id: string, callback: Listener<T>): StreamSubscription {
    const set = listeners.get(id) ?? new Set();
    listeners.set(id, set);
    set.add(callback);
    return Object.assign(() => void set.delete(callback), { attached: Promise.resolve(running.has(id)) });
}

/** what the process `id` prints next, a moment later, as a running game would answer */
function print(id: string, lines: string[]) {
    setTimeout(() => {
        for (const listener of dataListeners.get(id) ?? []) listener(lines.map((line) => `${line}\n`).join(""));
    }, 15);
}

const clock = () => new Date().toTimeString().slice(0, 8);
const minecraftLine = (text: string) => `[${clock()} INFO]: ${text}`;
const byName = (name: string) => {
    const player = PLAYERS.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!player) throw new Error(`Game Server's stand-in has no player called ${name}`);
    return player;
};

/** a Minecraft server's answer to one console command */
function minecraftAnswer(command: string): string[] {
    if (command === "list") return [minecraftLine(`There are ${PLAYERS.length} of a max of 20 players online: ${PLAYERS.map((p) => p.name).join(", ")}`)];
    const data = /^data get entity (\S+) (\S+)(?: (\d+))?$/.exec(command);
    if (data) {
        const player = byName(data[1]!);
        const scale = Number(data[3] ?? 1);
        switch (data[2]) {
            case "Pos": return [minecraftLine(`${player.name} has the following entity data: [${player.at.map((n) => `${n + 0.5}d`).join(", ")}]`)];
            case "Dimension": return [minecraftLine(`${player.name} has the following entity data: "minecraft:overworld"`)];
            case "Health": return [minecraftLine(`Health on ${player.name} after scale factor of ${scale} is ${Math.round(player.live.health * scale)}`)];
            case "foodLevel": return [minecraftLine(`foodLevel on ${player.name} after scale factor of ${scale} is ${Math.round(player.live.food * scale)}`)];
            case "XpLevel": return [minecraftLine(`XpLevel on ${player.name} after scale factor of ${scale} is ${Math.round(player.live.level * scale)}`)];
            case "XpP": return [minecraftLine(`XpP on ${player.name} after scale factor of ${scale} is ${Math.round(player.live.progress * scale)}`)];
        }
    }
    throw new Error(`Game Server's stand-in has no Minecraft answer to "${command}"`);
}

const pad = (text: string | number, width: number) => String(text).padStart(width);
const minutes = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;

/** what each running server answers on its console, by the process's id */
const consoles: Record<string, (command: string) => string[]> = {
    "block-builders-mc-server": minecraftAnswer,
    "journeys-end-terraria-server": (command) => {
        if (command !== "playing") throw new Error(`Game Server's stand-in has no Terraria answer to "${command}"`);
        const players = STEAM_PLAYERS["journeys-end"]!;
        return [...players.map((p, i) => `: ${p.name} (192.168.1.${40 + i}:5${2210 + i * 7})`), `${players.length} players connected.`];
    },
    "retake-club-counter-strike-2-server": (command) => {
        if (command !== "status") throw new Error(`Game Server's stand-in has no Counter-Strike 2 answer to "${command}"`);
        const players = STEAM_PLAYERS["retake-club"]!;
        return [
            "----- Status -----",
            "hostname  : Retake Club",
            `players  : ${players.length} humans, 0 bots (12 max)`,
            "---------players--------",
            "  id     time ping loss      state   rate adr name",
            ...players.map((p, i) => `${pad(i + 2, 5)}    ${minutes(p.minutes)} ${pad(p.ping, 4)}    0     active 786432 192.168.1.${60 + i}:27005 '${p.name}'`),
            "#end",
        ];
    },
};

processApi.exists = async (id) => running.has(id);
processApi.attach = async (id) => ({ success: running.has(id) });
processApi.onData = (id, callback) => subscribe(dataListeners, id, callback);
processApi.onStdout = (id, callback) => subscribe(dataListeners, id, callback);
processApi.onStderr = (id) => subscribe(new Map(), id, () => {
    // a stand-in console writes nothing to stderr
});
processApi.onExit = (id, callback) => subscribe(exitListeners, id, callback);
processApi.write = async (id, data) => {
    const answer = consoles[id];
    if (!answer || !running.has(id)) throw new Error(`Game Server's stand-in has no running process ${id} to write to`);
    for (const command of data.split("\n").filter(Boolean)) print(id, answer(command.trim()));
};
const noProcesses = (what: string) => async () => {
    throw new Error(`Game Server's stand-in runs no programs (${what}); a scene that needs one is missing its stand-in`);
};
processApi.start = noProcesses("start");
// the one program the service runs for itself: `ls -1 <folder>` lists a folder, read here as ls would
processApi.run = async (options) => {
    if (options.command !== "ls" || options.args?.[0] !== "-1" || options.args.length !== 2) return noProcesses(`run ${options.command}`)();
    let names: string[];
    try {
        names = fs.readdirSync(options.args[1]!).sort();
    } catch (err) {
        // quiet: ls says why on its error stream and exits 2, which the service reads
        options.onStderr?.(`ls: cannot access '${options.args[1]}': ${(err as Error).message}\n`);
        return { exitCode: 2 };
    }
    options.onStdout?.(names.map((name) => `${name}\n`).join(""));
    return { exitCode: 0 };
};
processApi.exec = noProcesses("exec");
processApi.closeInput = noProcesses("closeInput");
/** a game that's told to stop goes, as its process would */
const exit = async (id: string) => {
    running.delete(id);
    for (const listener of exitListeners.get(id) ?? []) listener(0);
};
processApi.kill = exit;
processApi.stop = exit;

// ─── the remote consoles ─────────────────────────────────────────────

const sourceAnswers: Record<string, (command: string) => string> = {
    Factorio: (command) => {
        const players = STEAM_PLAYERS["gear-works"]!;
        if (command === "/players online") return `Online players (${players.length}):\n${players.map((p) => `  ${p.name} (online)`).join("\n")}\n`;
        if (command === "/version") return "2.1.25";
        throw new Error(`Game Server's stand-in has no Factorio answer to "${command}"`);
    },
    "Team Fortress 2": (command) => sourceStatus(command, "Payload Fridays", "pl_upward", "payload-fridays", 24),
    "Garry's Mod": (command) => sourceStatus(command, "Sandbox Sundays", "gm_construct", "sandbox-sundays", 16),
};

function sourceStatus(command: string, hostname: string, map: string, server: string, max: number): string {
    if (command !== "status") throw new Error(`Game Server's stand-in has no ${hostname} answer to "${command}"`);
    const players = STEAM_PLAYERS[server]!;
    return [
        `hostname: ${hostname}`,
        "version : 10162719/24 10162719 secure",
        `map     : ${map} at: 0 x, 0 y, 0 z`,
        `players : ${players.length} humans, 0 bots (${max} max)`,
        "",
        "# userid name                uniqueid            connected ping loss state  adr",
        ...players.map((p, i) => `#  ${pad(i + 2, 4)} "${p.name}" [U:1:${Number(p.steamId.slice(-9))}] ${minutes(p.minutes)} ${pad(p.ping, 4)}    0 active 192.168.1.${80 + i}:27005`),
    ].join("\n");
}

SourceRcon.prototype.exec = async function (this: SourceRcon, command: string) {
    const label = (this as unknown as { label: string }).label;
    const answer = sourceAnswers[label];
    if (!answer) throw new Error(`Game Server's stand-in has no remote console for ${label}`);
    return answer(command);
};
SourceRcon.prototype.close = () => {
    // no socket was opened
};

RustRcon.prototype.exec = async (command: string) => {
    const players = STEAM_PLAYERS["last-light"]!;
    if (command === "serverinfo") {
        return JSON.stringify({ Hostname: "Last Light | Monthly wipe", MaxPlayers: 50, Players: players.length, Queued: 0, Joining: 0, EntityCount: 182_404, Uptime: 271_380, Map: "Procedural Map", Framerate: 60, Memory: 9412, Protocol: "2617.273.1" });
    }
    if (command === "playerlist") {
        return JSON.stringify(players.map((p) => ({ SteamID: p.steamId, DisplayName: p.name, Ping: p.ping, ConnectedSeconds: p.minutes * 60, Health: 100 })));
    }
    throw new Error(`Game Server's stand-in has no Rust answer to "${command}"`);
};
RustRcon.prototype.close = () => {
    // no socket was opened
};

// ─── this computer ───────────────────────────────────────────────────

system.getLocalIP = async () => LOCAL_IP;

const getSecret = secretsApi.get.bind(secretsApi);
secretsApi.get = async (name, panel) => (Object.hasOwn(SECRETS, name) ? { found: true, value: SECRETS[name]! } : getSecret(name, panel));

// ─── Mojang ──────────────────────────────────────────────────────────

const TEXTURES = "https://textures.minecraft.net/texture/";
globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const profile = /\/session\/minecraft\/profile\/([0-9a-f]{32})$/.exec(url.pathname);
    if (profile) {
        const player = PLAYERS.find((p) => p.uuid.replace(/-/g, "") === profile[1]);
        if (!player) return new Response(null, { status: 204 });
        const textures = { profileId: profile[1], profileName: player.name, textures: { SKIN: { url: `${TEXTURES}${profile[1]}` } } };
        return Response.json({ id: profile[1], name: player.name, properties: [{ name: "textures", value: Buffer.from(JSON.stringify(textures)).toString("base64") }] });
    }
    if (url.href.startsWith(TEXTURES)) {
        const player = PLAYERS.find((p) => p.uuid.replace(/-/g, "") === url.pathname.split("/").pop());
        if (!player) return new Response(null, { status: 404 });
        return new Response(new Uint8Array(skinPng(player)), { headers: { "content-type": "image/png" } });
    }
    throw new Error(`Game Server's stand-in answers nothing at ${url.href}; the stage has no network`);
}, {
    preconnect: () => {
        // there is nothing to connect to
    },
}) as typeof fetch;

// ─── Modrinth's pictures ─────────────────────────────────────────────

// The add-ons' icons. The service fetches one from Modrinth's CDN through its
// own picture call (fetchPublic); here the CDN's name finds this computer, and
// its https request goes to a server of the stand-in's own that draws it.
const icons = http.createServer((req, res) => {
    const icon = /^\/data\/([a-z]+)\/icon\.png$/.exec(req.url ?? "")?.[1] as IconName | undefined;
    if (!icon) {
        res.writeHead(404).end();
        return;
    }
    const png = iconPng(icon);
    res.writeHead(200, { "content-type": "image/png", "content-length": png.length }).end(png);
}).listen(0, "127.0.0.1");
// on this computer, so fetchPublic must be told the CDN may be reached there
process.env[TEST_TRUSTED_ORIGINS_ENV] = `https://${MODRINTH_CDN}`;

// any other name is somewhere on the web, which the stage hasn't got
dns.lookup = (async (host: string) => {
    if (host !== MODRINTH_CDN) throw new Error(`Game Server's stand-in can't reach ${host}; the stage has no network`);
    return [{ address: "127.0.0.1", family: 4 }];
}) as unknown as typeof dns.lookup;

const request = https.request.bind(https);
https.request = ((options: https.RequestOptions, ...rest: never[]) => {
    if (typeof options !== "object" || options instanceof URL || (options.headers as Record<string, string> | undefined)?.host !== MODRINTH_CDN) return request(options, ...rest);
    const at = icons.address();
    if (!at || typeof at === "string") throw new Error("Game Server's stand-in isn't serving Modrinth's icons yet");
    const { servername: _, ...plain } = options;
    return http.request({ ...plain, host: "127.0.0.1", port: at.port }, ...rest);
}) as typeof https.request;
