import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as crypto from "node:crypto";
import { PaperCraneEngine } from "daemon/engine/index";
import { cancelCloudSignIn, CLOUD_SERVICES, paperboardClient, signInToCloud, type CloudService } from "../../src/main/cloudSignIn";
import type { CloudKind } from "../../src/shared/cloudLocations";
import { dataDir } from "testkit/fs";
import { serve } from "testkit/release";
import { TEST_TIMEOUT_MS } from "testkit/wait";

setDefaultTimeout(TEST_TIMEOUT_MS);

const client = { clientId: "client-id", clientSecret: "client-secret" };
// the tab's page names the outcome it was drawn for
const page = (outcome: string, reason?: string) => `${outcome}${reason ? `: ${reason}` : ""}`;

// Google's token endpoint on loopback: checks the PKCE verifier against the
// challenge the authorization URL carried
function fakeGoogle() {
	const server = serve();
	const challenges = new Map<string, string>();
	const exchanges: URLSearchParams[] = [];
	server.set("/token", async (req: Request) => {
		const form = new URLSearchParams(await req.text());
		exchanges.push(form);
		const expected = challenges.get(form.get("code") ?? "");
		const actual = crypto.createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
		if (!expected || expected !== actual) return Response.json({ error: "invalid_grant" }, { status: 400 });
		return Response.json({ access_token: "at", refresh_token: `refresh-for-${form.get("code")}` });
	});
	// the service as the app has it, at this stand-in and on a port the OS picks
	const service = (kind: CloudKind = "gdrive"): CloudService => {
		const real = CLOUD_SERVICES[kind];
		return { ...real, authUrl: `${server.url}/auth`, tokenUrl: `${server.url}/token`, redirect: { ...real.redirect, port: 0 } };
	};
	return { server, challenges, exchanges, service };
}

// the user's browser: lands on Google's screen, then follows the redirect back
function browser(google: ReturnType<typeof fakeGoogle>, code: string, onTab: (res: Promise<Response>, auth: URL) => void) {
	return async (url: string) => {
		const auth = new URL(url);
		google.challenges.set(code, auth.searchParams.get("code_challenge")!);
		const back = new URL(auth.searchParams.get("redirect_uri")!);
		back.search = new URLSearchParams({ code, state: auth.searchParams.get("state")! }).toString();
		onTab(fetch(back), auth);
	};
}

// A cloud location's sign-in is PKCE, minimal-scope, and reports its real outcome.
describe("cloud sign-in", () => {
	const google = fakeGoogle();
	afterAll(() => google.server.close());

	test("asks only for drive.file, proves the verifier, and says connected only after the vault holds the token", async () => {
		const engine = new PaperCraneEngine(dataDir());
		const order: string[] = [];
		let tab!: Promise<Response>;
		let authUrl!: URL;
		const saved = await signInToCloud(
			google.service(),
			client,
			{
				page,
				openExternal: browser(google, "code-1", (res, auth) => {
					authUrl = auth;
					tab = res.then((r) => {
						order.push("tab answered");
						return r;
					});
				}),
			},
			async (refreshToken) => {
				engine.setSecret("drive.refresh-token", refreshToken, "shell-backups");
				order.push("stored");
				return "location-id";
			},
		);
		expect(saved).toBe("location-id");
		expect(authUrl.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
		expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
		expect(google.exchanges.at(-1)!.get("code_verifier")).toBeTruthy();
		expect(await (await tab).text()).toBe("connected");
		expect(order).toEqual(["stored", "tab answered"]);
		expect(engine.getSecret("drive.refresh-token", "shell-backups").value).toBe("refresh-for-code-1");
	});

	test("OneDrive and Dropbox are asked for their own folder alone, with no secret", async () => {
		const env = { MAIN_VITE_MICROSOFT_CLIENT_ID: " ms ", MAIN_VITE_DROPBOX_CLIENT_ID: "box", MAIN_VITE_GOOGLE_CLIENT_ID: "g" };
		expect(paperboardClient("gdrive", env)).toBeNull();
		for (const [kind, clientId, scope] of [
			["onedrive", "ms", "Files.ReadWrite.AppFolder offline_access"],
			["dropbox", "box", "account_info.read files.metadata.read files.content.read files.content.write"],
		] as const) {
			const own = paperboardClient(kind, env)!;
			expect(own).toEqual({ clientId });
			let tab!: Promise<Response>;
			let authUrl!: URL;
			const openExternal = browser(google, `code-${kind}`, (res, auth) => {
				authUrl = auth;
				tab = res;
			});
			expect(await signInToCloud(google.service(kind), own, { page, openExternal }, async (token) => token)).toBe(`refresh-for-code-${kind}`);
			expect(authUrl.searchParams.get("scope")).toBe(scope);
			expect(authUrl.searchParams.get("redirect_uri")).toMatch(/^http:\/\/localhost:\d+\/$/);
			expect(google.exchanges.at(-1)!.has("client_secret")).toBe(false);
			expect(await (await tab).text()).toBe("connected");
		}
	});

	test("a failure storing the token rejects the sign-in and the tab says not connected", async () => {
		let tab!: Promise<Response>;
		const signIn = signInToCloud(
			google.service(),
			client,
			{ page, openExternal: browser(google, "code-2", (res) => (tab = res)) },
			async () => {
				throw new Error("the vault refused it");
			},
		);
		await expect(signIn).rejects.toThrow("the vault refused it");
		expect(await (await tab).text()).toBe("not-connected: the vault refused it");
	});

	test("a redirect carrying a different state gets 404 and the real one still completes", async () => {
		let forged!: Response;
		let tab!: Promise<Response>;
		const signIn = signInToCloud(
			google.service(),
			client,
			{
				page,
				openExternal: async (url) => {
					const auth = new URL(url);
					const back = new URL(auth.searchParams.get("redirect_uri")!);
					back.search = new URLSearchParams({ code: "stolen", state: "not-the-state" }).toString();
					forged = await fetch(back);
					await browser(google, "code-3", (res) => (tab = res))(url);
				},
			},
			async (token) => token,
		);
		expect(await signIn).toBe("refresh-for-code-3");
		expect(forged.status).toBe(404);
		expect((await tab).status).toBe(200);
		expect(google.exchanges.some((e) => e.get("code") === "stolen")).toBe(false);
	});

	// Inventory: Core contracts — a sign-in whose tab was closed never blocks the next one.
	test("a sign-in whose tab was closed is replaced by a new one, and canceling stops the one waiting", async () => {
		// the person closed the tab: the browser never comes back
		let abandonedRedirect!: string;
		const abandoned = signInToCloud(
			google.service(),
			client,
			{ page, openExternal: async (url) => void (abandonedRedirect = new URL(url).searchParams.get("redirect_uri")!) },
			async (token) => token,
		);
		const abandonedFailure = abandoned.then(() => null, (err: Error) => err.message);
		while (!abandonedRedirect) await new Promise((resolve) => setImmediate(resolve));

		// signing in again goes through, and the abandoned one stops listening
		let tab!: Promise<Response>;
		const again = signInToCloud(google.service(), client, { page, openExternal: browser(google, "code-4", (res) => (tab = res)) }, async (token) => token);
		expect(await again).toBe("refresh-for-code-4");
		expect(await (await tab).text()).toBe("connected");
		expect(await abandonedFailure).toBe("The sign-in was canceled");
		await expect(fetch(abandonedRedirect)).rejects.toThrow();

		// Cancel stops the one waiting
		let waitingRedirect!: string;
		const waiting = signInToCloud(
			google.service(),
			client,
			{ page, openExternal: async (url) => void (waitingRedirect = new URL(url).searchParams.get("redirect_uri")!) },
			async (token) => token,
		);
		const waitingFailure = waiting.then(() => null, (err: Error) => err.message);
		while (!waitingRedirect) await new Promise((resolve) => setImmediate(resolve));
		cancelCloudSignIn();
		expect(await waitingFailure).toBe("The sign-in was canceled");
		await expect(fetch(waitingRedirect)).rejects.toThrow();

		// a service with a port of its own: the next sign-in gets that port from the one it replaces
		const fixed = { ...google.service("dropbox"), redirect: { ...CLOUD_SERVICES.dropbox.redirect, port: Number(new URL(waitingRedirect).port) } };
		let first!: string;
		const replaced = signInToCloud(fixed, client, { page, openExternal: async (url) => void (first = url) }, async (token) => token).then(() => null, (err: Error) => err.message);
		while (!first) await new Promise((resolve) => setImmediate(resolve));
		expect(await signInToCloud(fixed, client, { page, openExternal: browser(google, "code-5", (res) => (tab = res)) }, async (token) => token)).toBe("refresh-for-code-5");
		expect(await (await tab).text()).toBe("connected");
		expect(await replaced).toBe("The sign-in was canceled");
	});
});
