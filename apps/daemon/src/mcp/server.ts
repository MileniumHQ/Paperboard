// The Blocks MCP on the daemon's own port: MCP's Streamable HTTP transport in
// its simplest form, one JSON-RPC message per POST and one JSON answer, with
// no sessions and no stream the server opens. A client that stops waiting
// (it closed the request) stops the block it ran.
//
// Signed in with the daemon's host credential, as the rest of its HTTP is. A
// client on another computer brings it here; `papercrane mcp` brings a stdio
// client's messages over the WebSocket it proved is this daemon's instead
// (mcp:message, a session per connection), so a program that takes the port
// after the daemon stops never gets one.
import type * as http from "http";
import { logger } from "../core/logger";
import { PAPERCRANE_VERSION } from "../system/discovery";
import { INSTRUCTIONS, type BlocksTools } from "./tools";

export const MCP_PATH = "/mcp";
const MAX_BODY = 1024 * 1024;
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;

class RpcFailure extends Error {
    constructor(readonly code: number, message: string) {
        super(message);
    }
}

export interface BlocksMcp {
    /** serves MCP_PATH, once the request is signed in */
    serveHttp(req: http.IncomingMessage, res: http.ServerResponse): void;
    /** one connection's messages: it cancels its own requests by id, and they all stop when it closes */
    session(): McpSession;
    /**
     * A Cloud MCP grant's session: only the tools `allowTool` passes, and
     * only this computer's blocks, whatever computer a call names.
     */
    grantSession(allowTool: (name: string) => boolean): McpSession;
}

export interface McpSession {
    /** answers one message; null for a notification, and for a request cancelled while it ran */
    handle(message: unknown): Promise<Json | null>;
    close(): void;
}

export function blocksMcp(allTools: BlocksTools): BlocksMcp {
    // answers one JSON-RPC message; null for a notification, which has no answer
    const handle = async (message: unknown, signal: AbortSignal, tools: BlocksTools, allowTool?: (name: string) => boolean): Promise<Json | null> => {
        if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
            return failure(isObject(message) && isId(message.id) ? message.id : null, -32600, "One JSON-RPC 2.0 request or notification per message");
        }
        if (message.id === undefined) return null;
        if (!isId(message.id)) return failure(null, -32600, "A request's id is a string or a number");
        try {
            return { jsonrpc: "2.0", id: message.id, result: await answer(message.method, isObject(message.params) ? message.params : {}, signal, tools, allowTool) };
        } catch (err) {
            if (err instanceof RpcFailure) return failure(message.id, err.code, err.message);
            logger.error(`[MCP] ${message.method} failed:`, err);
            return failure(message.id, -32603, err instanceof Error ? err.message : String(err));
        }
    };

    const answer = async (method: string, params: Json, signal: AbortSignal, tools: BlocksTools, allowTool?: (name: string) => boolean): Promise<Json> => {
        switch (method) {
            case "initialize": {
                const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
                return {
                    protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
                    capabilities: { tools: {} },
                    serverInfo: { name: "paperboard", title: "Paperboard", version: PAPERCRANE_VERSION },
                    instructions: INSTRUCTIONS,
                };
            }
            case "ping":
                return {};
            case "tools/list":
                return { tools: allowTool ? tools.list().filter((tool) => allowTool(tool.name)) : tools.list() };
            case "tools/call": {
                const name = typeof params.name === "string" ? params.name : "";
                if (allowTool && !allowTool(name)) {
                    throw new RpcFailure(-32003, `Tool "${name}" is not permitted`);
                }
                const args = isObject(params.arguments) ? params.arguments : {};
                const started = Date.now();
                const done = await tools.call(name, args, signal);
                // never its inputs or answer: either may hold what a user typed as a secret
                logger.info(`[MCP] ${name}${typeof args.block === "string" ? ` ${args.block}` : ""}${typeof args.computer === "string" ? ` on ${args.computer}` : ""}: ${done.isError ? "refused" : "done"} in ${Date.now() - started} ms`);
                return { content: [{ type: "text", text: done.text }], isError: done.isError === true };
            }
            default:
                throw new RpcFailure(-32601, `There's no method "${method}"`);
        }
    };

    const serveHttp = (req: http.IncomingMessage, res: http.ServerResponse) => {
        // the server opens no stream of its own, and keeps no session to end
        if (req.method !== "POST") return reply(res, 405, { error: "POST one JSON-RPC message" }, { Allow: "POST" });
        const stopped = new AbortController();
        res.on("close", () => {
            if (!res.writableFinished) stopped.abort(new Error("The MCP client stopped waiting"));
        });
        readBody(req).then(
            async (raw) => {
                let message: unknown;
                try {
                    message = JSON.parse(raw);
                } catch {
                    return reply(res, 400, failure(null, -32700, "The body isn't JSON"));
                }
                const answered = await handle(message, stopped.signal, allTools);
                if (answered === null) return reply(res, 202, null);
                reply(res, 200, answered);
            },
            (err: Error) => reply(res, err instanceof TooLarge ? 413 : 400, { error: err.message }),
        ).catch((err: unknown) => {
            logger.error("[MCP] a request failed:", err);
            reply(res, 500, { error: "The MCP request failed" });
        });
    };

    const session = (tools: BlocksTools, allowTool?: (name: string) => boolean): McpSession => {
        const running = new Map<string | number, AbortController>();
        // a notification runs nothing, so nothing stops it
        const never = new AbortController().signal;
        return {
            async handle(message) {
                if (isObject(message) && message.method === "notifications/cancelled") {
                    const requestId = isObject(message.params) ? message.params.requestId : undefined;
                    if (isId(requestId)) running.get(requestId)?.abort(new Error("The MCP client cancelled it"));
                    return null;
                }
                const id = isObject(message) && isId(message.id) ? message.id : undefined;
                if (id === undefined) return handle(message, never, tools, allowTool);
                if (running.has(id)) return failure(id, -32600, `A request with the id ${JSON.stringify(id)} is still running`);
                const stop = new AbortController();
                running.set(id, stop);
                try {
                    const answered = await handle(message, stop.signal, tools, allowTool);
                    // a cancelled request is answered by nobody, as MCP has it
                    return stop.signal.aborted ? null : answered;
                } finally {
                    running.delete(id);
                }
            },
            close() {
                for (const stop of running.values()) stop.abort(new Error("The MCP client closed"));
            },
        };
    };

    const here = allTools.thisComputer();
    return {
        serveHttp,
        session: () => session(allTools),
        grantSession: (allowTool) => session(here, allowTool),
    };
}

const daemons = new WeakMap<object, BlocksMcp>();

/** The one Blocks MCP of a daemon, by its engine. */
export function blocksMcpFor(engine: object, make?: () => BlocksMcp): BlocksMcp {
    let mcp = daemons.get(engine);
    if (!mcp) {
        if (!make) throw new Error("Paperboard is still starting");
        mcp = make();
        daemons.set(engine, mcp);
    }
    return mcp;
}

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string | number => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
const failure = (id: unknown, code: number, message: string): Json => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

class TooLarge extends Error {}

function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY) {
                reject(new TooLarge(`A message is at most ${MAX_BODY / 1024} KB`));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

function reply(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    if (res.headersSent || res.destroyed) return;
    if (body === null) {
        res.writeHead(status, headers).end();
        return;
    }
    const data = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(data)), ...headers }).end(data);
}
