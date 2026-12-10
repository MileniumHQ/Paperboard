// `papercrane mcp`: the Blocks MCP for a client that starts its MCP servers
// as programs speaking over stdio (Claude Code, Codex, ...). It brings each
// message to the daemon already running on this computer, and each answer
// back, over a WebSocket the daemon first proved is its own with the host
// credential in crane.json (connectLocalDaemon). Once that connection closes,
// as when the daemon stops, nothing more is sent on it: the next message
// finds the daemon and proves it again, so a program that took its port
// never gets one.
//
// stdout carries MCP messages only, one per line; anything else goes to stderr.
import * as readline from "readline";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { getPaperboardDir } from "../core/paths";
import { EXIT } from "./cli";
import { connectLocalDaemon, DaemonNotRunning, type LocalDaemon } from "./localControl";

type Json = Record<string, unknown>;

const notRunning = () => `Paperboard isn't running on this computer (no daemon for ${getPaperboardDir()}). Open Paperboard, or start its daemon with \`papercrane\`, then start this MCP server again.`;

export async function runMcp(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<number> {
    let daemon: LocalDaemon;
    try {
        daemon = await connectLocalDaemon();
    } catch (err) {
        console.error(err instanceof DaemonNotRunning ? notRunning() : `Paperboard's daemon can't be reached: ${errorMessage(err)}`);
        return EXIT.NOT_RUNNING;
    }
    // one lookup for the messages that found the connection closed together; a failed one isn't kept
    let lookup: Promise<LocalDaemon> | null = null;
    const connected = (): Promise<LocalDaemon> => {
        if (daemon.isOpen()) return Promise.resolve(daemon);
        return (lookup ??= connectLocalDaemon()
            .then((found) => (daemon = found))
            .finally(() => {
                lookup = null;
            }));
    };

    let closed = false;
    const send = (message: Json) => output.write(`${JSON.stringify(message)}\n`);
    const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

    const forward = async (message: Json) => {
        try {
            // a block runs as long as it takes; the client stops one by cancelling it
            const { answer } = await (await connected()).call("mcp:message", { message }, null);
            if (answer !== null && !closed) send(answer);
        } catch (err) {
            // a notification is answered by nobody, and a client that left reads nothing
            if (message.id === undefined || closed) return;
            fail(message.id, -32603, err instanceof DaemonNotRunning ? notRunning() : errorMessage(err));
        }
    };

    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    const running = new Set<Promise<void>>();
    for await (const line of lines) {
        const raw = line.trim();
        if (!raw) continue;
        let message: unknown;
        try {
            message = JSON.parse(raw);
        } catch {
            fail(null, -32700, "A line isn't JSON");
            continue;
        }
        if (typeof message !== "object" || message === null || Array.isArray(message)) {
            fail(null, -32600, "One JSON-RPC message per line");
            continue;
        }
        const done = forward(message as Json).finally(() => running.delete(done));
        running.add(done);
    }
    // the client is gone: closing the connection stops what it waited for
    closed = true;
    daemon.close();
    await Promise.all(running);
    // every answer written out before the process exits
    await new Promise<void>((resolve) => output.write("", () => resolve()));
    return EXIT.OK;
}
