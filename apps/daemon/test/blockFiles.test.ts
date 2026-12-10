// The files blocks hand on (src/server/blockFiles.ts): kept by the daemon of
// the computer that made them, sent and read over HTTP, brought to another
// paired computer when a call hands one to a panel there, and gone after a
// crash, never left on disk.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { computerId, printOf } from "../src/peers/computerLine";
import { readTlsCert } from "../src/security/tlsIdentity";
import { killWorkloads, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { pairWith } from "testkit/pairing";
import { installPanelFiles, PAPERAPI, serviceCall, serviceSource } from "testkit/panels";
import { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS * 2);

const PANEL = "test.files";
const PING = "{ ping: async () => 'pong' }";
// past one WebSocket message (20 MB), so only HTTP could carry it
const BIG = 24 * 1024 * 1024 + 7;

const kept = (crane: CraneProcess) => fs.readdirSync(path.join(crane.dataDir, "local", "block-files"));
const idOf = (crane: CraneProcess) => computerId(printOf(readTlsCert(path.join(crane.dataDir, "local"))!));

/** A file a panel's blocks make and read: a big one, and the size and digest of one it's handed. */
const filesService = serviceSource({
	calls: PING,
	extra: `import { createHash } from "node:crypto";
import { blockFile, blockFileStream, blocksApi, releaseBlockFiles } from ${JSON.stringify(PAPERAPI)};
const BIG = ${BIG};
const digest = async (file) => {
	const hash = createHash("sha256");
	let size = 0;
	for await (const chunk of await blockFileStream(file)) {
		size += chunk.length;
		hash.update(chunk);
	}
	return size + ":" + hash.digest("hex");
};
// a stream of known bytes, made as it's read, never held whole
const bigStream = () => {
	let sent = 0;
	return new ReadableStream({
		pull(out) {
			if (sent >= BIG) return out.close();
			const chunk = new Uint8Array(Math.min(1 << 20, BIG - sent));
			for (let i = 0; i < chunk.length; i++) chunk[i] = (sent + i) % 251;
			sent += chunk.length;
			out.enqueue(chunk);
		},
	});
};`,
	options: `onInit: () => blocksApi.panel(${JSON.stringify(PANEL)}).register({
		values: [{ id: "big", name: "Big", type: "file", read: () => blockFile("world.zip", "application/zip", bigStream()) }],
		commands: [
			{ id: "measure", name: "Measure", inputs: { file: { type: "file", name: "File" } }, output: "text", outputName: "Size", run: ({ file }) => digest(file) },
			{
				id: "cross",
				name: "Cross",
				inputs: { computer: { type: "text", name: "Computer" } },
				output: "any",
				outputName: "Measured",
				run: async ({ computer }) => {
					const file = await blocksApi.read(${JSON.stringify(PANEL)}, "big", {}, { computer });
					try {
						return { file, measured: await blocksApi.run(${JSON.stringify(PANEL)}, "measure", { file }) };
					} finally {
						await releaseBlockFiles([file]);
					}
				},
			},
		],
	}),`,
});

/** What the big file's size and digest are. */
async function bigDigest(): Promise<string> {
	const hash = new Bun.CryptoHasher("sha256");
	for (let sent = 0; sent < BIG; ) {
		const chunk = new Uint8Array(Math.min(1 << 20, BIG - sent));
		for (let i = 0; i < chunk.length; i++) chunk[i] = (sent + i) % 251;
		sent += chunk.length;
		hash.update(chunk);
	}
	return `${BIG}:${hash.digest("hex")}`;
}

describe("a block's file", () => {
	const cranes: CraneProcess[] = [];
	const sockets: Rpc[] = [];
	afterEach(async () => {
		for (const socket of sockets.splice(0)) await socket.close();
		for (const crane of cranes.splice(0)) {
			await crane.stop();
			await killWorkloads(crane.dataDir);
		}
	});

	const crane = async (dir: string, host?: string) => {
		const started = await startCrane({ dataDir: dir, ...(host ? { host } : {}) });
		cranes.push(started);
		return started;
	};
	const rpc = async (of: CraneProcess) => {
		const socket = await of.rpc();
		sockets.push(socket);
		return socket;
	};
	const ready = async (of: CraneProcess) => {
		const socket = await rpc(of);
		await waitFor(`${PANEL}'s service`, async () => !(await socket.call("blocks:call", serviceCall(PANEL, "ping"))).error);
		return socket;
	};

	test("is sent and read over HTTP by whoever signs in, and one an ended daemon left is gone when the next starts", async () => {
		const dir = dataDir();
		const first = await crane(dir);
		const send = (body: BodyInit, token = first.token) =>
			fetch(`${first.httpUrl}/block-files?name=notes.txt&type=text%2Fplain`, { method: "POST", body, headers: { Authorization: `Bearer ${token}` } });
		expect((await send("hi", "pcp_nobody")).status).toBe(401);
		expect((await fetch(`${first.httpUrl}/block-files?name=a&type=nope`, { method: "POST", body: "x", headers: { Authorization: `Bearer ${first.token}` } })).status).toBe(400);
		const answer = await send("what was written");
		expect(answer.status).toBe(201);
		const file = (await answer.json()) as { ref: string; computer: string; size: number };
		expect(file).toMatchObject({ name: "notes.txt", type: "text/plain", size: 16 });
		const read = (of: CraneProcess, computer = file.computer) => fetch(`${of.httpUrl}/block-files/${encodeURIComponent(computer)}/${file.ref}`, { headers: { Authorization: `Bearer ${of.token}` } });
		expect(await (await read(first)).text()).toBe("what was written");
		expect((await fetch(`${first.httpUrl}/block-files/${file.computer}/${file.ref}`)).status).toBe(401);
		expect(await (await read(first, "c-0000000000000000")).text()).toContain("kept by another computer");
		expect(kept(first)).toEqual([file.ref]);

		// the daemon is gone at once, as in a crash: its file is left on disk
		first.proc.kill("SIGKILL");
		await first.exited;
		cranes.splice(cranes.indexOf(first), 1);
		expect(fs.readdirSync(path.join(dir, "local", "block-files"))).toEqual([file.ref]);
		const next = await crane(dir);
		expect(kept(next)).toEqual([]);
		const again = await read(next);
		expect(again.status).toBe(404);
		expect(await again.text()).toContain("no longer kept");
	});

	test("is handed from a panel on one paired computer to a panel on another, bigger than a message, and nothing is left kept", async () => {
		const nearDir = dataDir();
		const farDir = dataDir();
		await installPanelFiles(nearDir, { id: PANEL, service: filesService });
		await installPanelFiles(farDir, { id: PANEL, service: filesService });
		const near = await crane(nearDir, "0.0.0.0");
		const far = await crane(farDir, "0.0.0.0");
		await pair(near, far);
		const here = await ready(near);
		await ready(far);

		const answer = await here.ok("blocks:call", { panelId: PANEL, entry: "command.cross", request: { inputs: { computer: idOf(far) } } }, TEST_TIMEOUT_MS);
		const { file, measured } = answer.result as { file: { computer: string; size: number }; measured: string };
		// it was made there, and read here whole
		expect(file).toMatchObject({ computer: idOf(far), size: BIG });
		expect(measured).toBe(await bigDigest());
		// the copy brought here went when the call ended, and letting go of it there deleted it there
		expect(kept(near)).toEqual([]);
		await waitFor("the file to be deleted on the computer that made it", () => kept(far).length === 0);
	});

	/** Pairs `far` into `near`'s computers the way the app does, and waits until both know it. */
	async function pair(near: CraneProcess, far: CraneProcess): Promise<void> {
		const here = await rpc(near);
		const there = await rpc(far);
		const { code } = await there.ok("system:pairing-start");
		const invitation = await here.ok("peer:invite");
		const pairer = await Rpc.open(far.url);
		sockets.push(pairer);
		await pairWith((action, params) => pairer.ok(action, params), code, "test");
		const joined = await pairer.ok("peer:join", { from: invitation.cert, lines: invitation.lines });
		await pairer.ok("auth:revoke-self");
		await here.ok("peer:keep", { answer: joined, cert: readTlsCert(path.join(far.dataDir, "local"))!, host: "127.0.0.1", port: far.port });
		await waitFor("the two to know each other", async () => (await here.ok("peer:list")).peers.some((p: { state: string }) => p.state === "paired"));
	}
});
