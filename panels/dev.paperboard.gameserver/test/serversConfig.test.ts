import { describe, expect, test } from "bun:test";
import { createServerId, isServerId, readServersConfig } from "../src/servers";

const SETTINGS = { configured: true, software: "paper", version: "1.21.1", install: { software: "paper" }, autoRestart: { daily: "04:00" } };
// the server from before several servers keeps the panel's folder
const SAVED = {
    version: 2,
    serversDirectory: "servers-0123456789ab",
    legacyServer: "s-000000000000",
    servers: [{ id: "s-000000000000", name: "Minecraft server", game: "minecraft", directory: "", createdAt: 1, settings: SETTINGS }],
};

describe("the stored server list", () => {
    test("a saved list reads back as it is, the server from before several servers too", () => {
        const input = structuredClone(SAVED);
        expect(readServersConfig(input)).toEqual(SAVED);
        expect(input).toEqual(SAVED);
    });

    test("nothing saved is no servers, with a servers folder of its own", () => {
        for (const saved of [null, {}]) {
            const read = readServersConfig(saved);
            expect(read.servers).toEqual([]);
            expect(read.serversDirectory).toMatch(/^servers-[a-f0-9]{12}$/);
        }
    });

    test("damaged lists throw: duplicate ids, a directory outside the servers folder, an unknown version, a dangling legacy reference", () => {
        const good = readServersConfig(SAVED);
        const server = good.servers[0]!;
        const second = { ...server, id: "s-aaaaaaaaaaaa", directory: `${good.serversDirectory}/s-aaaaaaaaaaaa` };
        const cases: [string, unknown][] = [
            ["duplicate ids", { ...good, servers: [server, { ...second, id: server.id }] }],
            ["a ../ directory", { ...good, servers: [{ ...second, directory: `${good.serversDirectory}/../../etc` }] }],
            ["a directory of another server", { ...good, servers: [second, { ...second, id: "s-bbbbbbbbbbbb" }] }],
            ["an unsupported version", { ...good, version: 3 }],
            ["a damaged servers directory", { ...good, serversDirectory: "../outside" }],
            ["a dangling legacy reference", { ...good, legacyServer: "s-cccccccccccc" }],
            ["an unknown game", { ...good, servers: [{ ...second, game: "not-a-game" }] }],
            ["an array", []],
            ["settings with no list", SETTINGS],
        ];
        for (const [what, saved] of cases) {
            const before = structuredClone(saved);
            expect(() => readServersConfig(saved), what).toThrow();
            expect(saved).toEqual(before);
        }
    });

    test("server ids are safe directory names", () => {
        for (let i = 0; i < 20; i++) expect(isServerId(createServerId())).toBe(true);
        for (const id of ["../x", "a/b", ".hidden", "", "a\\b", "x".repeat(65), "a b"]) expect([id, isServerId(id)]).toEqual([id, false]);
    });
});
