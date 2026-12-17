import { afterEach, describe, expect, jest, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { PaperCraneAuth, MAX_PAIRING_FAILURES } from "../src/security/auth";
import { proveCode } from "../src/security/pairingCode";
import { mdnsHostName } from "../src/server/hostname";
import { HANDSHAKE_TIMEOUT_MS } from "../src/server/wsFrames";
import { dataDir } from "testkit/fs";
import { request, startDaemon, stopDaemon } from "testkit/inproc";
import { installPanelFiles, serviceSource } from "testkit/panels";
import { pairWith } from "testkit/pairing";
import { Rpc } from "testkit/rpc";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

afterEach(stopDaemon);

const call = (rpc: Rpc) => (action: string, params: object) => rpc.ok(action as any, params as any);
// the same, on the token store itself
function direct(auth: PaperCraneAuth) {
	let proof: Awaited<ReturnType<PaperCraneAuth["beginPairing"]>>;
	return async (action: string, params: any) => {
		if (action === "auth:pair-begin") return (proof = await auth.beginPairing(params.request, ""));
		if ("error" in proof) throw new Error(proof.error);
		return auth.pair(proof, params.finish, params.clientName);
	};
}

const storeFile = (dir: string) => path.join(dir, "local", "authorized_tokens.json");
const storedTokens = (dir: string): string[] => JSON.parse(fs.readFileSync(storeFile(dir), "utf8")).map((e: any) => e.token);

// Tokens persist and revocation is exact.
describe("tokens persist and revocation is exact", () => {
	test("panel, host and unknown tokens resolve to their claims, and survive a reload with revocations", () => {
		const dir = path.join(dataDir(), "local");
		const auth = new PaperCraneAuth(false, dir);
		auth.injectToken("host-token-1", "host");
		const a = auth.issuePanelToken("test.a");
		const b = auth.issuePanelToken("test.b");
		expect(auth.resolveToken(a)?.panelId).toBe("test.a");
		expect(auth.resolveToken("host-token-1")?.panelId).toBeUndefined();
		expect(auth.resolveToken("pcp_unknown")).toBeNull();
		auth.revokeToken(b);
		auth.dispose();

		const reloaded = new PaperCraneAuth(false, dir);
		expect(reloaded.resolveToken(a)?.panelId).toBe("test.a");
		expect(reloaded.resolveToken("host-token-1")).not.toBeNull();
		expect(reloaded.resolveToken(b)).toBeNull();
		reloaded.dispose();
	});

	test("uninstalling a panel revokes only its tokens, closes its sockets and its next token is new", async () => {
		const dir = dataDir();
		await installPanelFiles(dir, { id: "test.gone" });
		const daemon = await startDaemon({ dataDir: dir });
		const host = await daemon.rpc();
		const goneToken = (await host.ok("auth:panel-token", { panelId: "test.gone" })).token;
		const keptToken = (await host.ok("auth:panel-token", { panelId: "test.kept" })).token;
		const serviceToken = daemon.instance.auth.issuePanelToken("test.gone");
		const gone = await Rpc.authed(daemon.url, goneToken);
		const kept = await Rpc.authed(daemon.url, keptToken);

		await host.ok("panel:uninstall", { panelId: "test.gone" });
		expect((await gone.closed).code).toBe(4401);
		expect(daemon.instance.auth.resolveToken(goneToken)).toBeNull();
		expect(daemon.instance.auth.resolveToken(serviceToken)).toBeNull();
		expect(await kept.ok("events:subscribe", { events: [] })).toEqual({ success: true, count: 0 });
		const reissued = daemon.instance.auth.issuePanelToken("test.gone");
		expect(reissued).not.toBe(serviceToken);
		await kept.close();
		await host.close();
	});

	test("a panel whose data could not be deleted is off the shared list too, so it isn't brought back", async () => {
		const dir = dataDir();
		await installPanelFiles(dir, { id: "test.gone" });
		const shared = path.join(dir, "local", "shared.json");
		fs.mkdirSync(path.dirname(shared), { recursive: true });
		fs.writeFileSync(shared, JSON.stringify({ lines: [{ key: "panel/test.gone", value: { version: "1.0.0" }, by: "x", count: 1, life: 1 }] }));
		const daemon = await startDaemon({ dataDir: dir });
		daemon.instance.engine.onPanelDataDeleted(() => { throw new Error("the disk is full"); });
		const host = await daemon.rpc();
		expect((await host.fail("panel:uninstall", { panelId: "test.gone", deleteData: true })).error).toContain("the disk is full");
		const { lines } = JSON.parse(fs.readFileSync(shared, "utf8"));
		expect(lines.find((line: { key: string }) => line.key === "panel/test.gone")).toMatchObject({ gone: true });
		expect(fs.existsSync(path.join(dir, "panels", "test.gone"))).toBe(false);
		await host.close();
	});

	test("revoking a token ends DAV Basic sessions minted from it", async () => {
		const daemon = await startDaemon();
		const host = await daemon.rpc();
		const paired = daemon.instance.auth;
		paired.startPairing();
		const pairer = await Rpc.open(daemon.url);
		const pairToken = (await pairWith(call(pairer), paired.getPairingCode()!)).token as string;
		const minted = await request(daemon.instance.localPort, { method: "POST", path: "/dav/session", headers: { Authorization: `Bearer ${pairToken}` } });
		expect(minted.status).toBe(200);
		const { user, pass } = JSON.parse(minted.body.toString());
		const basic = { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` };
		expect((await request(daemon.instance.localPort, { method: "PROPFIND", path: "/dav/", headers: { ...basic, Depth: "0" } })).status).toBe(207);

		expect(await pairer.ok("auth:revoke-self")).toEqual({ revoked: true });
		expect((await request(daemon.instance.localPort, { method: "PROPFIND", path: "/dav/", headers: { ...basic, Depth: "0" } })).status).toBe(401);
		await host.close();
	});

	test("a host revoking itself kills every panel and relay token it minted, after persisting", async () => {
		const daemon = await startDaemon();
		const auth = daemon.instance.auth;
		auth.startPairing();
		const pairer = await Rpc.open(daemon.url);
		const pairToken = (await pairWith(call(pairer), auth.getPairingCode()!)).token as string;
		const panelToken = (await pairer.ok("auth:panel-token", { panelId: "test.minted" })).token as string;
		const relayToken = (await pairer.ok("auth:panel-token", { panelId: "test.minted", relayTo: "remote-1" })).token as string;
		expect(relayToken.startsWith("pcr_")).toBe(true);
		const panelSocket = await Rpc.authed(daemon.url, panelToken);
		// the daemon's own credential for the panel is not the host's to revoke
		const own = auth.issuePanelToken("test.minted");

		await pairer.ok("auth:revoke-self");
		// persisted by the time the reply arrived
		const stored = storedTokens(daemon.dataDir);
		expect(stored).not.toContain(pairToken);
		expect(stored).not.toContain(panelToken);
		expect(stored).not.toContain(relayToken);
		expect(stored).toContain(own);
		expect((await panelSocket.closed).code).toBe(4401);
		expect((await (await Rpc.open(daemon.url)).call("auth:verify", { token: relayToken })).code).toBe("AUTH_REQUIRED");
	});
});

// Signing in tells the host what the computer is, and tells no panel.
describe("verify answers the computer's identity to the host only", () => {
	test("a host credential's verify carries the identity and the .local name; a panel's and a refused one's carry none", async () => {
		const daemon = await startDaemon();
		const host = await Rpc.open(daemon.url);
		const facts = await host.ok("auth:verify", { token: daemon.token });
		expect(facts).toMatchObject({ success: true, os: expect.any(String), hostname: expect.any(String), arch: process.arch });
		expect(facts.mdnsName).toBe(mdnsHostName() ?? undefined);
		const panelToken = (await host.ok("auth:panel-token", { panelId: "test.identity" })).token as string;

		const panel = await Rpc.open(daemon.url);
		const panelAnswer = await panel.ok("auth:verify", { token: panelToken });
		expect(panelAnswer).toEqual({ success: true });

		const stranger = await Rpc.open(daemon.url);
		const refused = await stranger.call("auth:verify", { token: "pc_wrong" });
		expect(refused.code).toBe("AUTH_REQUIRED");
		expect(refused.result ?? null).toBeNull();
		await Promise.all([host.close(), panel.close(), stranger.close()]);
	});
});

// A starting computer's own wait for the others isn't the caller's handshake.
describe("a held computer isn't refused for the daemon's own wait", () => {
	test("another computer's sign-in held past the handshake window is answered once the others are heard", async () => {
		const daemon = await startDaemon();
		const { auth } = daemon.instance;
		const peerToken = "pc_peer-held";
		auth.grant(peerToken, "Workstation");
		auth.holdPeers();
		const peer = await Rpc.open(daemon.url);
		const verified = peer.call("auth:verify", { token: peerToken }, HANDSHAKE_TIMEOUT_MS * 3);
		// quiet: the hold has to outlast the handshake window, whatever the socket does meanwhile
		await Bun.sleep(HANDSHAKE_TIMEOUT_MS + 1_000);
		auth.releasePeers();
		expect((await verified).result).toMatchObject({ success: true });
		expect(await peer.ok("events:subscribe", { events: [] })).toEqual({ success: true, count: 0 });
		await peer.close();
	});
});

// Panel credentials are minted by the host only, one per panel, never the master.
describe("panel credentials come from the host, one per panel", () => {
	test("issuePanelToken is stable per panel and does not use the pairing budget", async () => {
		const auth = new PaperCraneAuth(false, path.join(dataDir(), "local"));
		const first = auth.issuePanelToken("test.stable");
		expect(first.startsWith("pcp_")).toBe(true);
		expect(auth.issuePanelToken("test.stable")).toBe(first);
		for (let i = 0; i < 250; i++) auth.issuePanelToken(`test.many${i}`);
		auth.startPairing();
		expect(await pairWith(direct(auth), auth.getPairingCode()!)).toHaveProperty("token");
		auth.dispose();
	});

	test("a panel token cannot mint tokens, and a service gets only its scoped token", async () => {
		const dir = dataDir();
		const probe = path.join(dir, "env-probe.json");
		await installPanelFiles(dir, {
			id: "test.envprobe",
			service: serviceSource({
				extra: `import * as fs from "node:fs";
fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ panel: process.env.PAPERCRANE_PANEL_TOKEN ?? null, master: process.env.PAPERCRANE_TOKEN ?? null, id: process.env.PAPERBOARD_PANEL_ID }));`,
			}),
		});
		process.env.PAPERCRANE_TOKEN = "leaked-master";
		let daemon: Awaited<ReturnType<typeof startDaemon>>;
		try {
			daemon = await startDaemon({ dataDir: dir });
		} finally {
			delete process.env.PAPERCRANE_TOKEN;
		}
		const env = await waitFor("the service to report its env", () => fs.existsSync(probe) && JSON.parse(fs.readFileSync(probe, "utf8")));
		expect(env.master).toBeNull();
		expect(env.id).toBe("test.envprobe");
		expect(daemon.instance.auth.resolveToken(env.panel)?.panelId).toBe("test.envprobe");

		const panel = await daemon.panelRpc("test.envprobe");
		expect((await panel.fail("auth:panel-token", { panelId: "test.envprobe" })).code).toBe("FORBIDDEN");
		await panel.close();
	});
});

// Pairing is opt-in, constant-time, and penalised per peer.
describe("pairing is opt-in and penalised per peer", () => {
	test("a fresh daemon refuses pairing until it is started; a spaced code then yields a persisted pc_ token", async () => {
		const daemon = await startDaemon();
		const early = await Rpc.open(daemon.url);
		expect((await early.fail("auth:pair-begin", { request: "x" })).error).toContain("No pairing code is open");

		const code = daemon.instance.auth.startPairing();
		const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
		const pairer = await Rpc.open(daemon.url);
		const paired = await pairWith(call(pairer), spaced, "Laptop");
		const token = paired.token as string;
		expect(token.startsWith("pc_")).toBe(true);
		// the name it says it answers to, which the pairing app keeps only once its certificate answers there
		expect(paired.mdnsName).toBe(mdnsHostName() ?? undefined);
		expect(storedTokens(daemon.dataDir)).toContain(token);
		await early.close();
		await pairer.close();
	});

	test("pairing refuses and locks the same way in Spanish, and says so in Spanish", async () => {
		const daemon = await startDaemon();
		await (await daemon.rpc()).ok("system:language", { language: "es-419" });
		try {
			const code = daemon.instance.auth.startPairing();
			const wrong = code === "111111" ? "222222" : "111111";
			const attacker = await Rpc.open(daemon.url, { localAddress: "127.0.0.2" });
			const guess = await proveCode(wrong);
			const begun = await attacker.ok("auth:pair-begin", { request: guess.request });
			expect((await attacker.fail("auth:pair", { finish: begun.response })).error).toContain("Ese código no coincide");
			const retry = await Rpc.open(daemon.url, { localAddress: "127.0.0.2" });
			expect((await retry.fail("auth:pair-begin", { request: (await proveCode(code)).request })).error).toContain("La vinculación está bloqueada");
			const user = await Rpc.open(daemon.url, { localAddress: "127.0.0.3" });
			expect((await pairWith(call(user), code)).token).toMatch(/^pc_/);
			for (const s of [attacker, retry, user]) await s.close();
		} finally {
			setLanguage("en");
		}
	});

	test("a wrong code locks only that address, even when it claims another peerAddress", async () => {
		const daemon = await startDaemon();
		const code = daemon.instance.auth.startPairing();
		const wrong = code === "111111" ? "222222" : "111111";
		const attacker = await Rpc.open(daemon.url, { localAddress: "127.0.0.2" });
		const guess = await proveCode(wrong);
		const begun = await attacker.ok("auth:pair-begin", { request: guess.request });
		expect(begun.waitSeconds).toBe(5);
		expect(guess.finish(begun.response, "")).toBeNull();
		expect((await attacker.fail("auth:pair", { finish: begun.response })).error).toContain("didn't match");
		// an answer is good for one try
		expect((await attacker.fail("auth:pair", { finish: begun.response })).error).toContain("begins with");
		// the right code from the locked address is refused while it is locked
		const retry = await Rpc.open(daemon.url, { localAddress: "127.0.0.2" });
		expect((await retry.fail("auth:pair-begin", { request: (await proveCode(code)).request, peerAddress: "127.0.0.9" })).error).toContain("Pairing is locked");
		// another address is not blocked
		const user = await Rpc.open(daemon.url, { localAddress: "127.0.0.3" });
		expect((await pairWith(call(user), code)).token).toMatch(/^pc_/);
		for (const s of [attacker, retry, user]) await s.close();
	});

	test("lockouts escalate, IPv6 /64 and mapped IPv4 share a penalty, and the global budget ends the session", async () => {
		let now = 1_000_000;
		const auth = new PaperCraneAuth(false, path.join(dataDir(), "local"), () => now);
		const code = auth.startPairing();
		const { request } = await proveCode(code === "111111" ? "222222" : "111111");
		const begin = async (peer: string) => (await auth.beginPairing(request, "", peer)) as { waitSeconds?: number; error?: string };

		expect((await begin("10.0.0.1")).waitSeconds).toBe(5);
		now += 5_001;
		expect((await begin("10.0.0.1")).waitSeconds).toBe(5);
		now += 5_001;
		expect((await begin("10.0.0.1")).waitSeconds).toBe(30);

		await begin("2001:db8:1:2::1");
		expect((await begin("2001:db8:1:2:ffff::9")).error).toContain("Pairing is locked");
		await begin("::ffff:192.0.2.7");
		expect((await begin("192.0.2.7")).error).toContain("Pairing is locked");
		expect(auth.isLocked("192.0.2.8").locked).toBe(false);

		// spread misses over many addresses until the session budget runs out
		let failures = 5;
		for (let host = 1; failures < MAX_PAIRING_FAILURES; host++) {
			for (let i = 0; i < 9 && failures < MAX_PAIRING_FAILURES; i++) {
				now += 31_000;
				await begin(`10.1.${host}.1`);
				failures++;
			}
		}
		expect((await begin("10.9.9.8")).error).toContain("Pairing has ended");
		expect(auth.isPairingActive()).toBe(false);
		expect((await begin("10.9.9.9")).error).toContain("No pairing code is open");
		auth.dispose();
	});

	// Inventory: Security — what a code let in ends at its time, with every token it minted, restarted or not.
	test("a code's token is taken back at its end with what it minted, and what it minted isn't let in after a restart", async () => {
		jest.useFakeTimers();
		try {
			const dir = path.join(dataDir(), "local");
			let now = Date.now();
			const auth = new PaperCraneAuth(false, dir, () => now);
			auth.startPairing();
			const { token } = await pairWith(direct(auth), auth.getPairingCode()!, "laptop");
			const panel = auth.issuePanelToken("test.minted", token);
			const revoked: string[] = [];
			auth.on("revoked", (entry) => revoked.push(entry.token));

			// a daemon that ended before its end: what it saved lets nobody in once it's past
			const restarted = new PaperCraneAuth(false, dir, () => now + 10 * 60_000 + 1);
			expect(restarted.matchToken(token)).toBeNull();
			expect(restarted.matchToken(panel)).toBeNull();
			expect(restarted.getAuthorizedClients()).toEqual([]);
			restarted.dispose();

			// one that runs: no code was shown through Peers, and its own clock ends it
			now += 10 * 60_000 + 1;
			jest.advanceTimersByTime(10 * 60_000 + 1);
			expect(revoked.sort()).toEqual([panel, token].sort());
			expect(auth.hasPairedClients()).toBe(false);
			auth.dispose();
		} finally {
			jest.useRealTimers();
		}
	});

	// Inventory: Security — someone between two computers can't use the code they are paired with.
	test("a proof made for another certificate, or for a code that no longer shows, lets nobody in", async () => {
		let now = 1_000_000;
		const auth = new PaperCraneAuth(false, path.join(dataDir(), "local"), () => now);
		const code = auth.startPairing();
		// relayed by someone who shows a certificate of their own
		const relayed = await proveCode(code);
		const answer = await auth.beginPairing(relayed.request, "AA:AA", "10.0.0.1");
		if ("error" in answer) throw new Error(answer.error);
		expect(relayed.finish(answer.response, "BB:BB")).toBeNull();

		now += 5_001;
		const late = await proveCode(code);
		const proof = await auth.beginPairing(late.request, "AA:AA", "10.0.0.1");
		if ("error" in proof) throw new Error(proof.error);
		const finish = late.finish(proof.response, "AA:AA");
		expect(finish).not.toBeNull();
		auth.startPairing();
		expect(auth.pair(proof, finish)).toEqual({ error: expect.stringContaining("No pairing code is open") });
		expect(auth.hasPairedClients()).toBe(false);

		// what isn't a proof at all is a guess too
		expect(await auth.beginPairing("nonsense", "AA:AA", "10.0.0.2")).toHaveProperty("error");
		expect(auth.isLocked("10.0.0.2").locked).toBe(true);
		auth.dispose();
	});
});
