import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { base64UrlEncode, type CloudAccountState } from "@mileniumhq/paperapi/cloud";
import { approveDevice, PendingLink, readApprovalFragment, untrusted, verifyLinkAnswer } from "@mileniumhq/paperapi/cloud/trust";
import { DesktopCloudManager, type DesktopCloudDeps } from "../../src/main/communication/cloud";
import { cloudErrorMessage } from "../../src/shared/cloudErrors";
import { t } from "../../src/shared/lang";
import { dataDir } from "testkit/fs";
import { expectTrustUnchanged, installPasskeys, lies, lyingCloud, VirtualPasskey } from "testkit/lyingCloud";
import { TEST_TIMEOUT_MS, waitFor } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);
const appOrigin = "https://app.example.test";
const rp = { rpId: "app.example.test", origins: [appOrigin] };
const fill = (n: number, length = 32) => base64UrlEncode(new Uint8Array(length).fill(n));
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(deps: Partial<DesktopCloudDeps> = {}) {
	const dir = dataDir();
	const file = path.join(dir, "cloud_session.json");
	const expiresAt = Date.now() + 600_000;
	const sessionId = fill(2);
	const account: CloudAccountState = {
		account: { id: fill(1), email: "p@example.org", emailVerified: true, createdAt: 1 },
		session: { id: sessionId, kind: "desktop", name: "Desktop", createdAt: 1, lastSeenAt: 1, current: true, expiresAt, passkeyId: null },
		canManagePasskeys: false, canChangeEmail: false, passkeys: [], sessions: [], computers: [], meshes: [],
		subscription: { planId: null, status: "none", revision: 1, currentPeriodEnd: null, cancelAtPeriodEnd: false, pendingPlanId: null, billingIssue: null, hasPaymentMethod: false, paymentSummary: null },
		billingHistory: [], mcpGrants: [], plans: [],
	};
	const meshId = fill(3);
	const pending = await PendingLink.create({ meshId, cloudOrigin: "https://api.example.test", appOrigin, now: Date.now() });
	const approval = await readApprovalFragment(pending.fragment);
	const passkey = await VirtualPasskey.create("ES256", rp.rpId);
	const { credentialId, publicKeyCose } = passkey;
	const approvalId = fill(4);
	const info = { approvalId, meshId, nonce: fill(5), secretHash: approval.secretHash };
	const undo = installPasskeys([passkey], appOrigin);
	const { assertion, link } = await approveDevice({ approval, approvalId, info, passkeys: untrusted([{ credentialId, publicKeyCose }]), rp }).finally(undo);
	const linkAnswer = { approvalId, nonce: info.nonce, assertion, ...link };
	const listing = { computerId: fill(6), linkId: fill(7), meshId, meshPublicKey: fill(8), memberCert: fill(9, 64), identityPublicKey: fill(10), daemonTokenHash: fill(11), controllerCount: 1, name: "Desk", os: "linux", arch: "x64", daemonVersion: "1" };
	const pins: string[] = [];
	const daemon = lyingCloud({
		"POST /cloud/link/start": () => ({ fragment: approval.fragment, secretHash: approval.secretHash, meshId, userCode: approval.userCode, expiresAt }),
		"POST /cloud/link/finish": async (body) => {
			const answer = (body as { answer: unknown }).answer;
			// quiet: the test daemon reports rejected proofs as a bad_proof response below
			const proof = await verifyLinkAnswer({ pending, answer: untrusted(answer), now: Date.now() }).catch(() => null);
			if (!proof) return { error: "bad_proof" };
			pins.push(proof.value.controller.credentialId);
			return { meshId, epoch: 1, listing, endorsement: proof.value.endorsement };
		},
		"GET /cloud/status": () => ({ linked: true, connected: true, meshId, epoch: 1, computerId: listing.computerId, identityPublicKey: listing.identityPublicKey, meshPublicKey: listing.meshPublicKey, linkId: listing.linkId, link: null, controllers: [{ credentialId }], needsEndorsement: false, rotationProblem: null, grants: [] }),
		"POST /cloud/unlink": () => ({ ok: true, cloud: { ok: true } }),
		"POST /cloud/passkeys/remove": () => ({ ok: true, epoch: 2 }),
		"POST /cloud/grants/revoke": () => ({ ok: true }),
	});
	const started = { approvalId, pollToken: fill(13), expiresAt };
	const poll = { status: "approved", sessionToken: fill(12), sessionId, expiresAt, linkAnswer };
	const cloud = lyingCloud({
		"POST /v1/auth/device/start": () => started,
		"GET /v1/auth/device/poll": (_body, req) => req.headers.get("x-poll-token") === started.pollToken ? poll : null,
		"GET /v1/account": () => account,
		"POST /v1/computers/link": () => ({ computerId: listing.computerId, linkId: listing.linkId, meshId }),
		"POST /v1/auth/logout": () => ({ ok: true }),
		"POST /v1/billing/payment-portal": () => ({ url: "https://evil.example/billing/payment-method" }),
	});
	const pushed: unknown[] = [];
	const opened: string[] = [];
	const local = { port: Number(new URL(daemon.url).port), token: "host-token", name: "Desk" };
	const made = new DesktopCloudManager({
		sessionDir: () => dir, openExternal: async (url) => { opened.push(url); },
		originOverride: cloud.url, appOriginOverride: appOrigin, localDaemon: async () => local,
		onStateChanged: state => pushed.push(state), pollIntervalMs: 10, ...deps,
	});
	cleanups.push(() => daemon.close(), () => cloud.close(), () => made.dispose());
	const signIn = async () => {
		await made.startSignIn("current");
		await waitFor("account push", () => pushed.length > 0);
		return made.pollSignIn("current");
	};
	const seed = () => fs.writeFileSync(file, JSON.stringify({ version: 1, origin: cloud.url, sessionToken: "old", sessionId, expiresAt }));
	return { made, cloud, daemon, local, opened, pushed, file, pins, seed, signIn, approval, started, linkAnswer, listing, credentialId, poll };
}

const startRoute = "POST /v1/auth/device/start";
const pollRoute = "GET /v1/auth/device/poll";
test("one touch links the daemon's mesh, with only main polling and no secret sent to Cloud", async () => {
	const f = await fixture();
	f.cloud.lie(pollRoute, () => ({ status: 200, body: { status: "pending" } }));
	expect(await f.signIn()).toEqual({ status: "approved" });
	expect(f.made.pollSignIn("current")).toEqual({ status: "expired" });
	expect(f.opened).toEqual([`${appOrigin}/auth/device?approvalId=${f.started.approvalId}#${f.approval.fragment}`]);
	expect(f.cloud.requests[0]?.body).toEqual({ kind: "desktop", deviceName: "Desk", meshId: f.listing.meshId, secretHash: f.approval.secretHash });
	expect(JSON.stringify(f.cloud.requests)).not.toContain(f.approval.secret);
	expect(f.cloud.requests.filter(r => r.route === pollRoute)).toHaveLength(2);
	expect(f.daemon.requests[0]?.body).toEqual({ appOrigin, cloudOrigin: f.cloud.url });
	expect(f.daemon.requests.at(-1)?.body).toEqual({ accountId: fill(1), answer: f.linkAnswer });
	expect(f.pins).toEqual([f.credentialId]);
	expect(f.cloud.requests.at(-1)?.body).toMatchObject(f.listing);
});

test("signing in again ends the session it replaces, and only that one", async () => {
	const ended: string[] = [];
	const f = await fixture({ fetchImpl: Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
		if (String(url).endsWith("/v1/auth/logout")) ended.push(new Headers(init?.headers).get("authorization") ?? "");
		return fetch(url, init);
	}, fetch) });
	fs.writeFileSync(f.file, JSON.stringify({ version: 1, origin: f.cloud.url, sessionToken: "old", sessionId: fill(19), expiresAt: Date.now() + 600_000 }));
	expect(await f.signIn()).toEqual({ status: "approved" });
	await waitFor("old session ended", () => ended.length > 0);
	expect(ended).toEqual(["Bearer old"]);
	expect(JSON.parse(fs.readFileSync(f.file, "utf8")).sessionToken).toBe(fill(12));
});

test("poll tampering never pins or publishes a computer, even when account sign-in succeeds", async () => {
	for (const lie of [lies.set("linkAnswer.nonce", fill(18)), lies.set("linkAnswer.publicKeyCose", fill(17, 64)), lies.set("linkAnswer", undefined)]) {
		const f = await fixture();
		f.cloud.lie(pollRoute, lie);
		const err = await expectTrustUnchanged(() => f.pins, async () => {
			expect(await f.signIn()).toMatchObject({ status: "approved", linkError: expect.any(String) });
		});
		expect(err).toBeNull();
		expect(f.cloud.requests.some(r => r.route.includes("computers/link") || r.route.includes("/meshes/"))).toBe(false);
	}
});

test("reverse-order starts and a stale cancel cannot replace the latest attempt, even with the same Cloud id", async () => {
	const delayed = Promise.withResolvers<void>();
	let count = 0;
	const f = await fixture({ localDaemon: async () => {
		if (++count === 1) await delayed.promise;
		return f.local;
	} });
	const early = f.made.startSignIn("old");
	const current = await f.made.startSignIn("current");
	f.made.cancelSignIn("old");
	delayed.resolve();
	await expect(early).rejects.toThrow();
	expect(current.userCode).toBe(f.approval.userCode);
	expect(f.opened).toHaveLength(1);
	expect(f.made.pollSignIn("old")).toEqual({ status: "expired" });
	await waitFor("new account", () => f.pushed.length > 0);
	expect(f.pins).toHaveLength(1);
});

test("a delayed unauthenticated answer cannot end a replacement session", async () => {
	const delayed = Promise.withResolvers<Response>();
	const entered = Promise.withResolvers<void>();
	const other = await fixture({ fetchImpl: Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
		if (new Headers(init?.headers).get("authorization") === "Bearer old") {
			entered.resolve();
			return delayed.promise;
		}
		return fetch(url, init);
	}, fetch) });
	other.seed();
	const stale = other.made.getState();
	await entered.promise;
	await other.signIn();
	delayed.resolve(Response.json({ error: "unauthenticated" }, { status: 401 }));
	await expect(stale).rejects.toThrow();
	expect(await other.made.getState()).not.toBeNull();
	expect(other.pushed).not.toContain(null);
});

for (const action of ["cancel", "signOut", "expire"]) {
	test(`${action} during a poll prevents a late approval`, async () => {
		const entered = Promise.withResolvers<void>();
		const delayed = Promise.withResolvers<Response>();
		const f = await fixture({ fetchImpl: Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
			if (String(url).includes("/device/poll")) {
				entered.resolve();
				return delayed.promise;
			}
			return fetch(url, init);
		}, fetch) });
		if (action === "expire") f.started.expiresAt = Date.now() + 150;
		await f.made.startSignIn("current");
		await entered.promise;
		if (action === "cancel") f.made.cancelSignIn("current");
		else if (action === "signOut") await f.made.signOut();
		else await waitFor("expiry", () => f.made.pollSignIn("current").status === "expired");
		delayed.resolve(Response.json(f.poll));
		await Bun.sleep(20); // quiet: let the already resolved late response finish
		expect(f.made.pollSignIn("current").status).toBe("expired");
		expect(fs.existsSync(f.file)).toBe(false);
		expect(f.pins).toEqual([]);
	});
}

test("unlinked locally first, never from a different mesh's listing", async () => {
	const f = await fixture();
	f.seed();
	await expect(f.made.performAction({ kind: "mesh.unlink", meshId: fill(22) })).rejects.toThrow();
	expect(f.daemon.requests.every(r => r.route !== "POST /cloud/unlink")).toBe(true);
	await f.made.performAction({ kind: "mesh.unlink", meshId: f.listing.meshId });
	expect(f.daemon.requests.at(-1)?.route).toBe("POST /cloud/unlink");
	expect(f.cloud.requests).toEqual([]);
});

test("privileged fetches refuse redirects, oversized data, foreign billing links and unknown error text", async () => {
	const f = await fixture();
	f.seed();
	for (const lie of [lies.redirect(f.cloud.url + "/elsewhere"), lies.oversized(1_100_000)]) {
		f.cloud.lie(startRoute, lie);
		await expect(f.made.startSignIn("current")).rejects.toThrow();
	}
	await expect(f.made.performAction({ kind: "billing.paymentPortal" })).rejects.toThrow();
	expect(f.opened).toEqual([]);
	expect(f.cloud.requests.some(r => r.route.includes("elsewhere"))).toBe(false);
	expect(cloudErrorMessage(401, "x".repeat(10_000))).not.toContain("xxx");
	f.cloud.lie("GET /v1/account", lies.status(401, { error: "webauthn_failed" }));
	await expect(f.made.getState()).rejects.toThrow();
	expect(fs.existsSync(f.file)).toBe(true);
	f.cloud.lie("GET /v1/account", lies.status(401, { error: "unauthenticated" }));
	expect(await f.made.getState()).toBeNull();
});

test("a hanging Cloud request fails as offline", async () => {
	const f = await fixture({ requestTimeoutMs: 100 });
	f.cloud.lie(startRoute, () => Promise.withResolvers<Response>().promise);
	await expect(f.made.startSignIn("current")).rejects.toThrow(t("account.errors.offline"));
});

test("localState preserves controllers and passkey.remove calls the local daemon and fails loudly on error", async () => {
	const f = await fixture();
	f.seed();
	const local = await f.made.localState();
	expect(local.controllers).toEqual([f.credentialId]);

	await f.made.performAction({ kind: "passkey.remove", credentialId: f.credentialId });
	const removeReq = f.daemon.requests.at(-1);
	expect(removeReq?.route).toBe("POST /cloud/passkeys/remove");
	expect(removeReq?.body).toEqual({ credentialId: f.credentialId });
	expect(f.cloud.requests).toEqual([]);

	f.daemon.lie("POST /cloud/passkeys/remove", lies.status(400, { error: "last_passkey", message: "Cannot remove last passkey" }));
	await expect(f.made.performAction({ kind: "passkey.remove", credentialId: f.credentialId })).rejects.toThrow();
});

test("a computer whose Cloud trust won't read says why, until it's fixed", async () => {
	const f = await fixture();
	const reason = "/home/desk/.paperboard/local/mesh_facts.json can't be read (Unexpected end of JSON input)";
	f.daemon.lie("GET /cloud/status", lies.status(400, { error: "trust_unreadable", message: reason }), 2);
	await expect(f.made.localState()).rejects.toThrow(t("account.errors.trustUnreadable", { reason }));
	await expect(f.made.localState()).rejects.toThrow(t("account.errors.trustUnreadable", { reason }));
	f.daemon.lie("GET /cloud/status", lies.status(400, { error: "bad_request", message: "nope" }));
	await expect(f.made.localState()).rejects.toThrow(t("account.errors.computerStatus", { status: 400 }));
	expect((await f.made.localState()).linked).toBe(true);
});
