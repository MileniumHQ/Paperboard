// A server of another game on the test daemon: its folder in the daemon's
// files area and its process output wired into the panel's lifecycle the
// way service.ts does it on initialize.
import * as fs from "node:fs";
import * as path from "node:path";
import { handleProcessData, handleProcessExit } from "../../src/service/lifecycle";
import { PANEL_ID } from "../../src/servers";
import type { GameServerState } from "../../src/service/types";
import { testServer, type TestServer } from "./scope";
import { writeTree } from "./tmp";
import { onDaemonStop } from "./crane";

const created: GameServer[] = [];
// a test that failed midway may leave its server running; it ends here, through the daemon
onDaemonStop(async () => {
    for (const server of created.splice(0)) {
        for (const id of server.server.game.processIds) {
            if (await server.server.process.exists(id)) {
                const exit = id === server.primary ? server.nextExit() : null;
                await server.server.process.kill(id, "SIGKILL");
                if (exit) await exit;
            }
        }
    }
});

let counter = 0;

export interface GameServer {
    server: TestServer;
    dir: string;
    primary: string;
    nextExit(): Promise<number | undefined>;
}

export function gameServer(game: string, opts: { settings?: Record<string, unknown>; files?: Record<string, string>; state?: Partial<GameServerState> } = {}): GameServer {
    const id = `${game.slice(0, 4)}${++counter}${Date.now().toString(36)}`;
    const directory = `servers/${id}`;
    const dir = path.join(process.env.PAPERBOARD_DIR!, "files", PANEL_ID, ...directory.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    writeTree(dir, opts.files ?? {});
    // a server the tests run is set up, as one is once its setup or first install is done; a test of that install says otherwise
    const server = testServer({ id, game, directory, settings: { configured: true, ...opts.settings } }, opts.state ?? {});
    const exits: ((code: number | undefined) => void)[] = [];
    const primary = server.game.primaryProcessId;
    server.unsubscribe.push(
        server.process.onData(primary, (chunk) => handleProcessData(server, chunk)),
        server.process.onExit(primary, (code) => {
            handleProcessExit(server, code);
            for (const waiter of exits.splice(0)) waiter(code);
        }),
    );
    const made: GameServer = { server, dir, primary, nextExit: () => new Promise((resolve) => exits.push(resolve)) };
    created.push(made);
    return made;
}
