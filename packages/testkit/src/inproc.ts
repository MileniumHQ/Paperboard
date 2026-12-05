// The daemon in this test process: startPaperCraneServer() exactly as the
// desktop app embeds it, on a loopback port the OS picks, headless (no TUI,
// and stop() never exits the process), without mDNS.
//
// The daemon resolves its data directory from PAPERBOARD_DIR, so one in-process
// daemon runs at a time: start() points PAPERBOARD_DIR at the daemon's own
// data directory and stop() puts the previous value back. A test that needs
// two daemons at once runs the second as a compiled crane (crane.ts).
//
// In-process daemons cannot start supervised workloads: the test runner's own
// binary is not a crane. Workload tests use the compiled crane.
import * as http from "node:http";
import { startPaperCraneServer, type ServerInstance, type ServerOptions } from "daemon/index";
import { dataDir as makeDataDir, restoreEnv } from "testkit/fs";
import { Rpc } from "testkit/rpc";
import { within } from "testkit/wait";

export interface InProcessDaemon {
	instance: ServerInstance;
	dataDir: string;
	token: string;
	url: string;
	httpUrl: string;
	port: number;
	// host-authenticated RPC socket
	rpc(): Promise<Rpc>;
	// a socket authenticated as one panel (a host-minted pcp_ token)
	panelRpc(panelId: string): Promise<Rpc>;
	stop(): Promise<void>;
}

let current: InProcessDaemon | null = null;
/** a start that timed out, until it has ended and what it started is stopped */
let stalled: Promise<void> | null = null;
/** well under a test's own timeout (TEST_TIMEOUT_MS), so a stalled start is named */
const START_TIMEOUT_MS = 30_000;

export async function startDaemon(options: ServerOptions & { dataDir?: string } = {}): Promise<InProcessDaemon> {
	if (current) throw new Error("Another in-process daemon is still running; stop it first");
	if (stalled) throw new Error("An in-process daemon that didn't start in time is still starting");
	const dir = options.dataDir ?? makeDataDir();
	const previous = process.env.PAPERBOARD_DIR;
	process.env.PAPERBOARD_DIR = dir;
	let instance: ServerInstance;
	const starting = startPaperCraneServer({
		host: "127.0.0.1",
		port: 0,
		headless: true,
		advertise: false,
		...options,
	});
	let ended = false;
	void starting.then(() => (ended = true), () => (ended = true)); // quiet: only marks the start ended; its failure is awaited below
	try {
		// a start that stalls says so before the test's own timeout, which names no step
		instance = await within("the in-process daemon to start", starting, START_TIMEOUT_MS);
	} catch (err) {
		if (ended) {
			restoreEnv("PAPERBOARD_DIR", previous);
			throw err;
		}
		// one that finishes after all is stopped, so it doesn't outlive the test;
		// its data directory stays set, and no other starts, until then
		stalled = starting
			.then(
				async (late) => {
					const closed = new Promise<void>((resolve) => late.server.once("close", () => resolve()));
					late.stop();
					await within("the in-process daemon that started late to close", closed, 15_000);
				},
				() => undefined, // quiet: the timeout is what's thrown; a start that fails after it has nothing left to stop
			)
			.catch((stopErr) => console.error("[testkit] an in-process daemon that started late didn't stop:", stopErr)) // quiet: no test is left to fail
			.finally(() => {
				stalled = null;
				restoreEnv("PAPERBOARD_DIR", previous);
			});
		throw err;
	}
	const token = options.noAuth ? "" : String(instance.auth.getAuthorizedClients().find((c) => c.clientName === "host")?.token ?? "");
	if (!options.noAuth && !token) throw new Error("The daemon has no host token");
	const url = `ws://127.0.0.1:${instance.localPort}`;
	const daemon: InProcessDaemon = {
		instance,
		dataDir: dir,
		token,
		url,
		httpUrl: `http://127.0.0.1:${instance.localPort}`,
		port: instance.port,
		rpc: () => Rpc.authed(url, token),
		panelRpc: async (panelId: string) => Rpc.authed(url, instance.auth.issuePanelToken(panelId)),
		stop: async () => {
			if (current !== daemon) return;
			const closed = new Promise<void>((resolve) => instance.server.once("close", () => resolve()));
			instance.stop();
			await within("the in-process daemon to close", closed, 15_000);
			current = null;
			restoreEnv("PAPERBOARD_DIR", previous);
		},
	};
	current = daemon;
	return daemon;
}

// Stops whichever in-process daemon is running (for afterEach).
export async function stopDaemon(): Promise<void> {
	await current?.stop();
}

export interface HttpAnswer {
	status: number;
	headers: http.IncomingHttpHeaders;
	body: Buffer;
}

// A raw HTTP request: the Host header and path go on the wire exactly as
// given (fetch would normalise both).
export function request(
	port: number,
	options: { method?: string; path: string; headers?: Record<string, string>; body?: Buffer | string; host?: string },
): Promise<HttpAnswer> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port,
				method: options.method ?? "GET",
				path: options.path,
				headers: {
					Host: options.host ?? `127.0.0.1:${port}`,
					// framed explicitly: Node sends a DELETE body without framing otherwise
					...(options.body !== undefined ? { "Content-Length": String(Buffer.byteLength(options.body)) } : {}),
					...(options.headers ?? {}),
				},
				setHost: false,
				agent: false,
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
				res.on("error", reject);
			},
		);
		req.on("error", reject);
		if (options.body !== undefined) req.write(options.body);
		req.end();
	});
}
