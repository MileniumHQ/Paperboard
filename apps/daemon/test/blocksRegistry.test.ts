// The Blocks registry over real sockets: who owns a panel's entries while the
// connection that registered them is going away.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { startDaemon, stopDaemon } from "testkit/inproc";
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

describe("a cancelled call", () => {
	test("is refused to its caller and dropped, and its service is told so it can stop; so is one whose caller went away", async () => {
		const registry = new BlocksRegistry();
		const service = await connectBoth();
		const caller = await connect();
		registry.register(PANEL, [block("command.back-up")], service.served);
		const frames: { type: string; callId: string }[] = [];
		const nextFrame = () => new Promise<{ type: string; callId: string }>((resolve) => service.client.once("message", (data) => resolve(JSON.parse(String(data)))));

		const cancel = new AbortController();
		let sent = nextFrame();
		const call = registry.call(PANEL, "command.back-up", [], caller, null, undefined, cancel.signal).then(() => "answered", (err: Error) => err.message);
		frames.push(await within("the call to reach the service", sent));
		sent = nextFrame();
		cancel.abort(new Error("The caller stopped waiting for it"));
		expect(await call).toBe("The caller stopped waiting for it");
		frames.push(await within("the cancel to reach the service", sent));
		expect(frames.map((f) => f.type)).toEqual(["action_call", "action_cancel"]);
		expect(frames[1]!.callId).toBe(frames[0]!.callId);
		// what the service answers after is nobody's
		expect(registry.handleReply(frames[0]!.callId, "done", undefined, service.served)).toBe(false);

		// a caller that goes away cancels what it was waiting for
		sent = nextFrame();
		const orphaned = registry.call(PANEL, "command.back-up", [], caller).then(() => "answered", (err: Error) => err.message);
		const second = await within("the second call to reach the service", sent);
		sent = nextFrame();
		registry.handleSocketClose(caller);
		expect(await orphaned).toContain("caller socket closed");
		expect(await within("its cancel to reach the service", sent)).toMatchObject({ type: "action_cancel", callId: second.callId, reason: expect.stringContaining("caller socket closed") });
	});
});

describe("blocks the daemon hosts", () => {
	const HOST = "test.hosted";
	test("are listed and answered in its process, as JSON, with progress and cancelling; no socket registers under their panel", async () => {
		const registry = new BlocksRegistry();
		const caller = await connect();
		let heard: AbortSignal | null = null;
		let started!: () => void;
		const begun = new Promise<void>((resolve) => (started = resolve));
		registry.host(HOST, [
			{ entry: "value.when", schema: { kind: "value", id: "when", name: "When", type: "any" } as never, handler: async () => ({ at: new Date(0), gone: undefined }) },
			{
				entry: "command.wait",
				schema: { kind: "command", id: "wait", name: "Wait" } as never,
				handler: async (_request, call) => {
					call.progress(0.5);
					heard = call.signal;
					started();
					await new Promise(() => undefined);
				},
			},
		]);
		expect(registry.hasPanel(HOST)).toBe(true);
		expect(registry.list(HOST).map((e) => e.action)).toEqual(["value.when", "command.wait"]);
		expect(await registry.call(HOST, "value.when", [{ inputs: {} }], caller)).toEqual({ at: "1970-01-01T00:00:00.000Z" });

		const progress: number[] = [];
		const cancel = new AbortController();
		const waiting = registry.call(HOST, "command.wait", [{ inputs: {} }], caller, null, (done) => progress.push(done), cancel.signal).then(
			() => "answered",
			(err: Error) => err.message,
		);
		await within("the block to start", begun);
		cancel.abort(new Error("the caller stopped waiting"));
		expect(await waiting).toBe("the caller stopped waiting");
		expect(heard!.aborted).toBe(true);
		expect(progress).toEqual([0.5]);

		const socket = await connect();
		expect(registry.register(HOST, [block("command.mine")], socket)).toEqual({ ok: false, code: "CONFLICT", owner: null });
		expect(registry.defineProject(HOST, { id: "p", name: "P" }, socket)).toEqual({ ok: false, code: "CONFLICT", owner: null });

		registry.unhost(HOST, "command.wait");
		expect(registry.list(HOST).map((e) => e.action)).toEqual(["value.when"]);
		registry.unhost(HOST);
		expect(registry.hasPanel(HOST)).toBe(false);
	});

	test("can't take a panel a socket already registered", async () => {
		const registry = new BlocksRegistry();
		registry.register(HOST, [block("command.mine")], await connect());
		expect(() => registry.host(HOST, [])).toThrow("registered blocks over a socket");
	});
});

// TODO(remove after v0.7): v0.5 panels still register/unregister templates and v0.5 Blocks still calls blocks:templates
describe("legacy templates from v0.5 panels", () => {
	afterEach(async () => {
		await stopDaemon();
	});

	test("are accepted without breaking the panel's blocks, never listed, never broadcast, never callable, and blocks:templates answers empty", async () => {
		const daemon = await startDaemon();
		const watcher = await daemon.rpc();
		const panel = await daemon.panelRpc("test.legacy");

		await watcher.ok("events:subscribe", { events: ["blocks:registry-updated"] });

		const templateSchema = {
			kind: "template",
			id: "nightly-restart",
			name: "Restart nightly",
			description: "Restarts every night",
			icon: "restart_alt",
			when: { everyDay: "04:00" },
			steps: [{ command: "restart" }],
		};

		// a v0.5 panel registering real blocks alongside templates keeps its real blocks working
		const registered = watcher.next((frame) => frame?.type === "event" && frame.event === "blocks:registry-updated");
		await panel.ok("blocks:register-set", {
			panelId: "test.legacy",
			entries: [
				{ entry: "command.restart", schema: { kind: "command", id: "restart", name: "Restart" } },
				{ entry: "template.nightly-restart", schema: templateSchema },
			],
		});
		expect((await registered).payload).toEqual({ type: "blocks:registered", panelId: "test.legacy", entries: ["command.restart"] });

		// registering or unregistering templates on their own succeeds silently
		await panel.ok("blocks:register-set", {
			panelId: "test.legacy",
			entries: [{ entry: "template.only-template", schema: templateSchema }],
		});
		await panel.ok("blocks:register", {
			panelId: "test.legacy",
			entry: "template.single-template",
			schema: templateSchema,
		});
		await panel.ok("blocks:unregister", {
			panelId: "test.legacy",
			entry: "template.nightly-restart",
		});

		// only the real block is listed
		const listed = await watcher.ok("blocks:list", { panelId: "test.legacy" });
		expect(listed.entries.map((e: { entry: string }) => e.entry)).toEqual(["command.restart"]);

		// a v0.5 Blocks panel asking for templates gets an empty list
		expect(await watcher.ok("blocks:templates", { panelId: "test.legacy" })).toEqual({ templates: [] });

		// a dropped template can't be called
		const called = await watcher.call("blocks:call", { panelId: "test.legacy", entry: "template.nightly-restart", request: { inputs: {} } });
		expect(called.error).toContain("is not registered or unavailable");

		// its real block still answers calls
		const incoming = panel.next((frame) => frame?.type === "action_call" && frame.action === "command.restart");
		const answer = watcher.ok("blocks:call", { panelId: "test.legacy", entry: "command.restart", request: { inputs: {} } });
		const req = await incoming;
		panel.send({ type: "action_reply", callId: req.callId, result: "restarted" });
		expect(await answer).toEqual({ result: "restarted" });

		// no template entry ever surfaced in blocks:registry-updated
		const updates = watcher.frames.filter((frame) => frame?.type === "event" && frame.event === "blocks:registry-updated").map((frame) => frame.payload);
		expect(updates).toEqual([{ type: "blocks:registered", panelId: "test.legacy", entries: ["command.restart"] }]);
	});
});
