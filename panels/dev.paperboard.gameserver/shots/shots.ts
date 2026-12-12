// Game Server's screens, on the made-up servers of shots/data.ts. See
// packages/shotkit/README.md.
import * as fs from "node:fs";
import * as path from "node:path";
import { ago, now as stageNow } from "shotkit/clock";
import { defineShots, type Frame, type Scene, type SceneContext } from "shotkit/scenes";
import { STAGE_COMPUTER, stageComputerId, writeConfig, writeHome, writePanelFile } from "shotkit/seed";
import { MINECRAFT_COMMANDS, MINECRAFT_CONSOLE, MODRINTH_HITS, PANEL, PLAYERS, PLUGINS, SERVERS, SERVERS_DIRECTORY, VIKINGS, iconUrl, serverDir } from "./data";
import type { ChatMessage } from "../src/core/state";
import { serverIconPng } from "./pictures";
import { writeWorld } from "./world";

/** the store's panel shots, 1360×1020: the panel laid out at 907×680 */
const STORE = { frame: "panel", size: { width: 907, height: 680 }, scale: 1.5 } as const;

type Page = SceneContext["page"];

/** how far the map is dragged from pxlkt, in CSS pixels: to the middle of the explored world */
const MAP_DRAG = { x: 222, y: 115 };

/** what the stage's page asked of the web, which it may not reach */
const strays: string[] = [];
const offlinePages = new WeakSet<Page>();

/**
 * The stage has no network. The page's search on Modrinth is answered from
 * shots/data.ts, as Modrinth would; anything else it asks of the web fails,
 * and fails the scene.
 */
async function offline(page: Page): Promise<void> {
    if (offlinePages.has(page)) return;
    offlinePages.add(page);
    page.on((event) => {
        if (event.method !== "Fetch.requestPaused") return;
        const { requestId, request } = event.params as { requestId: string; request: { url: string; method: string } };
        const url = new URL(request.url);
        if (url.origin === "https://api.modrinth.com" && url.pathname === "/v2/search") {
            const body = JSON.stringify({ hits: MODRINTH_HITS, offset: 0, limit: MODRINTH_HITS.length, total_hits: MODRINTH_HITS.length });
            void page.send("Fetch.fulfillRequest", {
                requestId,
                responseCode: 200,
                responseHeaders: [{ name: "content-type", value: "application/json" }, { name: "access-control-allow-origin", value: "*" }],
                body: Buffer.from(body).toString("base64"),
            }).catch((err: Error) => strays.push(`${request.url} (couldn't answer: ${err.message})`));
            return;
        }
        strays.push(`${request.method} ${request.url}`);
        void page.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" }).catch((err: Error) => strays.push(`${request.url} (couldn't refuse: ${err.message})`));
    });
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] });
}

const scene = (about: string, go: NonNullable<Scene["go"]>, store?: number): Scene => ({
    about,
    ...(store ? { ...STORE, store } : {}),
    async go(context) {
        await offline(context.page);
        await go(context);
        if (strays.length > 0) throw new Error(`The page reached for the web, which the stage hasn't got: ${strays.splice(0).join(", ")}`);
    },
});

/** opens the server `name` from the list of servers, at the tab `tab` of its menu */
async function openServer(page: Frame, name: string, tab?: string): Promise<void> {
    await page.clickText(name);
    if (tab) await page.click(`[data-value="${tab}"]`);
}

const day = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
/** a time of day on the stage's clock as hh:mm:ss, `back` before now */
const minecraftTime = (line: string) => /^\[(\d{2}:\d{2}:\d{2})/.exec(line)![1]!;

function writeMinecraft(dataDir: string): void {
    const dir = serverDir("block-builders");
    const file = (name: string, content: string | Buffer | object) => {
        const full = path.join(dataDir, "files", PANEL, dir, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, Buffer.isBuffer(content) || typeof content === "string" ? content : JSON.stringify(content, null, 2));
    };
    file("eula.txt", "eula=true\n");
    file("server.properties", [
        "motd=\\u00A7aBlock Builders SMP\\u00A7r\\n\\u00A77Survival, since September",
        "server-port=25565",
        "level-name=world",
        "max-players=20",
        "difficulty=normal",
        "gamemode=survival",
        "white-list=true",
        "enforce-whitelist=true",
        "view-distance=12",
        "",
    ].join("\n"));
    file("server-icon.png", serverIconPng());
    const entry = (p: (typeof PLAYERS)[number]) => ({ uuid: p.uuid, name: p.name });
    file("usercache.json", PLAYERS.map((p) => ({ ...entry(p), expiresOn: "2027-01-10 18:30:00 +0000" })));
    file("whitelist.json", PLAYERS.map(entry));
    file("ops.json", PLAYERS.filter((p) => p.op).map((p) => ({ ...entry(p), level: 4, bypassesPlayerLimit: false })));
    file("banned-players.json", []);
    file("banned-ips.json", []);
    for (const p of PLAYERS) {
        const s = p.stats;
        file(`world/players/stats/${p.uuid}.json`, {
            stats: {
                "minecraft:custom": {
                    "minecraft:deaths": s.deaths,
                    "minecraft:mob_kills": s.mobKills,
                    "minecraft:player_kills": s.playerKills,
                    "minecraft:play_time": Math.round(s.playHours * 72_000),
                    "minecraft:jump": s.jumps,
                    "minecraft:walk_one_cm": Math.round(s.km * 100_000 * 0.7),
                    "minecraft:sprint_one_cm": Math.round(s.km * 100_000 * 0.3),
                },
                "minecraft:mined": { "minecraft:stone": Math.round(s.mined * 0.62), "minecraft:dirt": Math.round(s.mined * 0.23), "minecraft:oak_log": s.mined - Math.round(s.mined * 0.62) - Math.round(s.mined * 0.23) },
            },
            DataVersion: 4671,
        });
    }
    for (const plugin of PLUGINS) file(`plugins/${plugin.file}`, "");
    writeWorld(path.join(dataDir, "files", PANEL, dir, "world"), Math.floor(ago("20m") / 1000));
}

/** the records of the plugins installed from Modrinth, by their jar */
const pluginInstalls = () =>
    Object.fromEntries(PLUGINS.map((p) => [p.file, { projectId: p.projectId, slug: p.slug, version: p.version, title: p.title, iconUrl: iconUrl(p.icon) }]));

/** a running server's kept console: its lines, the commands typed among them, and its chat */
function minecraftHistory(onlineSince: number) {
    const serverEntries = MINECRAFT_CONSOLE.flatMap((line, i) => [
        { type: "output", content: line },
        ...(MINECRAFT_COMMANDS[i] ? [{ type: "command", content: MINECRAFT_COMMANDS[i] }] : []),
    ]);
    const chatMessages = MINECRAFT_CONSOLE.flatMap((line, i): ChatMessage[] => {
        const text = line.replace(/^\[[^\]]*\]: /, "");
        const timestamp = minecraftTime(line);
        const id = `chat-${i}`;
        const said = /^<([^>]+)> (.*)$/.exec(text);
        if (said) return [{ id, text, timestamp, sender: said[1], content: said[2] }];
        const presence = /^(\S+) (joined|left) the game$/.exec(text);
        if (presence) return [{ id, text, timestamp, sender: presence[1], event: presence[2] === "joined" ? "join" : "leave" } as const];
        const server = /^\[Server\] (.*)$/.exec(text);
        if (server) return [{ id, text, timestamp, event: "server", content: server[1] } as const];
        return [];
    });
    return { version: 1, serverEntries, chatMessages, running: true, onlineSince, portMoves: [] };
}

/** what Valheim's console kept of its run: the start, the join code and the vikings coming in */
function valheimHistory(onlineSince: number, launch: string) {
    const stamp = (minutesIn: number) => {
        const d = new Date(onlineSince + minutesIn * 60_000);
        return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${d.toTimeString().slice(0, 8)}: `;
    };
    const lines = [
        "Valheim version: l-0.221.4 (network version 35)",
        "Load world: Northwind (Northwind)",
        "Session \"Northwind\" registered with join code 482913",
        ...VIKINGS.flatMap((v, i) => [
            v.crossplay ? `PlayFab socket with remote ID ${v.crossplay.socket} received local Platform ID ${v.crossplay.platformId}` : `Got connection SteamID ${v.steamId}`,
            `Got character ZDOID from ${v.name} : ${-1_820_341 - i * 7}:${i + 1}`,
        ]),
        "World saved ( 412.338ms )",
    ];
    const serverEntries = [{ type: "info", content: launch }, ...lines.map((line, i) => ({ type: "output", content: `${stamp(2 + i * 9)}${line}` }))];
    return { version: 1, serverEntries, chatMessages: [], running: true, onlineSince, portMoves: [] };
}

/** a Steam game's install folder, as SteamCMD leaves it */
const appManifest = (appId: number, build: string) => `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"buildid"\t\t"${build}"\n}\n`;
const STEAM_INSTALLS: Record<string, [number, string]> = {
    valheim: [896660, "20661287"],
    rust: [258550, "20718430"],
    palworld: [2394010, "20512894"],
    "team-fortress-2": [232250, "20622105"],
    "counter-strike-2": [730, "20742366"],
    "garrys-mod": [4020, "20589017"],
};

/** Block Builders' backups, kept in this computer's own folder: one a person made, the rest routine every six hours */
async function writeBackups(dataDir: string): Promise<void> {
    const computer = { id: await stageComputerId(dataDir), name: STAGE_COMPUTER };
    fs.mkdirSync(path.join(dataDir, "backups"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "backups", "destinations.json"), JSON.stringify({ version: 1, panels: {}, targets: { [PANEL]: { "block-builders": "local" } }, held: {}, destinations: [] }));
    const folder = path.join(dataDir, "backups", "panels", PANEL, "block-builders");
    fs.mkdirSync(folder, { recursive: true });
    const hex = (n: number, length: number) => Array.from({ length }, (_, i) => "0123456789abcdef"[(n * 7 + i * 13 + i * i * 3) % 16]).join("");
    const times = [0, 1, 2, 3, 4, 5].map((i) => ago(`${2 + i * 6}h 30m`));
    const backups = [
        ...times.map((time, i) => ({ time, label: "Routine backup", size: 2_420_000_000 - i * 31_000_000 })),
        { time: ago("3d 5h 12m"), label: "Before the 26.3 update", size: 2_215_000_000 },
    ];
    backups.forEach(({ time, label, size }, i) => {
        const d = new Date(time);
        const two = (n: number) => String(n).padStart(2, "0");
        const id = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}-${hex(i + 1, 6)}`;
        const record = {
            format: 3, id, panelId: PANEL, target: "block-builders", createdAt: at(time), size, sha256: hex(i + 3, 64), panelVersion: "0.5.0", label,
            paths: [serverDir("block-builders")], exclude: [], root: null, added: Math.round(size / 9), needs: [], computer, name: null,
        };
        fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify(record));
        fs.writeFileSync(path.join(folder, `${id}.pblist`), "");
    });
}

/** scrolls the page so the row of its first switch is at the top */
async function scrollToFirstSwitch(page: Frame): Promise<void> {
    await page.until(`doc.querySelector('input[type="checkbox"]')`);
    await page.evaluate(`(() => {
        const toggle = doc.querySelector('input[type="checkbox"]');
        let pane = toggle.parentElement;
        while (pane && pane.scrollHeight <= pane.clientHeight) pane = pane.parentElement;
        if (!pane) throw new Error("the page doesn't scroll");
        pane.scrollTop += toggle.getBoundingClientRect().top - pane.getBoundingClientRect().top - 40;
    })()`);
}

export default defineShots({
    panel: PANEL,
    async prepare({ dataDir }) {
        const now = stageNow();
        const up = (seed: (typeof SERVERS)[number]) => ago(seed.up!);
        writeConfig(dataDir, PANEL, {
            version: 2,
            serversDirectory: SERVERS_DIRECTORY,
            servers: SERVERS.map((s) => ({
                id: s.id, name: s.name, game: s.game, directory: serverDir(s.id), createdAt: now - s.madeDaysAgo * day,
                settings: s.id === "block-builders" ? { ...s.settings, pluginInstalls: pluginInstalls() } : s.settings,
                ...(s.id === "block-builders" ? { backupSchedule: { everyHours: 6, keep: 12, nextRunAt: at(ago("2h 30m") + 6 * 3_600_000), last: { at: at(ago("2h 28m")), ok: true, message: null } } } : {}),
            })),
        });
        writeMinecraft(dataDir);
        for (const s of SERVERS) {
            const install = STEAM_INSTALLS[s.game];
            if (install) writePanelFile(dataDir, PANEL, `${serverDir(s.id)}/install/steamapps/appmanifest_${install[0]}.acf`, appManifest(...install));
            if (!s.up) continue;
            const history = `${SERVERS_DIRECTORY}/history/${s.id}.json`;
            if (s.game === "minecraft") writePanelFile(dataDir, PANEL, history, minecraftHistory(up(s)));
            else if (s.game === "valheim") {
                const launch = "Starting Valheim 0.221.4 with Northwind…";
                writePanelFile(dataDir, PANEL, `${serverDir(s.id)}/.valheim-run.json`, { run: { world: "Northwind", listed: true, crossplay: true }, launch });
                writePanelFile(dataDir, PANEL, history, valheimHistory(up(s), launch));
            } else writePanelFile(dataDir, PANEL, history, { version: 1, serverEntries: [], chatMessages: [], running: true, onlineSince: up(s), portMoves: [] });
        }
        await writeBackups(dataDir);
        writeHome(dataDir, [
            { id: "gs-status", widgetId: "status", panelId: PANEL, size: "2x2", x: 0, y: 0, options: { server: "block-builders" } },
            { id: "gs-players", widgetId: "players", panelId: PANEL, size: "2x2", x: 2, y: 0, options: { server: "block-builders" } },
            { id: "gs-console", widgetId: "console", panelId: PANEL, size: "4x1", x: 0, y: 2, options: { server: "block-builders" } },
            { id: "gs-motd", widgetId: "motd", panelId: PANEL, size: "4x1", x: 0, y: 3, options: { server: "block-builders" } },
        ]);
    },
    scenes: {
        servers: scene("Minecraft, Valheim, Factorio, Rust, Terraria and more, each one running on your own computer", async ({ openPanel }) => {
            const page = await openPanel();
            await page.waitForText("Sandbox Sundays");
            await page.waitForText("Block Builders SMP");
        }, 1),
        overview: scene("A Minecraft server's overview and live console", async ({ openPanel }) => {
            const page = await openPanel();
            await openServer(page, "Block Builders SMP", "overview");
            await page.until(`doc.body.innerText.includes("<AshSmirks> thanks!")`);
        }, 2),
        map: scene("A live map of a Minecraft world", async ({ openPanel, pause, page: cdp }) => {
            const page = await openPanel();
            const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => cdp.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
            // off the map, which the last shot left the pointer over in its corner: the readout
            // says where the mouse is when it's on the map, and where the middle is otherwise
            await mouse("mouseMoved", 0, 0);
            await openServer(page, "Block Builders SMP", "map");
            await page.until(`doc.querySelector('[name="mapPlayer"]') !== null && doc.querySelector('[name="mapDimension"]') !== null`);
            // the map asks where the players are every two seconds, and only then can it go to one
            await pause(2_500);
            await page.click('[name="mapPlayer"] ~ button');
            await page.click('[data-select-value="pxlkt"]');
            // the map's middle is where pxlkt stands, the middle of their block
            const [x, , z] = PLAYERS.find((p) => p.name === "pxlkt")!.at;
            await page.waitForText(`${Math.round(x! + 0.5)}, ${Math.round(z! + 0.5)}`);
            // closer in around pxlkt (the wheel zooms on the pointer), then dragged over to the
            // middle of the world, with the mouse, so the others are in view too
            const canvas = await page.evaluate<{ x: number; y: number }>(`(() => {
                const r = doc.querySelector("canvas").getBoundingClientRect();
                const frame = doc.defaultView.frameElement.getBoundingClientRect();
                return { x: frame.left + r.left + r.width / 2, y: frame.top + r.top + r.height / 2 };
            })()`);
            for (let i = 0; i < 2; i++) await mouse("mouseWheel", canvas.x, canvas.y, { deltaX: 0, deltaY: -100 });
            await mouse("mouseMoved", canvas.x, canvas.y);
            await mouse("mousePressed", canvas.x, canvas.y, { button: "left", buttons: 1, clickCount: 1 });
            for (let step = 1; step <= 10; step++) await mouse("mouseMoved", canvas.x + MAP_DRAG.x * step / 10, canvas.y + MAP_DRAG.y * step / 10, { button: "left", buttons: 1 });
            await mouse("mouseReleased", canvas.x + MAP_DRAG.x, canvas.y + MAP_DRAG.y, { button: "left", buttons: 0, clickCount: 1 });
            await mouse("mouseMoved", 0, 0);
            // every tile drawn: no hourglass of tiles still loading
            await page.until(`!doc.body.innerText.includes("hourglass_top")`);
        }, 3),
        players: scene("Players with their stats, whitelist and operator controls", async ({ openPanel }) => {
            const page = await openPanel();
            await openServer(page, "Block Builders SMP", "players");
            await page.clickText("pxlkt");
        }, 4),
        plugins: scene("Plugins installed from Modrinth", async ({ openPanel }) => {
            const page = await openPanel();
            await openServer(page, "Block Builders SMP", "plugins");
            await page.waitForText("Simple Voice Chat");
        }, 5),
        valheim: scene("Valheim's world modifiers, and crossplay with Xbox and Game Pass players", async ({ openPanel }) => {
            const page = await openPanel();
            await openServer(page, "Northwind", "options");
            // the first switch is Public: Crossplay and the world modifiers follow it
            await scrollToFirstSwitch(page);
        }, 6),
        backups: scene("Backups on a schedule", async ({ openPanel }) => {
            const page = await openPanel();
            await openServer(page, "Block Builders SMP", "backups");
            await page.waitForText("Before the 26.3 update");
            // the first switch is Routine Backups: the schedule and the saved backups follow it
            await scrollToFirstSwitch(page);
        }, 7),
        home: { ...scene("The server's status, players, console and message on Home", async ({ openHome }) => {
            await openHome();
        }), frame: "app" },
    },
});
