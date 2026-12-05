import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { TEST_TIMEOUT_MS } from "testkit/wait";
import * as fs from "node:fs";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { WebSocket } from "ws";
import { isAllowedOrigin } from "../src/server/ws";
import { mdnsHostName } from "../src/server/hostname";
import { pinnedTlsOptions } from "../src/security/pinnedTls";
import { dialPinned } from "../src/security/pinnedDial";
import { readTlsCert } from "../src/security/tlsIdentity";
import { PRE_AUTH_MAX_PAYLOAD } from "../src/server/wsFrames";
import { dataDir } from "testkit/fs";
import { startCrane } from "testkit/crane";
import { request, startDaemon, stopDaemon } from "testkit/inproc";
import { Rpc, UpgradeRefused } from "testkit/rpc";

setDefaultTimeout(TEST_TIMEOUT_MS);

afterEach(stopDaemon);

async function upgradeStatus(url: string, headers: Record<string, string>): Promise<number | "open"> {
	try {
		const rpc = await Rpc.open(url, { headers });
		await rpc.close();
		return "open";
	} catch (err) {
		if (err instanceof UpgradeRefused) return err.status;
		throw err;
	}
}

// A socket that is held open before authenticating; resolves with its close
// code if the daemon closes it on arrival, or "open" once it answers a call.
async function preAuthSocket(url: string, localAddress: string): Promise<{ rpc: Rpc; state: number | "open" }> {
	const rpc = await Rpc.open(url, { localAddress });
	const answer = rpc.call("auth:verify", { token: "pc_wrong" }).then(() => "open" as const);
	const state = await Promise.race([answer, rpc.closed.then((c) => c.code)]);
	return { rpc, state };
}

// WebSocket and HTTP authorities are allowlisted.
describe("HTTP and WebSocket authorities are allowlisted", () => {
	test("a foreign Host gets 421 on DAV and on the upgrade, with or without auth", async () => {
		for (const noAuth of [false, true]) {
			const daemon = await startDaemon({ noAuth });
			const port = daemon.instance.localPort;
			const auth = { Authorization: `Bearer ${noAuth ? "any" : daemon.token}` };
			for (const host of ["evil.example", "127.0.0.1.evil.com", "localhost.evil.io"]) {
				expect((await request(port, { method: "PROPFIND", path: "/dav/", host, headers: { ...auth, Depth: "0" } })).status).toBe(421);
				expect(await upgradeStatus(daemon.url, { Host: host })).toBe(421);
			}
			expect((await request(port, { method: "PROPFIND", path: "/dav/", host: `localhost:${port}`, headers: { ...auth, Depth: "0" } })).status).toBe(207);
			await daemon.stop();
		}
	});

	test("only loopback, *.localhost, panel:// and vscode-webview:// origins are allowed", async () => {
		for (const origin of ["http://localhost:5173", "http://127.0.0.1", "http://[::1]:3000", "http://shell.localhost", "panel://dev.example", "vscode-webview://abc"]) {
			expect(isAllowedOrigin(origin)).toBe(true);
		}
		for (const origin of ["http://127.0.0.1.evil.com", "http://localhost.evil.io", "file://", "https://paperboard.dev", "null"]) {
			expect(isAllowedOrigin(origin)).toBe(false);
		}
		const daemon = await startDaemon();
		const refused = await Rpc.open(daemon.url, { headers: { Origin: "https://evil.example" } });
		expect((await refused.closed).code).toBe(4403);
		const allowed = await Rpc.open(daemon.url, { headers: { Origin: "http://shell.localhost:5173" } });
		await allowed.ok("auth:verify", { token: daemon.token });
		await allowed.close();
	});

	test("over pinned TLS the machine's own hostname, its .local name and interface addresses are served", async () => {
		const daemon = await startDaemon({ host: "0.0.0.0" });
		const identity = JSON.parse(fs.readFileSync(path.join(daemon.dataDir, "local", fs.readdirSync(path.join(daemon.dataDir, "local")).find((f) => f.startsWith("tls"))!), "utf8"));
		const ownIp = Object.values(os.networkInterfaces()).flat().find((e) => e && e.family === "IPv4" && !e.internal)?.address ?? "127.0.0.1";
		const statusFor = (host: string) =>
			new Promise<number>((resolve, reject) => {
				const req = https.request(
					{ host: "127.0.0.1", port: daemon.port, path: "/health", headers: { Host: `${host}:${daemon.port}` }, agent: false, ...pinnedTlsOptions(identity.cert) },
					(res) => {
						res.resume();
						resolve(res.statusCode ?? 0);
					},
				);
				req.on("error", reject);
				req.end();
			});
		expect(await statusFor(os.hostname())).toBe(200);
		expect(await statusFor(ownIp)).toBe(200);
		const mdns = mdnsHostName();
		if (mdns) expect(await statusFor(mdns)).toBe(200);
		expect(await statusFor("evil.example")).toBe(421);
	});

	test("one non-loopback address holds at most 16 pre-auth sockets, and loopback still connects once the remote budget is spent", async () => {
		const daemon = await startDaemon();
		const held: Rpc[] = [];
		for (let i = 0; i < 16; i++) held.push((await Rpc.open(daemon.url, { localAddress: "127.0.0.2" })));
		const seventeenth = await Rpc.open(daemon.url, { localAddress: "127.0.0.2" });
		expect((await seventeenth.closed).code).toBe(4429);
		// fill the rest of the remote budget (128) from seven more addresses
		for (let a = 3; a <= 9; a++) {
			for (let i = 0; i < 16; i++) held.push(await Rpc.open(daemon.url, { localAddress: `127.0.0.${a}` }));
		}
		const another = await preAuthSocket(daemon.url, "127.0.0.10");
		expect(another.state).toBe(4429);
		const local = await Rpc.open(daemon.url);
		await local.ok("auth:verify", { token: daemon.token });
		await local.close();
		for (const socket of held) socket.ws.terminate();
	});

	// Inventory: Security — a socket from the network can't make this computer hold a large frame before it signs in.
	test("over the network a socket whose upgrade brings no credential takes small frames only; one that does, and loopback, take full ones", async () => {
		const daemon = await startDaemon({ host: "0.0.0.0" });
		const cert = readTlsCert(path.join(daemon.dataDir, "local"))!;
		const big = { token: daemon.token, pad: "x".repeat(PRE_AUTH_MAX_PAYLOAD + 1024) };
		const answer = (socket: WebSocket) => new Promise<{ closed?: number; success?: boolean }>((resolve) => {
			socket.once("message", (raw) => resolve({ success: JSON.parse(String(raw)).result?.success }));
			socket.once("close", (code) => resolve({ closed: code }));
			socket.on("error", () => undefined);
			socket.send(JSON.stringify({ id: 1, action: "auth:verify", params: big }));
		});
		const dial = async (token?: string) => (await dialPinned(["127.0.0.1"], daemon.port, cert, { timeoutMs: 10_000, ...(token ? { token } : {}) }).result).socket;
		for (const token of [undefined, "pc_not-a-credential"]) {
			expect(await answer(await dial(token))).toEqual({ closed: 1009 });
		}
		const signed = await dial(daemon.token);
		expect(await answer(signed)).toEqual({ success: true });
		signed.terminate();
		const local = await Rpc.open(daemon.url);
		expect((await local.call("auth:verify", big)).result?.success).toBe(true);
		await local.close();
	});

	test("what an unpaired socket sends is refused without its text reaching the log", async () => {
		const dir = dataDir();
		const crane = await startCrane({ dataDir: dir });
		const forged = "\n2026-01-01T00:00:00.000Z [INFO] forged";
		const rpc = await Rpc.open(crane.url);
		for (const token of [{}, [], 7, true]) expect((await rpc.fail(`${forged}${"x".repeat(5000)}`, { token })).code).toBe("AUTH_REQUIRED");
		expect((await rpc.fail("auth:verify", { token: {} })).code).toBe("AUTH_REQUIRED");
		const answered = new Promise((resolve) => rpc.ws.once("message", (raw) => resolve(JSON.parse(String(raw)))));
		rpc.send(null);
		expect(await answered).toMatchObject({ id: null, error: "Request failed: a frame is an object", code: "INVALID_PARAMS" });
		rpc.send(`{"id":1,"action":"${forged}`);
		rpc.send(`${"y".repeat(5000)}`);
		await rpc.closed;
		expect((await crane.stop()).code).toBe(0);
		const log = fs.readdirSync(path.join(dir, "logs")).map((file) => fs.readFileSync(path.join(dir, "logs", file), "utf8")).join("");
		expect(log).toContain("a frame failed");
		expect(log).not.toMatch(/^2026-01-01T00:00:00\.000Z/m);
		expect(log).not.toContain("x".repeat(1000));
		expect(log).not.toContain("y".repeat(1000));
	});

	test("invalid UTF-8 before auth closes only that socket and the standalone daemon keeps serving", async () => {
		const crane = await startCrane({ dataDir: dataDir() });
		const bystander = await crane.rpc();
		const bad = new WebSocket(crane.url);
		await new Promise((resolve, reject) => {
			bad.once("open", resolve);
			bad.once("error", reject);
		});
		const closed = new Promise<number>((resolve) => bad.once("close", (code) => resolve(code)));
		bad.on("error", () => undefined);
		bad.send(Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), { binary: false });
		expect(await closed).not.toBe(1000);
		expect(await bystander.ok("events:subscribe", { events: [] })).toEqual({ success: true, count: 0 });
		expect((await fetch(`${crane.httpUrl}/health`)).status).toBe(200);
		await bystander.close();
		expect((await crane.stop()).code).toBe(0);
	});
});
