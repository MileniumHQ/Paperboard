import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { CloudAccountState, WebAuthnAssertionPayload } from "@mileniumhq/paperapi/cloud";
import { DesktopCloudManager, type DesktopCloudDeps } from "../../src/main/communication/cloud";
import { t } from "../../src/shared/lang";
import { dataDir } from "testkit/fs";
import { serve, type LoopbackServer } from "testkit/release";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

const servers: LoopbackServer[] = [];
const managers: DesktopCloudManager[] = [];
afterEach(async () => {
	for (const manager of managers.splice(0)) manager.dispose();
	for (const server of servers.splice(0)) await server.close();
});

function account(overrides: Partial<CloudAccountState> = {}): CloudAccountState {
	return {
		account: { id: "acct-1", email: "pxlkt@example.com", emailVerified: true, createdAt: 1 },
		session: { id: "s-1", kind: "desktop", name: "Desktop", createdAt: 1, lastSeenAt: 1, current: true },
		canManagePasskeys: false,
		canChangeEmail: false,
		passkeys: [{ id: "pk-1", name: "Laptop", publicKeyCose: "cose", algorithm: -7, createdAt: 1, lastUsedAt: null }],
		sessions: [],
		computers: [],
		subscription: { planId: "free", status: "active", revision: 1 },
		billingHistory: [],
		mcpGrants: [],
		plans: [],
		...overrides,
	} as unknown as CloudAccountState;
}

function fakeCloud(): LoopbackServer {
	const server = serve();
	servers.push(server);
	return server;
}

function manager(cloud: LoopbackServer, deps: Partial<DesktopCloudDeps> = {}) {
	const pushed: (CloudAccountState | null)[] = [];
	const dir = dataDir();
	const made = new DesktopCloudManager({
		sessionDir: () => dir,
		openExternal: async () => {
			// quiet: the test approves the sign-in from the fake Cloud, not a browser
		},
		originOverride: cloud.url,
		onStateChanged: (state) => pushed.push(state),
		pollIntervalMs: 20,
		...deps,
	});
	managers.push(made);
	return { made, pushed };
}

function signedIn(dir: string, cloud: LoopbackServer): void {
	fs.writeFileSync(
		path.join(dir, "cloud_session.json"),
		JSON.stringify({ version: 1, origin: cloud.url, sessionToken: "session", sessionId: "s-1", expiresAt: Date.now() + 60_000 }),
	);
}

function fakeDaemon(linkStatus = 200) {
	const daemon = serve();
	servers.push(daemon);
	const linkBodies: Record<string, unknown>[] = [];
	daemon.set("/cloud/status", { linked: false, identityPublicKey: "id-key", localComputerId: "c-1", computerId: null, accountId: null, meshId: null });
	daemon.set("/cloud/link/challenge", { challenge: "local-challenge", daemonTokenHash: "token-hash" });
	daemon.set("/cloud/link", async (req: Request) => {
		linkBodies.push((await req.json()) as Record<string, unknown>);
		return linkStatus === 200 ? Response.json({ ok: true }) : Response.json({ error: "Missing or expired link challenge" }, { status: linkStatus });
	});
	return { daemon, linkBodies, local: async () => ({ port: daemon.port, token: "host-token", name: "Desk" }) };
}

const assertion: WebAuthnAssertionPayload = {
	id: "pk-1",
	rawId: "pk-1",
	type: "public-key",
	response: { clientDataJSON: "", authenticatorData: "", signature: "" },
};

describe("Desktop Cloud sign-in", () => {
	test("only main polls Cloud, and an approved sign-in stays approved for the window that reads it late", async () => {
		const cloud = fakeCloud();
		let polls = 0;
		let approve = false;
		cloud.set("/v1/auth/device/start", {
			approvalId: "ap-1",
			pollToken: "poll",
			userCode: "ABCD-1234",
			verificationUrl: `${cloud.url}/approve`,
			expiresAt: Date.now() + 60_000,
		});
		cloud.set("/v1/auth/device/poll", (req: Request) => {
			polls += 1;
			if (req.headers.get("x-poll-token") !== "poll") return Response.json({ error: "bad_token" }, { status: 403 });
			return Response.json(approve ? { status: "approved", sessionToken: "session", sessionId: "s-1", expiresAt: Date.now() + 60_000, linkProof: { assertion, nonce: "nonce" } } : { status: "pending" });
		});
		cloud.set("/v1/account", account());
		cloud.set("/v1/computers/link", { computerId: "c-1" });
		const { local } = fakeDaemon();
		const { made, pushed } = manager(cloud, { localDaemon: local });

		await made.startSignIn();
		await waitFor("main to poll", () => polls > 0);
		const before = polls;
		// the window's own reads never reach Cloud
		for (let i = 0; i < 5; i++) expect(made.pollSignIn("ap-1")).toEqual({ status: "pending" });
		expect(polls - before).toBeLessThanOrEqual(1);

		approve = true;
		await waitFor("the sign-in to be approved", () => made.pollSignIn("ap-1").status === "approved");
		await waitFor("the account to be pushed", () => pushed.length > 0);
		expect(pushed.at(-1)?.account.id).toBe("acct-1");
		const done = polls;
		await new Promise((resolve) => setTimeout(resolve, 100)); // quiet: proves polling stopped, nothing to wait on
		expect(polls).toBe(done);
		expect(made.pollSignIn("ap-1")).toEqual({ status: "approved" });
		expect(made.pollSignIn("unknown")).toEqual({ status: "expired" });
	});

	test("a Cloud request that hangs fails as offline instead of waiting forever", async () => {
		const cloud = fakeCloud();
		cloud.set("/v1/auth/device/start", () => new Promise<Response>(() => {
			// quiet: never answers
		}));
		const { local } = fakeDaemon();
		const { made } = manager(cloud, { requestTimeoutMs: 100, localDaemon: local });
		await expect(made.startSignIn()).rejects.toThrow(t("account.errors.offline"));
	});
});

describe("Signing in links the computer", () => {
	async function signIn(computers: CloudAccountState["computers"], linkStatus: number, signed: WebAuthnAssertionPayload | null = assertion, linkedMeanwhile = false) {
		const cloud = fakeCloud();
		const deleted: string[] = [];
		const started: Record<string, unknown>[] = [];
		const listed: Record<string, unknown>[] = [];
		cloud.set("/v1/auth/device/start", async (req: Request) => {
			started.push((await req.json()) as Record<string, unknown>);
			return Response.json({ approvalId: "ap-1", pollToken: "poll", userCode: "ABCD-1234", verificationUrl: `${cloud.url}/approve`, expiresAt: Date.now() + 60_000 });
		});
		cloud.set("/v1/auth/device/poll", { status: "approved", sessionToken: "session", sessionId: "s-1", expiresAt: Date.now() + 60_000, ...(signed && { linkProof: { assertion: signed, nonce: "nonce" } }) });
		cloud.set("/v1/account", account({ computers }));
		cloud.set("/v1/computers/link", async (req: Request) => {
			listed.push((await req.json()) as Record<string, unknown>);
			return Response.json({ computerId: "c-1" });
		});
		cloud.set("/v1/computers/c-1", (req: Request) => {
			deleted.push(`${req.method} ${new URL(req.url).search}`);
			return new Response(null, { status: 204 });
		});
		const { daemon, linkBodies, local } = fakeDaemon(linkStatus);
		// a paired computer linked this one while its own link failed
		if (linkedMeanwhile) daemon.set("/cloud/link", () => {
			daemon.set("/cloud/status", { linked: true, identityPublicKey: "id-key", localComputerId: "c-1", computerId: "c-1", accountId: "acct-1", meshId: "m" });
			return Response.json({ error: "Link challenge superseded or expired" }, { status: 400 });
		});
		const { made } = manager(cloud, { appOriginOverride: "https://app.example.test", localDaemon: local });
		await made.startSignIn();
		await waitFor("the sign-in to end", () => made.pollSignIn("ap-1").status !== "pending");
		return { result: made.pollSignIn("ap-1"), started, deleted, linkBodies, listed };
	}

	test("the approval carries the computer's challenge, and its signature pins the passkey at the app origin", async () => {
		const { result, started, linkBodies, deleted, listed } = await signIn([], 200);
		expect(result).toEqual({ status: "approved" });
		expect(started[0]).toMatchObject({ kind: "desktop", linkChallenge: "local-challenge" });
		// Cloud gets only the hash of the token the computer holds, and hands none back
		expect(listed[0]).toMatchObject({ computerId: "c-1", daemonTokenHash: "token-hash" });
		expect(linkBodies[0]).toMatchObject({ computerId: "c-1", appOrigin: "https://app.example.test", assertion, approvalNonce: "nonce", passkey: { id: "pk-1" } });
		expect(linkBodies[0]).not.toHaveProperty("daemonToken");
		expect(deleted).toEqual([]);
	});

	test("a new computer a paired computer linked meanwhile stays on the account", async () => {
		const { result, deleted } = await signIn([], 400, assertion, true);
		expect(result).toEqual({ status: "approved" });
		expect(deleted).toEqual([]);
	});

	test("a new computer the daemon refuses to pin is taken back off the account, and the sign-in says why", async () => {
		const { result, deleted } = await signIn([], 400);
		expect(result.status).toBe("approved");
		expect(result.linkError).toContain("Missing or expired link challenge");
		// taken back as unfinished, not unlinked by hand, so its paired computers can still link it
		expect(deleted).toEqual(["DELETE ?unfinished=1"]);
	});

	test("a computer the account already had keeps its Cloud link when relinking fails", async () => {
		const { result, deleted } = await signIn([{ id: "c-1" } as CloudAccountState["computers"][number]], 400);
		expect(result.linkError).toContain("Missing or expired link challenge");
		expect(deleted).toEqual([]);
	});

	test("an approval without the passkey's signature signs in but links nothing", async () => {
		const { result, linkBodies } = await signIn([], 200, null);
		expect(result).toEqual({ status: "approved", linkError: t("account.errors.linkNotSigned") });
		expect(linkBodies).toEqual([]);
	});
});
