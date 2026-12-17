import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { createRoot } from "solid-js";
import type { ServersComputer } from "../src/lib/servers";
import type { ServerSummary } from "../src/service";

const summary = (name: string): ServerSummary => ({
    id: "s-same",
    name,
    game: "minecraft",
    directory: "servers/s-same",
    createdAt: 1,
    configured: true,
    icon: null,
    state: { serverStatus: "offline", serverSoftware: "paper", serverVersion: "1.21.1", serverPort: "25565", recoveryBlock: null, initFailure: null, maxPlayers: null, playerCount: 0 },
});
const computer = (id: string, name: string, servers: string[]): ServersComputer => ({
    id, name, icon: "computer", isThis: id === "a", status: "connected", online: true, stale: false,
    state: { servers: servers.map(summary), legacyServer: null, serversError: null } as ServersComputer["state"],
});

let tell: (computers: readonly ServersComputer[]) => void = () => {};
let first: readonly ServersComputer[] = [];
let real: typeof import("../src/lib/api");
let createServers: typeof import("../src/lib/servers").createServers;
beforeAll(async () => {
    real = { ...(await import("../src/lib/api")) };
    mock.module("../src/lib/api", () => ({
        ...real,
        panelEverywhere: () => ({
            computers: () => first,
            subscribe: (listener: typeof tell) => { tell = listener; return () => {}; },
            dispose: () => {},
        }),
    }));
    // PaperUI's needs a page; only whether a computer can be asked matters here
    mock.module("@mileniumhq/paperui", () => ({ computerAway: (of: ServersComputer) => (of.status === "connected" ? null : { title: "", message: "" }) }));
    ({ createServers } = await import("../src/lib/servers"));
});
afterAll(() => { mock.module("../src/lib/api", () => real); });

// a computer set up from another's files has servers of the same ids: what is
// removed or renamed is the row that was picked, on its own computer
test("servers of one id on two computers stay apart as the list changes", () => {
    createRoot((dispose) => {
        first = [computer("a", "Desk", ["Mine"]), computer("b", "Attic", ["Theirs"])];
        const servers = createServers();
        const picked = servers.find({ server: "s-same", computer: "b" })!;
        expect([picked.name, picked.computer]).toEqual(["Theirs", "b"]);

        // this computer's is removed: the picked row is still the attic's
        tell([computer("a", "Desk", []), computer("b", "Attic", ["Theirs"])]);
        expect([picked.name, picked.computer]).toEqual(["Theirs", "b"]);
        expect(servers.all().map((server) => server.computer)).toEqual(["b"]);
        expect(servers.find({ server: "s-same", computer: "b" })).toBe(picked);

        // and one that came back is a row of its own
        tell([computer("a", "Desk", ["Mine"]), computer("b", "Attic", ["Theirs"])]);
        expect([picked.name, picked.computer]).toEqual(["Theirs", "b"]);
        expect(servers.all().map((server) => server.name)).toEqual(["Mine", "Theirs"]);

        // the attic's is removed: the picked row isn't turned into the desk's
        tell([computer("a", "Desk", ["Mine"]), computer("b", "Attic", [])]);
        expect([picked.name, picked.computer]).toEqual(["Theirs", "b"]);
        dispose();
    });
});

test("a server of another computer isn't said to be gone before the paired computers are read", () => {
    createRoot((dispose) => {
        first = [{ ...computer("a", "", ["Mine"]) }];
        const servers = createServers();
        expect([servers.loaded(), servers.paired()]).toEqual([true, false]);
        tell([computer("a", "Desk", ["Mine"]), { ...computer("b", "Attic", []), status: "connecting", state: undefined }]);
        expect(servers.paired()).toBe(true);
        dispose();
    });
});

// a window opened while another computer hasn't answered shows its servers as last seen there:
// a server removed since (a ghost) or stopped since can't be acted on until that computer says what is so
test("a server shown as last seen can't be acted on until its computer answers", () => {
    createRoot((dispose) => {
        first = [computer("a", "Desk", []), { ...computer("b", "Attic", ["Removed since"]), status: "connecting", stale: true }];
        const servers = createServers();
        expect(servers.all().map((server) => [server.name, server.unconfirmed])).toEqual([["Removed since", true]]);
        tell([computer("a", "Desk", []), { ...computer("b", "Attic", ["Removed since"]), status: "off", stale: true }]);
        expect(servers.all().map((server) => [server.away, server.unconfirmed])).toEqual([[true, true]]);
        // it answered: the server is gone, or as it is now and can be acted on
        tell([computer("a", "Desk", []), computer("b", "Attic", [])]);
        expect(servers.all()).toEqual([]);
        tell([computer("a", "Desk", []), computer("b", "Attic", ["Here"])]);
        expect(servers.all().map((server) => [server.away, server.unconfirmed])).toEqual([[false, false]]);
        dispose();
    });
});
