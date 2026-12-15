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
			return Response.json(approve ? { status: "approved", sessionToken: "session", sessionId: "s-1", expiresAt: Date.now() + 60_000 } : { status: "pending" });
		});
		cloud.set("/v1/account", account());
		const { made, pushed } = manager(cloud);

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
		const { made } = manager(cloud, { requestTimeoutMs: 100 });
		await expect(made.startSignIn()).rejects.toThrow(t("account.errors.offline"));
	});
});

describe("Desktop Cloud computer link", () => {
	function fakeDaemon(linkStatus: number) {
		const daemon = serve();
		servers.push(daemon);
		const linkBodies: Record<string, unknown>[] = [];
		daemon.set("/cloud/status", { identityPublicKey: "id-key", localComputerId: "c-1", accountId: null, meshId: null });
		daemon.set("/cloud/link/challenge", { challenge: "local-challenge" });
		daemon.set("/cloud/link", async (req: Request) => {
			linkBodies.push((await req.json()) as Record<string, unknown>);
			return linkStatus === 200 ? Response.json({ ok: true }) : Response.json({ error: "Missing or expired link challenge" }, { status: linkStatus });
		});
		return { daemon, linkBodies };
	}

	const assertion: WebAuthnAssertionPayload = {
		id: "pk-1",
		rawId: "pk-1",
		type: "public-key",
		response: { clientDataJSON: "", authenticatorData: "", signature: "" },
	};

	async function link(computers: CloudAccountState["computers"], linkStatus: number) {
		const cloud = fakeCloud();
		const deleted: string[] = [];
		cloud.set("/v1/account", account({ computers }));
		cloud.set("/v1/computers/link", { computerId: "c-1", daemonToken: "daemon-token" });
		cloud.set("/v1/computers/c-1", (req: Request) => {
			deleted.push(req.method);
			return new Response(null, { status: 204 });
		});
		const { daemon, linkBodies } = fakeDaemon(linkStatus);
		const dir = dataDir();
		signedIn(dir, cloud);
		const signed: string[] = [];
		const { made } = manager(cloud, {
			sessionDir: () => dir,
			appOriginOverride: "https://app.example.test",
			localDaemon: async () => ({ port: daemon.port, token: "host-token", name: "Desk" }),
			approveLink: async (appOrigin, challenge) => {
				signed.push(`${appOrigin} ${challenge}`);
				return assertion;
			},
		});
		const result = made.linkLocalMesh();
		return { result, deleted, linkBodies, signed };
	}

	test("the computer pins the app origin its passkey signed at", async () => {
		const { result, linkBodies, signed, deleted } = await link([], 200);
		await result;
		expect(signed).toEqual(["https://app.example.test local-challenge"]);
		expect(linkBodies[0]).toMatchObject({ computerId: "c-1", appOrigin: "https://app.example.test", daemonToken: "daemon-token" });
		expect(deleted).toEqual([]);
	});

	test("a new computer the daemon refuses to pin is taken back off the account", async () => {
		const { result, deleted } = await link([], 400);
		await expect(result).rejects.toThrow("Missing or expired link challenge");
		expect(deleted).toEqual(["DELETE"]);
	});

	test("a computer the account already had keeps its Cloud link when relinking fails", async () => {
		const { result, deleted } = await link([{ id: "c-1" } as CloudAccountState["computers"][number]], 400);
		await expect(result).rejects.toThrow("Missing or expired link challenge");
		expect(deleted).toEqual([]);
	});
});
