// A Source server's stop over RCON: the server closes the connection as it
// quits, and that close is the stop going through, in any language.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import * as net from "node:net";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { decodePackets, encodePacket } from "../src/games/source/rcon";
import { startTestDaemon, type TestDaemon } from "./helpers/crane";
import { pickCall } from "./helpers/serverCall";
import { gameServer } from "./helpers/game";

const EXEC = 2, AUTH = 3, AUTH_RESPONSE = 2, RESPONSE = 0;

let daemon: TestDaemon;
beforeAll(async () => {
    daemon = await startTestDaemon();
});
afterAll(async () => {
    await daemon?.stop();
});
afterEach(() => setLanguage("en"));

/** an RCON console that takes `password`, answers every command with nothing, and closes the connection on quit */
async function quittingConsole(password: string): Promise<{ port: number; close(): Promise<void> }> {
    const server = net.createServer((socket) => {
        let buffer: Buffer = Buffer.alloc(0);
        socket.on("data", (chunk) => {
            const decoded = decodePackets(Buffer.concat([buffer, chunk]));
            buffer = decoded.rest;
            for (const packet of decoded.packets) {
                if (packet.type === AUTH) socket.write(Buffer.concat([encodePacket(packet.id, RESPONSE, ""), encodePacket(packet.body === password ? packet.id : -1, AUTH_RESPONSE, "")]));
                else if (packet.type === EXEC && packet.body.trim() === "quit") socket.destroy();
                // a command's reply, then the mirrored end packet as it comes back
                else socket.write(encodePacket(packet.id, RESPONSE, ""));
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        port: (server.address() as net.AddressInfo).port,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

describe("a Source server's stop", () => {
    test("the connection the server closes as it quits is the stop going through, in Spanish too", async () => {
        setLanguage("es-419");
        const password = "rcon-Secret-1";
        const rcon = await quittingConsole(password);
        try {
            const server = gameServer("team-fortress-2", { settings: { port: rcon.port } });
            const service = server.server.game;
            await service.initialize(false);
            await pickCall(await service.calls(), "writeGameOptions")(server.server, { patch: { rconPassword: password } });
            // reattached to the running server, as after a service restart
            await service.initialize(true);
            await service.stop();
        } finally {
            await rcon.close();
        }
    });
});
