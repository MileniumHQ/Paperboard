// A panel's service calling a block on another paired computer: the call goes
// through this computer's daemon, which carries it to the other one over the
// pairing (wsTunnels.ts), and its answer and progress back.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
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

const PANEL = "test.relay";
const OTHER = "test.stranger";
// how often a link to another computer is checked (wsTunnels.ts)
const TUNNEL_HEARTBEAT_MS = 15_000;
const PING = "{ ping: async () => 'pong' }";

// the computer that is called: a block that says how far it is and waits to be let go, one only its
// own panel may call, and one whose service ends while it runs
const called = serviceSource({
	calls: PING,
	extra: `import { blocksApi } from ${JSON.stringify(PAPERAPI)};
let letGo: (() => void) | null = null;`,
	options: `onInit: () => blocksApi.panel(${JSON.stringify(PANEL)}).register({ commands: [
		{ id: "work", name: "Work", output: "text", outputName: "Answer", run: async (_inputs, ctx) => {
			ctx.progress(0.5);
			await new Promise<void>((resolve) => (letGo = resolve));
			return "done there";
		} },
		{ id: "let-go", name: "Let Go", run: () => { letGo?.(); } },
		{ id: "own", name: "Own", output: "text", outputName: "Answer", internal: true, run: () => "its own panel" },
		{ id: "vanish", name: "Vanish", run: async (_inputs, ctx) => {
			ctx.progress(0.25);
			setTimeout(() => process.exit(1), 300);
			await new Promise(() => undefined);
		} },
	] }),`,
});

// the computer that calls: a block that runs the other computer's, and what progress it heard
const caller = (panelId: string) =>
	serviceSource({
		calls: PING,
		extra: `import { blocksApi } from ${JSON.stringify(PAPERAPI)};
const heard: number[] = [];`,
		options: `onInit: () => blocksApi.panel(${JSON.stringify(panelId)}).register({
		commands: [{ id: "here", name: "Here", output: "text", outputName: "Answer", run: () => "done here" }, {
			id: "relay", name: "Relay", output: "text", outputName: "Answer",
			inputs: { computer: { type: "text", name: "Computer" }, command: { type: "text", name: "Command" }, panel: { type: "text", name: "Panel" } },
			run: async ({ computer, command, panel }) => {
				heard.length = 0;
				const answer = await blocksApi.run(panel, command, {}, { computer, onProgress: (done) => heard.push(done) });
				return String(answer);
			},
		}],
		values: [{ id: "heard", name: "Heard", type: "list<number>", read: () => [...heard] }],
	}),`,
	});

const idOf = (crane: CraneProcess) => computerId(printOf(readTlsCert(path.join(crane.dataDir, "local"))!));

describe("a block on another paired computer", () => {
	const cranes: CraneProcess[] = [];
	const sockets: Rpc[] = [];
	afterEach(async () => {
		for (const socket of sockets.splice(0)) await socket.close();
		for (const crane of cranes.splice(0)) {
			await crane.stop();
			await killWorkloads(crane.dataDir);
		}
	});

	const crane = async (dir: string) => {
		const started = await startCrane({ dataDir: dir, host: "0.0.0.0" });
		cranes.push(started);
		return started;
	};
	const rpc = async (of: CraneProcess) => {
		const socket = await of.rpc();
		sockets.push(socket);
		return socket;
	};

	/** Pairs `far` into `near`'s computers the way the app does, and waits until both know it. */
	async function pair(near: CraneProcess, far: CraneProcess): Promise<void> {
		const here = await rpc(near);
		const there = await rpc(far);
		const { code } = await there.ok("system:pairing-start");
		const invitation = await here.ok("peer:invite");
		const pairer = await Rpc.open(far.url);
		sockets.push(pairer);
		await pairWith((action, params) => pairer.ok(action, params), code, "test");
		const answer = await pairer.ok("peer:join", { from: invitation.cert, lines: invitation.lines });
		await pairer.ok("auth:revoke-self");
		await here.ok("peer:keep", { answer, cert: readTlsCert(path.join(far.dataDir, "local"))!, host: "127.0.0.1", port: far.port });
		await waitFor("the two to know each other", async () => (await here.ok("peer:list")).peers.some((p: { state: string }) => p.state === "paired"));
	}

	async function two() {
		const nearDir = dataDir();
		const farDir = dataDir();
		await installPanelFiles(nearDir, { id: PANEL, service: caller(PANEL) });
		await installPanelFiles(nearDir, { id: OTHER, service: caller(OTHER) });
		await installPanelFiles(farDir, { id: PANEL, service: called });
		const near = await crane(nearDir);
		const far = await crane(farDir);
		await pair(near, far);
		const here = await rpc(near);
		const there = await rpc(far);
		for (const [socket, panelId] of [[here, PANEL], [here, OTHER], [there, PANEL]] as const) {
			await waitFor(`${panelId}'s service`, async () => !(await socket.call("blocks:call", serviceCall(panelId, "ping"))).error);
		}
		const relay = (command: string, computer = idOf(far), panelId = PANEL, panel = PANEL) =>
			here.call("blocks:call", { panelId, entry: "command.relay", request: { inputs: { computer, command, panel } } }, TEST_TIMEOUT_MS);
		const heard = async () => (await here.ok("blocks:call", { panelId: PANEL, entry: "value.heard", request: { inputs: {} } })).result as number[];
		return { near, far, here, there, relay, heard };
	}

	test("runs there, as its panel, for as long as it takes, telling how far it is, and answers", async () => {
		const { there, relay, heard } = await two();
		const answer = relay("work");
		await waitFor("its progress", async () => (await heard()).includes(0.5));
		// past the link's heartbeat: nothing ends a call that is still running
		await Bun.sleep(TUNNEL_HEARTBEAT_MS + 1_000); // quiet: what is waited for is that nothing happens, for longer than the heartbeat
		await there.ok("blocks:call", { panelId: PANEL, entry: "command.let-go", request: { inputs: {} } });
		expect(await answer).toMatchObject({ result: { result: "done there" } });
		expect(await heard()).toEqual([0.5]);

		// the panel is still itself there: its own block answers it, and no other panel
		expect((await relay("own")).result).toEqual({ result: "its own panel" });
		expect((await relay("own", undefined, OTHER)).error).toContain("internal");
	});

	test("its own computer, named, runs it here", async () => {
		const { near, relay } = await two();
		expect((await relay("here", idOf(near))).result).toEqual({ result: "done here" });
	});

	test("fails for a panel that computer doesn't have or doesn't run, when the panel's service there ends, when that computer is suddenly gone, and for one that isn't paired", async () => {
		const { far, there, relay, heard } = await two();
		// a panel that computer doesn't have is said by its name, not as "this computer"
		const { computers } = await there.ok("computers:list");
		expect((await relay("work", undefined, PANEL, "test.missing")).error).toContain(`test.missing isn't on ${computers[0].name}`);
		// and one it has but doesn't run
		await there.ok("panel:setEnabled", { panelId: PANEL, enabled: false, stop: true });
		expect((await relay("work")).error).toContain(`${PANEL} is disabled on ${computers[0].name}`);
		await there.ok("panel:setEnabled", { panelId: PANEL, enabled: true });
		await waitFor(`${PANEL}'s service there to start again`, async () => !(await there.call("blocks:call", serviceCall(PANEL, "ping"))).error);
		expect((await relay("vanish")).error).toContain("disconnected");
		await waitFor(`${PANEL}'s service there to start again`, async () => !(await there.call("blocks:call", serviceCall(PANEL, "ping"))).error);

		const answer = relay("work");
		await waitFor("its progress", async () => (await heard()).includes(0.5));
		// gone at once, as a computer that loses power or its network: nothing is said on the way
		far.proc.kill("SIGKILL");
		await far.exited;
		expect((await answer).error).toContain("The other computer stopped answering");
		expect((await relay("work")).error).toContain("can't be reached");

		expect((await relay("work", "c-0000000000000000")).error).toContain("isn't paired with this one");
	});
});
