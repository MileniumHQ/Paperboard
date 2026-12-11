import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ConnectionPool } from "../../src/main/communication/papercrane/ConnectionPool";
import { ComputerSetupJob, type ComputerSetupDeps } from "../../src/main/computerSetup/setup";
import { openSsh } from "../../src/main/computerSetup/ssh";
import { readTlsCert } from "daemon/security/tlsIdentity";
import { PAPERCRANE_VERSION } from "daemon/system/discovery";
import { certFingerprint } from "daemon/security/pinnedTls";
import type { ComputerSetupState } from "../../src/shared/shellContract";
import { craneBinary, startCrane, type CraneProcess } from "testkit/crane";
import { dataDir, listTree, restoreEnv, tempDir } from "testkit/fs";
import { FIXTURE_PUBLIC_KEY, serve, sha256, signCrane } from "testkit/release";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";
import { closeServers, PASSWORD, startServer, USER, type TestServer } from "../app/sshServer";

setDefaultTimeout(TEST_TIMEOUT_MS);

// The computer being set up is an in-process SSH server that runs each
// command with sh in a home folder of its own, with a PATH that has the
// papercrane the test puts there. This computer's side is a real pool.
describe("setting a computer up over SSH", () => {
	let appDir: string | undefined;
	let releaseKey: string | undefined;
	const cranes: CraneProcess[] = [];
	const pools: ConnectionPool[] = [];
	beforeAll(() => {
		appDir = process.env.PAPERBOARD_DIR;
		releaseKey = process.env.PAPERBOARD_RELEASE_PUBLIC_KEY;
		process.env.PAPERBOARD_DIR = dataDir();
		process.env.PAPERBOARD_RELEASE_PUBLIC_KEY = FIXTURE_PUBLIC_KEY;
	});
	afterAll(() => {
		restoreEnv("PAPERBOARD_DIR", appDir);
		restoreEnv("PAPERBOARD_RELEASE_PUBLIC_KEY", releaseKey);
	});
	afterEach(async () => {
		for (const pool of pools.splice(0)) pool.dispose();
		for (const crane of cranes.splice(0)) await crane.stop();
		await closeServers();
	});

	// the computer: its home, a bin folder on its PATH, and its daemon's data
	const computer = () => {
		const home = tempDir("pb-ssh-home-");
		const bin = path.join(home, "bin");
		fs.mkdirSync(bin);
		const data = dataDir();
		return { home, bin, data, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, PAPERBOARD_DIR: data } };
	};

	// a port nothing listens on: no server was picked there
	const NOBODY = 1;
	let running: ComputerSetupJob | null = null;
	// `port` is the server picked in the wizard; nothing answers on NOBODY
	const run = async (server: TestServer, port: number, deps: Partial<ComputerSetupDeps> = {}, again?: ConnectionPool) => {
		// this computer starts with nothing paired, unless it sets up again
		if (!again) process.env.PAPERBOARD_DIR = dataDir();
		const pool = again ?? new ConnectionPool();
		if (!again) pools.push(pool);
		const sshDir = path.join(tempDir("pb-ssh-local-"), ".ssh");
		const states: ComputerSetupState[] = [];
		const job = new ComputerSetupJob("job", "127.0.0.1", port, {
			version: PAPERCRANE_VERSION,
			openSsh: (o) => openSsh({ ...o, port: server.port, sshDir, localUser: USER, agent: null }),
			defaultUsername: () => USER,
			craneIndex: async () => {
				throw new Error("this test publishes no releases");
			},
			probe: async (host, port) => (await pool.probe(host, port)).reachable,
			pair: async (host, port, code, expect, mayAdd) => ({ id: (await pool.pairComputer(host, port, code, expect, mayAdd)).id }),
			tempDir: () => tempDir(),
			changed: (state) => {
				states.push(state);
				// keys don't sign in here: the password is typed once asked
				if (state.signIn) queueMicrotask(() => job.signIn(USER, PASSWORD));
			},
			...deps,
		});
		running = job;
		await job.run();
		return { pool, states, sshDir, result: job.current().result };
	};

	// Inventory: Security — over SSH, pairing pins the certificate the computer's server names, and the password is kept nowhere.
	test("a computer running Paperboard Server pairs pinned to the certificate it names over SSH, and the password is saved nowhere", async () => {
		const box = computer();
		fs.symlinkSync(await craneBinary(), path.join(box.bin, "papercrane"));
		const crane = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		cranes.push(crane);
		const server = await startServer({ env: box.env });

		const { pool, states, sshDir, result } = await run(server, crane.port);
		expect(result).toEqual({ paired: { id: expect.any(String) } });
		// asked once, after the keys were refused
		expect(states.filter((s) => s.signIn).length).toBe(1);
		expect(states.at(-1)!.steps.map((s) => [s.id, s.status])).toEqual([["connect", "success"], ["signIn", "success"], ["check", "success"], ["install", "success"], ["pair", "success"]]);
		const paired = pool.listComputers().find((c) => c.id === (result as { paired: { id: string } }).paired.id)!;
		await waitFor("the paired computer to connect", () => pool.listComputers().find((c) => c.id === paired.id)?.status.connected);
		const stored = JSON.parse(fs.readFileSync(path.join(process.env.PAPERBOARD_DIR!, "local", "paired_computers.json"), "utf8")) as { computers: Array<{ id: string; cert?: string }> };
		const record = stored.computers.find((c) => c.id === paired.id)!;
		expect(certFingerprint(record.cert!)).toBe(certFingerprint(readTlsCert(path.join(box.data, "local"))!));
		for (const dir of [process.env.PAPERBOARD_DIR!, sshDir, box.home, box.data]) {
			for (const file of listTree(dir)) {
				const full = path.join(dir, file);
				if (fs.statSync(full).isFile()) expect(fs.readFileSync(full).includes(PASSWORD)).toBe(false);
			}
		}
	});

	// Inventory: Security — pairing a computer again replaces its pairing and gives the old token back.
	test("setting up a computer paired before keeps one entry, under its id, and leaves it one token", async () => {
		const box = computer();
		fs.symlinkSync(await craneBinary(), path.join(box.bin, "papercrane"));
		const crane = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		cranes.push(crane);
		const server = await startServer({ env: box.env });
		const tokens = () => (JSON.parse(fs.readFileSync(path.join(box.data, "local", "authorized_tokens.json"), "utf8")) as unknown[]).length;

		const first = await run(server, crane.port);
		const id = (first.result as { paired: { id: string } }).paired.id;
		await waitFor("the paired computer to connect", () => first.pool.listComputers().find((c) => c.id === id)?.status.connected);
		const issued = tokens();
		// the same pool sets it up again, as a second Add Computer would
		const again = await run(server, crane.port, {}, first.pool);
		expect(again.result).toEqual({ paired: { id } });
		expect(first.pool.listComputers().filter((c) => c.id !== "local").map((c) => c.id)).toEqual([id]);
		await waitFor("the old token to be given back", () => tokens() === issued);
		await waitFor("the computer to connect on the new token", () => first.pool.listComputers().find((c) => c.id === id)?.status.connected);
	});

	// Inventory: Security — a setup that stops after opening pairing leaves no code open on the computer.
	test("a setup that stops once pairing is open closes pairing on the computer", async () => {
		const box = computer();
		fs.symlinkSync(await craneBinary(), path.join(box.bin, "papercrane"));
		const crane = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		cranes.push(crane);
		const server = await startServer({ env: box.env });
		const rpc = await crane.rpc();
		try {
			const { result } = await run(server, crane.port, {
				pair: async () => {
					expect(((await rpc.ok("system:pairing-status", {})) as { active: boolean }).active).toBe(true);
					throw new Error("the pairing went wrong");
				},
			});
			expect(result).toEqual({ failed: "the pairing went wrong" });
			await waitFor("pairing to close on the computer", async () => !((await rpc.ok("system:pairing-status", {})) as { active: boolean }).active);
		} finally {
			await rpc.close();
		}
	});

	test("a setup left while it pairs adds no other computers, and doesn't wait for an answer", async () => {
		const box = computer();
		fs.symlinkSync(await craneBinary(), path.join(box.bin, "papercrane"));
		const crane = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		cranes.push(crane);
		const server = await startServer({ env: box.env });
		let answer: boolean | undefined;
		await run(server, crane.port, {
			pair: async (_host, _port, _code, _expect, mayAdd) => {
				running!.cancel();
				answer = await mayAdd(["Another"]);
				throw new Error("nothing was added");
			},
		});
		expect(answer).toBe(false);
	});

	// Inventory: Security — over SSH only the server the account runs is paired, never another one picked on the same computer.
	test("a server picked on another port than the one the account runs is paired by its code, and nothing is set up", async () => {
		const box = computer();
		fs.symlinkSync(await craneBinary(), path.join(box.bin, "papercrane"));
		const own = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		// another server on the same computer: another account's, or the desktop app's
		const other = await startCrane({ dataDir: dataDir(), host: "0.0.0.0" });
		cranes.push(own, other);
		const server = await startServer({ env: box.env });
		let paired = false;

		const { pool, result } = await run(server, other.port, {
			pair: async () => {
				paired = true;
				throw new Error("pairing was opened");
			},
		});
		expect(result).toEqual({ useCode: expect.stringContaining(`port ${other.port}`) });
		expect(paired).toBe(false);
		expect(pool.listComputers().filter((c) => c.id !== "local")).toEqual([]);
	});

	// whatever setup found, an older server's update included, pairing names the port it opens on
	test("a server that opens pairing on another port than the one picked never gets the code", async () => {
		const box = computer();
		const own = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		const other = await startCrane({ dataDir: dataDir(), host: "0.0.0.0" });
		cranes.push(own, other);
		const named = certFingerprint(readTlsCert(path.join(box.data, "local"))!);
		// it says it runs on the picked port, then opens pairing on its own
		fs.writeFileSync(path.join(box.bin, "papercrane"), `#!/bin/sh
case "$1" in
  --version) echo "${PAPERCRANE_VERSION}" ;;
  status) echo '{"running":true,"listen":{"port":${other.port}}}' ;;
  pair) echo '{"code":"123456","listen":{"host":"0.0.0.0","port":${own.port}},"fingerprint":"${named}"}'; sleep 30 ;;
esac
`, { mode: 0o755 });
		const server = await startServer({ env: box.env });
		let paired = false;

		const { result } = await run(server, other.port, {
			pair: async () => {
				paired = true;
				throw new Error("the code was sent");
			},
		});
		expect(result).toEqual({ useCode: expect.stringContaining(`port ${other.port}`) });
		expect(paired).toBe(false);
	});

	// Inventory: Security — an address answering with a certificate other than the one named over SSH never gets the code.
	test("a server answering with another certificate than the one named over SSH is refused before the code is sent", async () => {
		const box = computer();
		const real = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		const impostor = await startCrane({ dataDir: dataDir(), host: "0.0.0.0" });
		cranes.push(real, impostor);
		const named = certFingerprint(readTlsCert(path.join(box.data, "local"))!);
		// a papercrane that names the real certificate but the impostor's port
		fs.writeFileSync(path.join(box.bin, "papercrane"), `#!/bin/sh
case "$1" in
  --version) echo "${PAPERCRANE_VERSION}" ;;
  status) echo '{"running":true,"listen":{"port":${real.port}}}' ;;
  pair) echo '{"code":"123456","listen":{"host":"0.0.0.0","port":${impostor.port}},"fingerprint":"${named}"}'; sleep 30 ;;
esac
`, { mode: 0o755 });
		const server = await startServer({ env: box.env });

		// no server was picked on its port: the certificate is what refuses it
		const { pool, result } = await run(server, NOBODY);
		expect(result).toEqual({ failed: expect.stringContaining("answered with a certificate other than the one") });
		expect(pool.listComputers().filter((c) => c.id !== "local")).toEqual([]);
	});

	test("signed in as root, the server is installed as a system service running as root, and lingering is left alone", async () => {
		const box = computer();
		const calls = path.join(box.home, "calls");
		fs.writeFileSync(path.join(box.bin, "id"), `#!/bin/sh\n[ "$1" = "-u" ] && echo 0 || echo root\n`, { mode: 0o755 });
		fs.writeFileSync(path.join(box.bin, "loginctl"), `#!/bin/sh\necho "loginctl $*" >> "${calls}"\n`, { mode: 0o755 });
		// installed but stopped: setup starts it, and pairing is where this one ends
		fs.writeFileSync(path.join(box.bin, "papercrane"), `#!/bin/sh
case "$1" in
  --version) echo "${PAPERCRANE_VERSION}" ;;
  status) exit 3 ;;
  install-service) echo "papercrane $*" >> "${calls}" ;;
  pair) echo "no pairing here" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
		const server = await startServer({ env: box.env });
		const { result } = await run(server, NOBODY);
		expect(result).toEqual({ failed: expect.stringContaining("no pairing here") });
		expect(fs.readFileSync(calls, "utf8")).toBe("papercrane install-service --system --run-as root\n");
	});

	// the release is checked here, before a byte of it goes to the computer
	const target = `${process.platform === "darwin" ? "macos" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
	const release = (binary: Buffer) => {
		const dir = tempDir();
		fs.writeFileSync(path.join(dir, `papercrane-${target}`), binary, { mode: 0o755 });
		const archive = path.join(dir, "crane.tar.gz");
		const tar = spawnSync("tar", ["-czf", archive, "-C", dir, `papercrane-${target}`]);
		if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
		return fs.readFileSync(archive);
	};

	// Inventory: Security — a server release not signed by the release key is never copied to the computer.
	test("a release without Paperboard's signature is refused before anything is copied, and a signed one arrives byte for byte", async () => {
		const box = computer();
		const server = await startServer({ env: box.env });
		// it can't run as a service here: install-service says so, and setup stops there
		const binary = Buffer.from("#!/bin/sh\necho 'no service manager here' >&2\nexit 1\n");
		const archive = release(binary);
		const web = serve({ "/crane.tar.gz": archive });
		const index = (key: "fixture" | "other") => async () => ({
			entries: { [target]: { version: "9.9.9", sha256: sha256(archive), signature: signCrane("9.9.9", sha256(archive), key), downloadUrl: `${web.url}/crane.tar.gz` } },
			downloadUrl: () => `${web.url}/crane.tar.gz`,
		});
		try {
			const unsigned = await run(server, NOBODY, { craneIndex: index("other"), probe: async () => false });
			expect(unsigned.result).toEqual({ failed: expect.stringContaining("isn't signed by Paperboard's release key") });
			expect(web.hits).toEqual([]);
			expect(fs.existsSync(path.join(box.home, ".local", "bin"))).toBe(false);

			const signed = await run(server, NOBODY, { craneIndex: index("fixture"), probe: async () => false });
			expect(signed.result).toEqual({ failed: expect.stringContaining("no service manager here") });
			const installed = path.join(box.home, ".local", "bin", "papercrane");
			expect(fs.readFileSync(installed).equals(binary)).toBe(true);
			expect(fs.statSync(installed).mode & 0o777).toBe(0o755);
			expect(fs.existsSync(`${installed}.part`)).toBe(false);
		} finally {
			await web.close();
		}
	});
	// Inventory: Updates — a setup stopped halfway (this release's file in place, the older server still running) is finished by the next one.
	test("a current server file with an older server still running from before is updated too", async () => {
		const box = computer();
		const calls = path.join(box.home, "calls");
		fs.writeFileSync(path.join(box.bin, "loginctl"), `#!/bin/sh\necho yes\n`, { mode: 0o755 });
		// this Paperboard is 1.5.0; the running server says the compiled crane's own version, which is older
		const current = "1.5.0";
		const started = path.join(box.home, "started");
		const wrapper = (note: string) => `#!/bin/sh
case "$1" in
  --version) echo "${current}" ;;
  install-service) echo "${note} $*" >> "${calls}"; until [ -e "${started}" ]; do sleep 0.1; done ;;
  *) exec "${craneFile}" "$@" ;;
esac
`;
		const craneFile = await craneBinary();
		fs.writeFileSync(path.join(box.bin, "papercrane"), wrapper("found"), { mode: 0o755 });
		const binary = Buffer.from(wrapper("updated"));
		const archive = release(binary);
		const web = serve({ "/crane.tar.gz": archive });
		const old = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		cranes.push(old);
		let oldStoppedFirst = false;
		const service = waitFor("the service to be installed", () => fs.existsSync(calls), { timeoutMs: 60_000 }).then(async () => {
			oldStoppedFirst = old.proc.exitCode !== null || old.proc.signalCode !== null;
			cranes.push(await startCrane({ dataDir: box.data, host: "0.0.0.0", port: old.port }));
			fs.writeFileSync(started, "");
		});
		const server = await startServer({ env: box.env });
		try {
			const { states, result } = await run(server, old.port, {
				version: current,
				craneIndex: async () => ({
					entries: { [target]: { version: current, sha256: sha256(archive), signature: signCrane(current, sha256(archive)), downloadUrl: `${web.url}/crane.tar.gz` } },
					downloadUrl: () => `${web.url}/crane.tar.gz`,
				}),
			});
			expect(result).toEqual({ paired: { id: expect.any(String) } });
			const steps = Object.fromEntries(states.at(-1)!.steps.map((step) => [step.id, step.label]));
			expect(steps.check).toBe(`Found Paperboard Server ${PAPERCRANE_VERSION}, an older version`);
			expect(steps.install).toBe("Updated Paperboard Server");
			await service;
			expect(oldStoppedFirst).toBe(true);
			expect(fs.readFileSync(calls, "utf8")).toBe("updated install-service\n");
		} finally {
			await web.close();
		}
	});

	// Inventory: Updates — an earlier beta's server found over SSH is updated by the setup, not refused, and its file runs the update.
	test("an older Paperboard Server is updated to this one's release, started again, and then pairs", async () => {
		const box = computer();
		const calls = path.join(box.home, "calls");
		// lingering is on: nothing on this computer is changed for it
		fs.writeFileSync(path.join(box.bin, "loginctl"), `#!/bin/sh\necho yes\n`, { mode: 0o755 });
		// an earlier beta's papercrane, running: it can't pair with this Paperboard
		fs.writeFileSync(path.join(box.bin, "papercrane"), `#!/bin/sh
case "$1" in
  --version) echo "0.4.0" ;;
  status) echo '{"running":true}' ;;
  pair) echo "error: unknown option '--json'" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
		// this release: its service start is noted, and returns once the test has started the server it would run
		const started = path.join(box.home, "started");
		const binary = Buffer.from(`#!/bin/sh
case "$1" in
  --version) echo "${PAPERCRANE_VERSION}" ;;
  install-service) echo "updated $*" >> "${calls}"; until [ -e "${started}" ]; do sleep 0.1; done ;;
  *) exec "${await craneBinary()}" "$@" ;;
esac
`);
		const archive = release(binary);
		const web = serve({ "/crane.tar.gz": archive });
		// the older server, running for this computer's data
		const old = await startCrane({ dataDir: box.data, host: "0.0.0.0" });
		cranes.push(old);
		let oldStoppedFirst = false;
		// the service install starts this release's server, once the older one has stopped
		const service = waitFor("the service to be installed", () => fs.existsSync(calls), { timeoutMs: 60_000 }).then(async () => {
			oldStoppedFirst = old.proc.exitCode !== null || old.proc.signalCode !== null;
			cranes.push(await startCrane({ dataDir: box.data, host: "0.0.0.0", port: old.port }));
			fs.writeFileSync(started, "");
		});
		const server = await startServer({ env: box.env });
		try {
			const { states, result } = await run(server, old.port, {
				craneIndex: async () => ({
					entries: { [target]: { version: PAPERCRANE_VERSION, sha256: sha256(archive), signature: signCrane(PAPERCRANE_VERSION, sha256(archive)), downloadUrl: `${web.url}/crane.tar.gz` } },
					downloadUrl: () => `${web.url}/crane.tar.gz`,
				}),
			});
			expect(result).toEqual({ paired: { id: expect.any(String) } });
			const steps = Object.fromEntries(states.at(-1)!.steps.map((step) => [step.id, step.label]));
			expect(steps.check).toBe("Found Paperboard Server 0.4.0, an older version");
			expect(steps.install).toBe("Updated Paperboard Server");
			expect(fs.readFileSync(path.join(box.home, ".local", "bin", "papercrane")).equals(binary)).toBe(true);
			// the older one, first on its PATH, now runs this release
			expect(fs.realpathSync(path.join(box.bin, "papercrane"))).toBe(fs.realpathSync(path.join(box.home, ".local", "bin", "papercrane")));
			await service;
			expect(oldStoppedFirst).toBe(true);
			expect(fs.readFileSync(calls, "utf8")).toBe("updated install-service\n");
		} finally {
			await web.close();
		}
	});
});
