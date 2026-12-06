// A crane update stops the daemon for its service manager to start the new
// binary only when that manager starts it again after a failure and leaves
// its workloads running: a daemon that stopped for nothing would stay down,
// and one whose manager stops the rest of its unit takes the game servers.
import { describe, expect, test } from "bun:test";
import { restartsOnFailure, type ServiceFacts } from "../src/system/serviceManager";

const INVOCATION = "2b6316ea365644bdbd47d18e07eae4c4";
const PID = 4242;

// systemctl show over the loaded services, as systemd prints it
const shown = (units: Array<{ invocation: string; restart: string; pid: number; killMode?: string }>) =>
	units.map((u) => `InvocationID=${u.invocation}\nRestart=${u.restart}\nMainPID=${u.pid}\nKillMode=${u.killMode ?? "process"}\n`).join("\n");

function linux(env: NodeJS.ProcessEnv, output: string, asked: string[][] = []): ServiceFacts {
	return {
		platform: "linux",
		env,
		pid: PID,
		systemctl: async (args) => {
			asked.push(args);
			return output;
		},
		launchctl: async () => {
			throw new Error("no launchctl on Linux");
		},
		uid: 501,
	};
}

describe("whether a service manager starts the daemon again", () => {
	test("a systemd unit whose main process is the daemon and that restarts on failure does, asked of the user manager for a user service", async () => {
		const others = { invocation: "0ce29222898848c2a356e3d27cba65e7", restart: "no", pid: 17 };
		for (const restart of ["on-failure", "always"]) {
			const asked: string[][] = [];
			const output = shown([others, { invocation: INVOCATION, restart, pid: PID }]);
			expect(await restartsOnFailure(linux({ INVOCATION_ID: INVOCATION, MANAGERPID: "765" }, output, asked))).toBe(true);
			expect(asked[0]?.[0]).toBe("--user");
			expect(await restartsOnFailure(linux({ INVOCATION_ID: INVOCATION }, output, asked))).toBe(true);
			expect(asked[1]?.[0]).toBe("show");
		}
	});

	test("a unit that doesn't restart on failure (systemd-run's default), or whose main process is another (a terminal a service runs), doesn't", async () => {
		const env = { INVOCATION_ID: INVOCATION };
		for (const restart of ["no", "on-success", "on-abnormal"]) {
			expect(await restartsOnFailure(linux(env, shown([{ invocation: INVOCATION, restart, pid: PID }])))).toBe(false);
		}
		expect(await restartsOnFailure(linux(env, shown([{ invocation: INVOCATION, restart: "on-failure", pid: 1759 }])))).toBe(false);
		expect(await restartsOnFailure(linux(env, shown([{ invocation: "0ce29222898848c2a356e3d27cba65e7", restart: "on-failure", pid: PID }])))).toBe(false);
	});

	test("a unit that would stop its workloads with the daemon (systemd's default KillMode) doesn't", async () => {
		const env = { INVOCATION_ID: INVOCATION };
		for (const killMode of ["control-group", "mixed"]) {
			expect(await restartsOnFailure(linux(env, shown([{ invocation: INVOCATION, restart: "on-failure", pid: PID, killMode }])))).toBe(false);
		}
	});

	test("a daemon systemd doesn't run isn't asked about, and a systemctl that fails is the update's failure", async () => {
		const asked: string[][] = [];
		expect(await restartsOnFailure(linux({}, "", asked))).toBe(false);
		expect(asked).toEqual([]);
		const failing: ServiceFacts = { ...linux({ INVOCATION_ID: INVOCATION }, ""), systemctl: async () => { throw new Error("Failed to connect to bus"); } };
		await expect(restartsOnFailure(failing)).rejects.toThrow("Failed to connect to bus");
	});

	test("launchd runs install-service's jobs as dev.paperboard.<name>; a daemon started from a terminal or another app isn't one", async () => {
		// launchctl print, for the jobs each domain has
		const mac = (env: NodeJS.ProcessEnv, jobs: Record<string, number>, asked: string[] = []): ServiceFacts => ({
			platform: "darwin",
			env,
			pid: PID,
			uid: 501,
			systemctl: async () => {
				throw new Error("no systemctl on macOS");
			},
			launchctl: async (target) => {
				asked.push(target);
				return target in jobs ? `${target} = {\n\tstate = running\n\tpid = ${jobs[target]}\n}\n` : null;
			},
		});
		const label = { XPC_SERVICE_NAME: "dev.paperboard.papercrane" };
		expect(await restartsOnFailure(mac(label, { "system/dev.paperboard.papercrane": PID }))).toBe(true);
		const asked: string[] = [];
		expect(await restartsOnFailure(mac(label, { "gui/501/dev.paperboard.papercrane": PID }, asked))).toBe(true);
		expect(asked).toEqual(["system/dev.paperboard.papercrane", "gui/501/dev.paperboard.papercrane"]);
		// a terminal the job started inherits its name, but isn't the job's process
		expect(await restartsOnFailure(mac(label, { "gui/501/dev.paperboard.papercrane": 17 }))).toBe(false);
		expect(await restartsOnFailure(mac(label, {}))).toBe(false);
		for (const name of [undefined, "0", "application.com.apple.Terminal.1234"]) {
			expect(await restartsOnFailure(mac({ XPC_SERVICE_NAME: name }, { [`gui/501/${name}`]: PID }))).toBe(false);
		}
	});
});
