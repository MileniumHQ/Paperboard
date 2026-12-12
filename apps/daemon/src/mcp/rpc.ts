// mcp:message, the Blocks MCP over a host's WebSocket: `papercrane mcp` sends
// a stdio client's messages here, on the connection it proved is this
// daemon's. Each connection is one MCP session.
import { WebSocket } from "ws";
import { rpcModule } from "../rpc/dispatch";
import { blocksMcpFor, type McpSession } from "./server";

const sessions = new WeakMap<WebSocket, McpSession>();

function sessionOf(ws: WebSocket, engine: object): McpSession {
    let session = sessions.get(ws);
    if (!session) {
        const made = blocksMcpFor(engine).session();
        session = made;
        sessions.set(ws, made);
        ws.once("close", () => made.close());
        if (ws.readyState !== WebSocket.OPEN) made.close();
    }
    return session;
}

export const mcpRpc = rpcModule({
    "mcp:message": async ({ message }, ctx) => ({ answer: await sessionOf(ctx.ws, ctx.engine).handle(message) }),
}, () => "The MCP message failed");
