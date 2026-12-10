import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { blockFileBytes, secretsApi, type BackupRecord, type BlockFile } from "@mileniumhq/paperapi";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { pickCall } from "./helpers/serverCall";
import { gameBlocks } from "./helpers/blocks";
import { gameServer, type GameServer } from "./helpers/game";
import { freePort } from "./helpers/palworld";
import { allowLoopbackSocket, installRust } from "./helpers/rust";
import { PANEL_ID } from "../src/servers";
import { TRIGGER_IDS } from "../src/service/contract";
import { playerPoller } from "../src/games/serviceKit";
import { sendServerCommand, startServerInstance, stopServerInstance } from "../src/service/lifecycle";
import { backupHooks } from "../src/service/backups";
import { argValue, rconPasswordRule } from "../src/games/rust/service";
import { parseBanList, parseBansCfg, steamId } from "../src/games/rust/roster";
import { parseInfo, parsePlayers, RustRcon, RustRconSilent, RustRconUnreachable } from "../src/games/rust/webrcon";
import { PNG } from "pngjs";

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});

async function rustServer(plan?: Record<string, unknown>): Promise<GameServer & { readonly rconPort: number }> {
    const server = gameServer("rust", {
        settings: { port: await freePort(), queryPort: await freePort(), rconPort: await freePort(), appPort: await freePort(), worldsize: 1000, seed: 12345 },
    });
    // the port this run of the server uses: a start moves the saved one when another program took it meanwhile
    const rconPort = () => server.server.runPort("rust-rcon", Number(server.server.settings.rconPort));
    allowLoopbackSocket(rconPort);
    installRust(server.dir, plan);
    await server.server.game.initialize(false);
    return Object.defineProperty(server as GameServer & { readonly rconPort: number }, "rconPort", { get: rconPort });
}
const call = async (server: GameServer, id: string, input: unknown = {}) => pickCall(await server.server.game.calls(), id)(server.server, input);
const vault = async (server: GameServer) => (await secretsApi.get(`${server.server.id}-rust-rcon-password`, PANEL_ID)).value ?? "";
const consoleOf = (server: GameServer) => server.server.state.serverEntries.map((e) => String(e.content)).join("\n");
const online = async (server: GameServer) => {
    await startServerInstance(server.server);
    await server.server.waitFor((s) => s.serverStatus === "online", "Rust to finish starting");
};
const stop = async (server: GameServer) => {
    const exit = server.nextExit();
    await stopServerInstance(server.server);
    expect(await exit).toBe(0);
};
const BANNED = "76561198000000001";

// Rust, against a stand-in that answers as the real server was measured to (build 26498655).
describe("Rust", () => {
    test("the RCON password lives in the vault, reaches the server only on its command line, and is hidden where the server prints that; save, bans and live options go over the remote console", async () => {
        const server = await rustServer();
        await call(server, "writeGameOptions", { patch: { hostname: "My Rust", maxplayers: 20 } });
        await online(server);
        const password = await vault(server);
        expect(password.length).toBeGreaterThanOrEqual(20);
        const started = JSON.parse(fs.readFileSync(path.join(server.dir, "install", "started-with.json"), "utf8")).args as string[];
        const given = (name: string) => started[started.indexOf(`+${name}`) + 1];
        expect([given("rcon.password"), given("rcon.ip"), given("rcon.web"), given("server.hostname"), given("server.maxplayers"), given("server.worldsize"), given("server.seed"), given("server.gamemode"), given("server.pve")])
            .toEqual([password, "127.0.0.1", "1", "My Rust", "20", "1000", "12345", "vanilla", "false"]);
        // an empty description has no argument to be
        expect(started).not.toContain("+server.description");
        // the server prints its command line; the console shows it without the password
        await server.server.waitFor((s) => s.serverEntries.some((e) => String(e.content).startsWith("Command Line:")), "Rust's command line in the console");
        expect(consoleOf(server)).toContain('"+rcon.password" "[redacted]"');
        expect(consoleOf(server)).not.toContain(password);
        expect(JSON.stringify(server.server.settings)).not.toContain(password);
        expect(server.server.state.maxPlayers).toBe(20);
        expect(server.server.state.serverVersion).toBe("2636.290.1");
        // the map and saves are the server folder's, linked into the install
        expect(fs.lstatSync(path.join(server.dir, "install", "server")).isSymbolicLink()).toBe(true);

        const save = path.join(server.dir, "server", "paperboard", "proceduralmap.1000.12345.290.sav");
        expect(fs.existsSync(save)).toBe(false);
        await call(server, "saveWorld");
        expect(fs.readFileSync(save, "utf8")).toStartWith("save 1 ");

        await call(server, "rustBan", { steamId: BANNED });
        expect((await call(server, "rustPlayers") as { bans: unknown[] }).bans).toEqual([{ steamId: BANNED, name: BANNED, reason: "Banned by the server admin" }]);
        expect(fs.readFileSync(path.join(server.dir, "server", "paperboard", "cfg", "bans.cfg"), "utf8")).toBe(`banid ${BANNED} "${BANNED}" "Banned by the server admin" -1\n`);
        await expect(call(server, "rustKick", { steamId: BANNED })).rejects.toThrow("That player is not online");
        for (const bad of ["STEAM_0:1:1", "[U:1:1]", `${BANNED}" "x`, "765611980000000019", ""]) await expect(call(server, "rustBan", { steamId: bad })).rejects.toThrow("Steam id");

        await call(server, "writeGameOptions", { patch: { maxplayers: 12 } });
        expect((await call(server, "rustMetrics") as { MaxPlayers: number }).MaxPlayers).toBe(12);

        // the console: an answer is shown, a command Rust doesn't know fails out loud, and Stop's own commands are refused
        await sendServerCommand(server.server, "status");
        await server.server.waitFor((s) => s.serverEntries.some((e) => String(e.content) === "hostname: My Rust"), "the status answer in the console");
        await expect(sendServerCommand(server.server, "quit")).rejects.toThrow("use Options, Stop and Restart");
        await expect(sendServerCommand(server.server, "rcon.password stolen")).rejects.toThrow("Paperboard manages the RCON password");
        await expect(sendServerCommand(server.server, "status\nquit")).rejects.toThrow();
        await expect(server.server.game.assertFileAccess!("server/paperboard/cfg/users.cfg", true)).rejects.toThrow("Stop Rust before editing its files");
        await expect(server.server.game.assertFileAccess!("install/RustDedicated", true)).rejects.toThrow("Installed Rust files are managed by Updates");

        await stop(server);
        // stopped: the ban list is read from the file the server keeps, and changing it waits for the server
        expect((await call(server, "rustPlayers") as { bans: { steamId: string }[] }).bans.map((b) => b.steamId)).toEqual([BANNED]);
        await expect(call(server, "rustUnban", { steamId: BANNED })).rejects.toThrow("Start the server to ban or unban players");
    });

    test("the running server draws its map once, the world alone is kept beside the map's files, and a wipe takes it too", async () => {
        const server = await rustServer();
        expect(await call(server, "rustMapPicture")).toBeNull();
        await expect(call(server, "rustMapDraw")).rejects.toThrow("Start Rust to draw its map");
        await online(server);
        const drawn = await call(server, "rustMapDraw") as string;
        expect(drawn.startsWith("data:image/png;base64,")).toBe(true);
        // the ocean border is cut off: the picture starts at the world's corner, and is the world's width at the picture's scale
        const png = PNG.sync.read(Buffer.from(drawn.slice("data:image/png;base64,".length), "base64"));
        expect([png.width, png.height]).toEqual([1024, 1024]);
        const pixel = (x: number, y: number) => [...png.data.subarray((y * 1024 + x) * 4, (y * 1024 + x) * 4 + 3)];
        expect([pixel(0, 0), pixel(1, 0), pixel(1023, 1023)]).toEqual([[255, 0, 0], [60, 140, 60], [60, 140, 60]]);
        // the render itself doesn't stay in the game's folder
        expect(fs.readdirSync(path.join(server.dir, "install")).filter((name) => name.startsWith("map_"))).toEqual([]);
        const identity = path.join(server.dir, "server", "paperboard");
        expect(fs.existsSync(path.join(identity, "proceduralmap.1000.12345.png"))).toBe(true);
        expect(await call(server, "rustMapPicture")).toBe(drawn);

        // Blocks read the map, the picture and the Overview's figures, and draw it as the Map tab does
        const blocks = await gameBlocks(server.server);
        expect([await blocks.read("map-size"), await blocks.read("map-seed")]).toEqual([1000, 12345]);
        const picture = await blocks.read<BlockFile>("map-picture");
        expect(picture).toMatchObject({ name: "map.png", type: "image/png" });
        const base64 = async (file: BlockFile) => `data:image/png;base64,${Buffer.from(await blockFileBytes(file, file.size)).toString("base64")}`;
        expect(await base64(picture)).toBe(drawn);
        expect(await base64(await blocks.run<BlockFile>("draw-map"))).toBe(drawn);
        expect([await blocks.read("server-fps"), await blocks.read("entities")]).toEqual([256, 1849]);
        await stop(server);
        await expect(blocks.run("draw-map")).rejects.toThrow("Start Rust to draw its map");
        await expect(blocks.read("server-fps")).rejects.toThrow("Rust is not online, so it has no figures to read");

        // the picture alone is a map to trash, and the wipe says it moved one
        expect(await call(server, "rustWipe", { blueprints: false })).toMatchObject({ trashed: true });
        expect(await call(server, "rustMapPicture")).toBeNull();
        expect(await blocks.read("map-picture")).toBeNull();
        const trash = fs.readdirSync(server.dir).filter((name) => name.startsWith(".trash-"));
        expect(fs.readdirSync(path.join(server.dir, trash[0]!, "server", "paperboard"))).toContain("proceduralmap.1000.12345.png");
    });

    test("a wipe moves the map and what was on it to the trash, keeps blueprints unless asked, gives a new seed, and never runs on a running server", async () => {
        const server = await rustServer();
        await online(server);
        await call(server, "saveWorld");
        await expect(call(server, "rustWipe", { blueprints: false })).rejects.toThrow("Stop Rust");
        await stop(server);
        const identity = path.join(server.dir, "server", "paperboard");
        for (const name of ["proceduralmap.1000.12345.290.map", "player.states.290.db", "player.states.290.db-wal", "player.deaths.19.db", "sv.files.290.db", "player.blueprints.19.db", "player.blueprints.19.db-wal", "player.identities.19.db", "player.tokens.db"]) fs.writeFileSync(path.join(identity, name), name);
        expect(await call(server, "rustMap")).toEqual({ size: 1000, seed: 12345, made: true, blueprints: true });
        await expect(call(server, "rustWipe", {})).rejects.toThrow("Choose whether blueprints are wiped too");

        const wiped = await call(server, "rustWipe", { blueprints: false }) as { seed: number; made: boolean; blueprints: boolean; trashed: boolean };
        expect(wiped).toMatchObject({ size: 1000, made: false, blueprints: true, trashed: true });
        expect(wiped.seed).not.toBe(12345);
        expect(server.server.settings.seed).toBe(wiped.seed);
        const left = () => fs.readdirSync(identity).filter((name) => name !== "cfg").sort();
        // who the players are, their blueprints and the ban list stay
        expect(left()).toEqual(["player.blueprints.19.db", "player.blueprints.19.db-wal", "player.identities.19.db", "player.tokens.db"]);
        expect(fs.existsSync(path.join(identity, "cfg", "bans.cfg"))).toBe(true);
        const trash = fs.readdirSync(server.dir).filter((name) => name.startsWith(".trash-"));
        expect(trash.length).toBe(1);
        expect(fs.readdirSync(path.join(server.dir, trash[0]!, "server", "paperboard")).sort()).toEqual(["player.deaths.19.db", "player.states.290.db", "player.states.290.db-wal", "proceduralmap.1000.12345.290.map", "proceduralmap.1000.12345.290.sav", "sv.files.290.db"]);
        // nothing was deleted: the old map is whole in the trash
        expect(fs.readFileSync(path.join(server.dir, trash[0]!, "server", "paperboard", "proceduralmap.1000.12345.290.map"), "utf8")).toBe("proceduralmap.1000.12345.290.map");

        // a map never made on the new seed is nothing to trash, though the blueprints move
        expect(await call(server, "rustWipe", { blueprints: true })).toMatchObject({ made: false, blueprints: false, trashed: false });
        expect(left()).toEqual(["player.identities.19.db", "player.tokens.db"]);
        // a map the settings no longer name (the size changed since it was made) is still a map moved to the trash; Blocks wipe as Wipe does
        fs.writeFileSync(path.join(identity, "proceduralmap.3000.999.290.map"), "an older size");
        const seed = server.server.settings.seed;
        const wipeBlock = (await server.server.game.blocks!()).commands!.find((c) => c.id === "wipe-map")!;
        await wipeBlock.run({ blueprints: false } as never, undefined as never);
        expect(left()).toEqual(["player.identities.19.db", "player.tokens.db"]);
        expect(server.server.settings.seed).not.toBe(seed);
        // the next start is on the new seed
        await online(server);
        const started = JSON.parse(fs.readFileSync(path.join(server.dir, "install", "started-with.json"), "utf8")).args as string[];
        expect(started[started.indexOf("+server.seed") + 1]).toBe(String(server.server.settings.seed));
        await stop(server);
    });

    test("a save Rust answers without writing its file is refused", async () => {
        const server = await rustServer({ noSave: true });
        await online(server);
        const original = Date.now;
        try {
            // the wait for the file is a minute; every reading of the clock is two
            // minutes past the last, so the first look that finds no new file is past it
            let skew = 0;
            Date.now = () => original() + (skew += 120_000);
            await expect(call(server, "saveWorld")).rejects.toThrow("Timed out waiting for Rust to write its save");
        } finally { Date.now = original; }
        await stop(server);
    });

    test("a remote-console port another program took is moved for the run, and the panel's console talks to Rust on the moved one", async () => {
        const server = await rustServer();
        const saved = server.rconPort;
        const holder = net.createServer();
        await new Promise<void>((resolve, reject) => {
            holder.once("error", reject);
            holder.listen(saved, "127.0.0.1", resolve);
        });
        try {
            await online(server);
            // its move, among any: another test's server can take one of this server's other free ports meanwhile, and that one moves too
            expect(server.server.state.portMoves).toContainEqual({ label: "Rust remote console", from: saved, to: server.rconPort, primary: false });
            expect(server.rconPort).not.toBe(saved);
            await call(server, "saveWorld");
            await stop(server);
        } finally {
            await new Promise<void>((resolve, reject) => holder.close((err) => (err ? reject(err) : resolve())));
        }
    });

    test("a backup that stopped Rust for its copy starts Rust again afterwards and drops its resume marker", async () => {
        const server = await rustServer();
        await online(server);
        const marker = path.join(process.env.PAPERBOARD_DIR!, "files", PANEL_ID, ".rust-resume", server.server.id);
        const exit = server.nextExit();
        await server.server.game.backup.before();
        expect(await exit).toBe(0);
        expect(server.server.state.serverStatus).toBe("offline");
        expect(fs.existsSync(marker)).toBe(true);
        // the copy is done (or the backup refused): Rust carries on as it was
        await server.server.game.backup.after();
        await server.server.waitFor((s) => s.serverStatus === "online", "Rust to start again");
        expect(fs.existsSync(marker)).toBe(false);
        await stop(server);
    });

    test("a backup or restore holds the server from its stop to its end: nothing starts in between, and it starts again at the end", async () => {
        const server = await rustServer();
        // from before v0.5: it hands over the settings alone
        const record: BackupRecord = { format: 2, id: "b", panelId: PANEL_ID, target: server.server.id, createdAt: new Date().toISOString(), size: 0, sha256: "", panelVersion: null, label: null, root: null, paths: [], exclude: [], added: 0, needs: [], computer: null, name: null };
        const hooks = backupHooks({
            server: () => server.server,
            servers: () => [server.server],
            panelFolders: () => [],
            saveSchedule: () => Promise.reject(new Error("no schedules here")),
            replaceSettings: async (s, settings) => void (await s.updateSettings(() => settings)),
            reload: (s) => s.game.initialize(false),
            newServerFolder: () => "unused",
            adopt: () => Promise.reject(new Error("no new servers here")),
        });
        const refused = () => startServerInstance(server.server).then(() => null, (err: Error) => err.message);
        const runs = () => server.server.state.serverEntries.filter((e) => String(e.content).startsWith("Command Line:")).length;

        await online(server);
        await hooks.beforeBackup(server.server.id);
        // stopped for the copy, its last run cleaned up, and held
        expect(server.server.state.serverStatus).toBe("offline");
        expect(server.server.backupHold).toBe("backup");
        expect(await refused()).toContain("being backed up");
        await hooks.afterBackup(server.server.id);
        await server.server.waitFor((s) => s.serverStatus === "online", "Rust to start again after the copy");
        expect(server.server.backupHold).toBeNull();

        await server.server.waitFor(() => runs() === 2, "the second run's command line");
        await hooks.beforeRestore(server.server.id, record);
        expect(server.server.state.serverStatus).toBe("offline");
        expect(await refused()).toContain("being restored");
        expect(server.server.state.serverStatus).toBe("offline");
        await hooks.afterRestore({ target: server.server.id, backup: record, ok: true, data: { ...server.server.settings, hostname: "Restored" } });
        // the restart is not lost: it starts again on the backup's settings
        await server.server.waitFor((s) => s.serverStatus === "online", "Rust to start again after the restore");
        expect(server.server.settings.hostname).toBe("Restored");
        await server.server.waitFor(() => runs() === 3, "the restored run's command line");
        await stop(server);

        // a backup of another game's server is refused, and nothing is changed
        const { hostname } = server.server.settings;
        await hooks.beforeRestore(server.server.id, record);
        await expect(hooks.afterRestore({ target: server.server.id, backup: { ...record, format: 3 }, ok: true, data: { game: "valheim", settings: { hostname: "Not Rust" } } })).rejects.toThrow("another game");
        expect(server.server.settings.hostname).toBe(hostname);
        await hooks.afterRestore({ target: server.server.id, backup: record, ok: false, error: "refused" });

        // a restore of a server that was not running leaves it stopped
        await hooks.beforeRestore(server.server.id, record);
        await hooks.afterRestore({ target: server.server.id, backup: record, ok: false, error: "the swap failed" });
        expect(server.server.backupHold).toBeNull();
        expect(server.server.state.serverStatus).toBe("offline");
    });

    test("a restore that begins while a start prepares waits for it, and the start doesn't launch into the swap", async () => {
        const server = await rustServer();
        // from before v0.5: it hands over the settings alone
        const record: BackupRecord = { format: 2, id: "b", panelId: PANEL_ID, target: server.server.id, createdAt: new Date().toISOString(), size: 0, sha256: "", panelVersion: null, label: null, root: null, paths: [], exclude: [], added: 0, needs: [], computer: null, name: null };
        const hooks = backupHooks({
            server: () => server.server,
            servers: () => [server.server],
            panelFolders: () => [],
            saveSchedule: () => Promise.reject(new Error("no schedules here")),
            replaceSettings: async (s, settings) => void (await s.updateSettings(() => settings)),
            reload: (s) => s.game.initialize(false),
            newServerFolder: () => "unused",
            adopt: () => Promise.reject(new Error("no new servers here")),
        });
        // the start stops part way through its preparation, as an update before the launch would
        const game = server.server.game;
        const prepareLaunch = game.prepareLaunch.bind(game);
        let reached!: () => void;
        const inPreparation = new Promise<void>((resolve) => (reached = resolve));
        let go!: () => void;
        const gate = new Promise<void>((resolve) => (go = resolve));
        game.prepareLaunch = async () => {
            reached();
            await gate;
            return prepareLaunch();
        };

        const starting = startServerInstance(server.server).then(() => null, (err: Error) => err.message);
        await inPreparation;
        // a second start meanwhile is the same start, and fails with it
        const again = startServerInstance(server.server).then(() => null, (err: Error) => err.message);
        expect(server.server.state.serverStatus).toBe("offline");
        let restoring = false;
        const before = hooks.beforeRestore(server.server.id, record).then(() => (restoring = true));
        await new Promise((resolve) => setTimeout(resolve, 50)); // quiet: time for a restore that does not wait to show it
        // the restore holds the server, but doesn't swap while the start may still write its folder
        expect(server.server.backupHold).toBe("restore");
        expect(restoring).toBe(false);

        go();
        expect(await starting).toContain("being restored");
        expect(await again).toContain("being restored");
        await before;
        expect(server.server.state.serverStatus).toBe("offline");
        expect(await server.server.process.exists(game.primaryProcessId)).toBe(false);
        await hooks.afterRestore({ target: server.server.id, backup: record, ok: false, error: "the swap failed" });
        expect(server.server.backupHold).toBeNull();
        expect(server.server.state.serverStatus).toBe("offline");

    });

    test("the remote console never names its address in an error, tells an unknown command from a lost connection, and fails what is waiting when the server goes", async () => {
        const server = await rustServer();
        await online(server);
        const password = await vault(server);

        const wrong = new RustRcon(server.rconPort, "not-the-password", 2_000);
        const refused = await wrong.exec("status").then(() => null, (err: Error) => err);
        expect(refused).toBeInstanceOf(RustRconUnreachable);
        expect(refused!.message).not.toMatch(/not-the-password|ws:\/\//);

        const rcon = new RustRcon(server.rconPort, password, 500);
        const chats: string[] = [];
        rcon.onChat = (chat) => chats.push(`${chat.Username}: ${chat.Message}`);
        // a log frame comes before every answer; it is not the answer
        expect(parseInfo(await rcon.exec("serverinfo")).Hostname).toBe("Rust Server");
        expect(await rcon.exec("server.save", { until: (m) => m.startsWith("Saving complete") })).toBe("Invalidate Network Cache took 0.00 seconds\nSaved 984 ents, cache(0.01), write(0.01), disk(0.00), navmesh(0.01).\nSaving complete");
        expect(await rcon.exec("say hello")).toBe("");
        expect(chats).toEqual(["SERVER: hello"]);
        const silent = await rcon.exec("nosuchcommand").then(() => null, (err: Error) => err);
        expect(silent).toBeInstanceOf(RustRconSilent);
        expect(silent!.message).toBe('Rust gave no answer to "nosuchcommand"');
        expect(() => rcon.exec("status\nquit")).toThrow("A command must be a single line");

        // a command still waiting when the server quits fails; it is not left hanging
        const waiting = rcon.exec("nosuchcommand", { timeoutMs: 30_000 }).then(() => null, (err: Error) => err);
        await stop(server);
        expect((await waiting)!.message).toBe("Rust closed its remote console");
        rcon.close();
    });

    test("values a command line or the remote console's address can't hold are refused before anything is saved", async () => {
        expect([argValue("My Server", "Server name"), argValue(true, "PvE"), argValue(3000, "Map size")]).toEqual(["My Server", "true", "3000"]);
        for (const bad of ['A "quoted" name', "+server.seed 1", "-batchmode", " +rcon.password x", "two\nlines", "nul\0"]) expect(() => argValue(bad, "Server name")).toThrow();
        expect(rconPasswordRule("abcDEF12_-")).toBe("abcDEF12_-");
        expect(rconPasswordRule("")).toBe("");
        for (const bad of ["short", "has space 1", "slash/inpath1", "x".repeat(65), "quote\"1234", 12345678]) expect(() => rconPasswordRule(bad)).toThrow("8 to 64");

        const server = await rustServer();
        const before = JSON.stringify(server.server.settings);
        for (const patch of [{ hostname: 'x" +rcon.password "y' }, { description: "-nographics" }, { rconPassword: "short" }, { gamemode: "creative" }, { worldsize: 1250 }, { seed: -1 }, { maxplayers: 0 }]) {
            await expect(call(server, "writeGameOptions", { patch })).rejects.toThrow();
        }
        expect(JSON.stringify(server.server.settings)).toBe(before);
        expect(await vault(server)).toBe("");

        expect(steamId(BANNED)).toBe(BANNED);
        expect(parseBanList(`1 ${BANNED} "Te st" "smoke" -1\n2 76561198000000002 "" "a \\"b\\"" 1794531869\nnot a ban\n`)).toEqual([{ steamId: BANNED, name: "Te st", reason: "smoke" }, { steamId: "76561198000000002", name: "", reason: 'a \\"b\\"' }]);
        expect(parseBansCfg(`banid ${BANNED} "Te st" "Banned by the server admin" -1\n\n`)).toEqual([{ steamId: BANNED, name: "Te st", reason: "Banned by the server admin" }]);
        expect(parsePlayers('[{"SteamID":"76561198000000001","OwnerSteamID":"0","DisplayName":"Ann","Ping":32,"Address":"1.2.3.4:5","ConnectedSeconds":120,"Health":100.0}]')).toEqual([{ steamId: BANNED, name: "Ann", ping: 32, connected: 120, health: 100 }]);
        expect(() => parsePlayers('[{"DisplayName":"Ann"}]')).toThrow("without a Steam id or a name");
        expect(() => parsePlayers("Unknown command")).toThrow("not JSON");
        expect(() => parseInfo('{"Hostname":"x"}')).toThrow("has no MaxPlayers");
    });

    test("a players answer a newer one replaced is dropped: no rewound list, no repeated join or leave", async () => {
        const server = gameServer("rust", { state: { serverStatus: "online" } });
        const answers: ((players: { steamId: string; name: string }[]) => void)[] = [];
        const players = playerPoller(server.server, { game: "Rust", id: (p: { steamId: string; name: string }) => p.steamId, list: () => new Promise<{ steamId: string; name: string }[]>((resolve) => answers.push(resolve)), remember: async () => {} });
        const ann = { steamId: BANNED, name: "Ann" };
        // a slow poll is out when a kick asks again; the kick's answer comes first
        const slow = players.poll();
        const fresh = players.poll();
        answers[1]!([ann]);
        await fresh;
        answers[0]!([]);
        await slow;
        expect(server.server.state.onlinePlayers).toEqual(["Ann"]);
        expect(server.server.state.chatMessages.map((m) => m.text)).toEqual(["Ann joined the game"]);
        expect(server.server.triggers.map((t) => t.id)).toEqual([TRIGGER_IDS.playerJoined]);
        players.stop();
    });

    test("the players list ends with the run: a server that goes offline has nobody online before the next ask, and a late answer is dropped", async () => {
        const server = gameServer("rust", { state: { serverStatus: "online" } });
        const answers: ((players: { steamId: string; name: string }[]) => void)[] = [];
        const players = playerPoller(server.server, { game: "Rust", id: (p: { steamId: string; name: string }) => p.steamId, list: () => new Promise<{ steamId: string; name: string }[]>((resolve) => answers.push(resolve)), remember: async () => {} });
        const ann = { steamId: BANNED, name: "Ann" };
        const first = players.poll();
        answers[0]!([ann]);
        await first;
        expect(players.online()).toEqual([ann]);
        // asked again, then the process is gone: a stop, a crash or a kill all go offline
        const late = players.poll();
        server.server.setState({ serverStatus: "offline", onlinePlayers: [] });
        expect(players.online()).toEqual([]);
        answers[1]!([ann]);
        await late;
        expect(players.online()).toEqual([]);
        expect(server.server.state.onlinePlayers).toEqual([]);
        // the next run starts from nobody: Ann's first answer there is a join, not someone already on
        server.server.setState({ serverStatus: "online" });
        const next = players.poll();
        answers[2]!([ann]);
        await next;
        expect(server.server.state.chatMessages.map((m) => m.text)).toEqual(["Ann joined the game", "Ann joined the game"]);
        players.stop();
    });

    test("a start that a stop overtook arms nothing: the next run's start asks at once, and its baseline holds", async () => {
        const server = gameServer("rust", { state: { serverStatus: "starting" } });
        const answers: ((players: { steamId: string; name: string }[]) => void)[] = [];
        const players = playerPoller(server.server, { game: "Rust", id: (p: { steamId: string; name: string }) => p.steamId, list: () => new Promise<{ steamId: string; name: string }[]>((resolve) => answers.push(resolve)), remember: async () => {} });
        // the readiness probe awaits the server's answer; the stop lands meanwhile, then the probe starts the poller
        server.server.setState({ serverStatus: "offline" });
        players.start();
        expect(answers).toHaveLength(0);
        // Paperboard finds the next run already going: who is on then was there already
        server.server.setState({ serverStatus: "online" });
        players.start(true);
        expect(answers).toHaveLength(1);
        answers[0]!([{ steamId: BANNED, name: "Ann" }]);
        await server.server.waitFor((s) => s.onlinePlayers.includes("Ann"), "the first answer");
        expect(server.server.state.chatMessages).toEqual([]);
        players.stop();
    });
});
