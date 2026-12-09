// The Blocks registry over real sockets: who owns a panel's entries while the
// connection that registered them is going away.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { TEST_TIMEOUT_MS, within } from "testkit/wait";
import { BlocksRegistry } from "../src/server/actions";

setDefaultTimeout(TEST_TIMEOUT_MS);

const PANEL = "test.restarted";
const block = (entry: string) => ({ entry, schema: { kind: "command", id: entry, name: entry } });

let wss: WebSocketServer;
beforeAll(async () => {
	wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
	await within("the server to listen", new Promise<void>((resolve) => wss.once("listening", resolve)));
});
afterAll(() => {
	for (const socket of wss.clients) socket.terminate();
	wss.close();
});

/** A connection's two ends: the server's, as the daemon holds it, and the client's. */
async function connectBoth(): Promise<{ served: WebSocket; client: WebSocket }> {
	const served = new Promise<WebSocket>((resolve) => wss.once("connection", resolve));
	const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
	client.on("error", () => undefined); // quiet: the far end is cut off when the suite ends
	return { served: await within("the connection", served), client };
}

/** A connection's server end, as the daemon holds it. */
async function connect(): Promise<WebSocket> {
	return (await connectBoth()).served;
}

describe("an owner that is closing", () => {
	test("a restarted service takes its blocks and projects back before the old socket's close, and that close takes nothing from it", async () => {
		const registry = new BlocksRegistry();
		const old = await connect();
		const restarted = await connect();
		const caller = await connect();
		registry.defineProject(PANEL, { id: "server1", name: "Server" }, old);
		registry.register(PANEL, [block("command.held"), block("server1/command.start")], old);
		expect(registry.register(PANEL, [block("command.held")], restarted)).toMatchObject({ ok: false, code: "CONFLICT" });
		expect(registry.defineProject(PANEL, { id: "server1", name: "Server" }, restarted)).toMatchObject({ ok: false, code: "CONFLICT" });
		const unanswered = registry.call(PANEL, "command.held", [], caller).then(
			() => "answered",
			(err: Error) => err.message,
		);

		const closed = new Promise<void>((resolve) => old.once("close", () => resolve()));
		old.close();
		expect(old.readyState).toBe(WebSocket.CLOSING);
		expect(registry.defineProject(PANEL, { id: "server1", name: "Server" }, restarted)).toEqual({ ok: true });
		expect(registry.register(PANEL, [block("command.held"), block("server1/command.start")], restarted)).toEqual({ ok: true });
		// the call the old service never answered fails instead of hanging
		expect(await within("the call to fail", unanswered)).toContain("disconnected");

		await within("the old socket to close", closed);
		registry.handleSocketClose(old);
		expect(registry.list(PANEL).map((b) => b.action).sort()).toEqual(["command.held", "server1/command.start"]);
		expect(registry.listProjects(PANEL).map((p) => p.id)).toEqual(["server1"]);
		// and it is the restarted service's now: another open socket is refused
		expect(registry.register(PANEL, [block("command.held")], caller)).toMatchObject({ ok: false, code: "CONFLICT" });
	});
});

describe("a call's progress", () => {
	test("reaches the caller that asked, from the socket the call went to, while the call runs; anything else is dropped", async () => {
		const registry = new BlocksRegistry();
		const service = await connectBoth();
		const other = await connect();
		const caller = await connect();
		registry.register(PANEL, [block("command.download")], service.served);
		const frame = new Promise<{ callId: string; progress?: boolean }>((resolve) => service.client.once("message", (data) => resolve(JSON.parse(String(data)))));
		const heard: number[] = [];
		const call = registry.call(PANEL, "command.download", [], caller, null, (done) => heard.push(done));
		const { callId, progress } = await within("the call to reach the service", frame);
		expect(progress).toBe(true);
		registry.handleProgress(callId, 0.25, service.served);
		registry.handleProgress(callId, 0.5, other);
		registry.handleProgress(callId, 1.5, service.served);
		registry.handleProgress(callId, "half", service.served);
		registry.handleProgress(callId, 1, service.served);
		expect(registry.handleReply(callId, "done", undefined, service.served)).toBe(true);
		expect(await call).toBe("done");
		registry.handleProgress(callId, 0.75, service.served);
		expect(heard).toEqual([0.25, 1]);

		// a caller that didn't ask is sent no progress, and asks the service for none
		const quiet = new Promise<{ callId: string; progress?: boolean }>((resolve) => service.client.once("message", (data) => resolve(JSON.parse(String(data)))));
		const unheard = registry.call(PANEL, "command.download", [], caller);
		const second = await within("the second call to reach the service", quiet);
		expect(second.progress).toBeUndefined();
		registry.handleProgress(second.callId, 0.5, service.served);
		registry.handleReply(second.callId, null, undefined, service.served);
		expect(await unheard).toBeNull();
	});
});
