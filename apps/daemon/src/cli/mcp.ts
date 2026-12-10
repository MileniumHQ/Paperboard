// `papercrane mcp`: the Blocks MCP for a client that starts its MCP servers
// as programs speaking over stdio (Claude Code, Codex, ...). It brings each
// message to the daemon already running on this computer, at /mcp, signed in
// with the host credential in crane.json, and each answer back. The daemon
// proves it holds that credential before it is sent (connectLocalDaemon). It
// is looked up again whenever it can't be reached or refuses the credential,
// as after a restart: nothing ran then, so the message is sent once more.
//
// stdout carries MCP messages only, one per line; anything else goes to stderr.
import * as http from "http";
import * as readline from "readline";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { getPaperboardDir } from "../core/paths";
import { EXIT } from "./cli";
import { connectLocalDaemon, DaemonNotRunning } from "./localControl";

type Json = Record<string, unknown>;

interface Daemon {
    port: number;
    token: string | null;
}

const notRunning = () => `Paperboard isn't running on this computer (no daemon for ${getPaperboardDir()}). Open Paperboard, or start its daemon with \`papercrane\`, then start this MCP server again.`;

/** The daemon running here, once it proved it is: its loopback port and credential. */
async function findDaemon(): Promise<Daemon> {
    const daemon = await connectLocalDaemon();
    daemon.close();
    return { port: daemon.handshake.port, token: daemon.handshake.token };
}

/** The daemon didn't take the message: nothing listens where it was, or it no longer takes the credential. Nothing ran. */
class Unreached extends Error {}

/** Posts one message to the daemon's /mcp; the answer's body, or null for none. */
function post(daemon: Daemon, body: string, signal: AbortSignal): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: "127.0.0.1",
                port: daemon.port,
                path: "/mcp",
                method: "POST",
                signal,
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json, text/event-stream",
                    "Content-Length": Buffer.byteLength(body),
                    // a daemon run with --no-auth takes any credential
                    Authorization: `Bearer ${daemon.token ?? "no-auth"}`,
                },
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("error", reject);
                res.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8");
                    if (res.statusCode === 401) reject(new Unreached("Paperboard didn't take its own credential"));
                    else if (res.statusCode === 202) resolve(null);
                    else if (res.statusCode === 200) resolve(text);
                    else reject(new Error(`Paperboard refused the message (HTTP ${res.statusCode}): ${text.trim() || "no reason given"}`));
                });
            },
        );
        req.on("error", (err) => reject(errorCode(err) === "ECONNREFUSED" ? new Unreached(notRunning(), { cause: err }) : err));
        req.end(body);
    });
}

export async function runMcp(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<number> {
    let daemon: Daemon;
    try {
        daemon = await findDaemon();
    } catch (err) {
        console.error(err instanceof DaemonNotRunning ? notRunning() : `Paperboard's daemon can't be reached: ${errorMessage(err)}`);
        return EXIT.NOT_RUNNING;
    }

    // the requests still waiting, by id: a client's cancel stops one
    const waiting = new Map<string | number, AbortController>();
    const send = (message: Json) => output.write(`${JSON.stringify(message)}\n`);
    const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

    // one lookup for the messages that found the daemon gone together; a failed one isn't kept
    let lookup: Promise<Daemon> | null = null;
    const lookUp = () =>
        (lookup ??= findDaemon()
            .then((found) => (daemon = found))
            .finally(() => {
                lookup = null;
            }));

    const forward = async (raw: string, message: Json) => {
        const id = message.id as string | number | undefined;
        const stop = new AbortController();
        if (id !== undefined) waiting.set(id, stop);
        try {
            let answer: string | null;
            try {
                answer = await post(daemon, raw, stop.signal);
            } catch (err) {
                if (!(err instanceof Unreached)) throw err;
                // the daemon was restarted, perhaps on another port or with a new credential, or stopped
                answer = await post(await lookUp(), raw, stop.signal);
            }
            if (answer !== null && !stop.signal.aborted) output.write(`${answer.trim()}\n`);
        } catch (err) {
            // a cancelled request is answered by nobody, as MCP has it
            if (stop.signal.aborted || id === undefined) return;
            fail(id, -32603, err instanceof DaemonNotRunning ? notRunning() : errorMessage(err));
        } finally {
            if (id !== undefined && waiting.get(id) === stop) waiting.delete(id);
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
        const msg = message as Json;
        if (msg.method === "notifications/cancelled") {
            const params = (msg.params ?? {}) as Json;
            waiting.get(params.requestId as string | number)?.abort(new Error("Cancelled by the MCP client"));
            continue;
        }
        const done = forward(raw, msg).finally(() => running.delete(done));
        running.add(done);
    }
    // the client is gone: what it waited for stops
    for (const stop of waiting.values()) stop.abort(new Error("The MCP client closed"));
    await Promise.all(running);
    // every answer written out before the process exits
    await new Promise<void>((resolve) => output.write("", () => resolve()));
    return EXIT.OK;
}
