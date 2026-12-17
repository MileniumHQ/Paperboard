// The Cloud trust contract end to end with real passkeys and a Cloud that
// lies: a link trusts exactly the passkey that was touched, through any lie
// the Worker, D1 or the relay could tell; a browser reaches only a computer a
// link touch of its passkey covered, or one such a computer certified, and a
// removal it heard of stands over anything Cloud shows; a session carries
// nothing the relay changed; an MCP grant works only for its computer, scopes
// and time.
import { afterEach, describe, expect, test } from "bun:test";
import { base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import {
	approveDevice,
	certifyComputer,
	CloudContractError,
	COMPUTER_CERT_MS,
	type ComputerCert,
	type Controller,
	computerIdOf,
	decode,
	deviceApprovalInfo,
	deviceStartAnswer,
	type LinkTrust,
	type ListedComputer,
	type Member,
	membersDigest,
	PendingLink,
	purposeChallenge,
	sessionPurpose,
	readApprovalFragment,
	readJsonResponse,
	readListings,
	respondToSession,
	type Session,
	type SessionTranscript,
	startSession,
	untrusted,
	Verified,
	type VerifiedComputer,
	type VerifiedLinkApproval,
	verifyComputer,
	verifyLinkAnswer,
	verifyMcpGrant,
	verifySessionTouch,
	verifyUnlockRecord,
} from "@mileniumhq/paperapi/cloud/trust";
import { everyLie, expectTrustUnchanged, installPasskeys, lies, lyingCloud, lyingRelay, type LyingCloud, type Tamper, tampers, VirtualPasskey } from "../src/lyingCloud";

const ORIGIN = "https://app.paperboard.dev";
const CLOUD = "https://api.paperboard.dev";
const RP = { rpId: "app.paperboard.dev", origins: [ORIGIN] };
const NOW = 1_800_000_000_000;
const fill = (byte: number, length = 32) => base64UrlEncode(new Uint8Array(length).fill(byte));
/** a browser key is only bytes to a touch: any 65 do */
const BROWSER_KEY = fill(4, 65);

async function code(run: () => unknown): Promise<string> {
	try {
		await run();
	} catch (err) {
		if (err instanceof CloudContractError) return err.code;
		throw err;
	}
	throw new Error("expected a refusal");
}

/** a computer's own identity key, its Cloud id, and the paired computers as it holds them */
async function computer(name = "Desk") {
	const identity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
	const key = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey)));
	const computerId = await computerIdOf(key);
	return {
		name,
		key,
		computerId,
		privateKey: identity.privateKey,
		/** what Cloud lists it with; `certs` from the computers that vouch for it */
		listing: (certs: ComputerCert[] = []): unknown => ({ computerId, meshId: fill(9), identityPublicKey: key, name, os: "linux", arch: "x64", online: true, certs }),
		/** its word that `other` is paired with it, at `life` */
		certify: (other: { key: string }, life = 1, expiresAt = NOW + COMPUTER_CERT_MS) => certifyComputer({ identityKey: identity.privateKey, issuer: key, subjectKey: other.key, life, expiresAt }),
	};
}
type Computer = Awaited<ReturnType<typeof computer>>;
const present = (...of: Computer[]): Member[] => of.map((c) => ({ key: c.key, life: 1, gone: false })).sort((a, b) => (a.key < b.key ? -1 : 1));

/** the passkeys a link counts, kept the only way a computer may: from the door's proof of a link touch */
class Trust {
	passkeys: Controller[] = [];
	read = () => this.passkeys.map((p) => p.credentialId).sort();
	link(proof: VerifiedLinkApproval): void {
		const { controller } = Verified.expect(proof, "link_approval");
		if (!this.passkeys.some((p) => p.credentialId === controller.credentialId)) this.passkeys = [...this.passkeys, controller];
	}
	get trust(): LinkTrust {
		return { passkeys: this.passkeys, rp: RP };
	}
}

/** an honest Worker's device approval routes, holding one approval */
function deviceRoutes(passkeys: () => Array<{ credentialId: string; publicKeyCose: string }>) {
	let approval: { approvalId: string; nonce: string; secretHash: string; membersDigest: string | null; deviceName: string; link?: unknown; assertion?: unknown } | null = null;
	return {
		"POST /v1/device/start": (body: unknown) => {
			const start = body as { deviceName: string; secretHash: string; membersDigest?: string };
			approval = { approvalId: fill(4), nonce: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))), secretHash: start.secretHash, membersDigest: start.membersDigest ?? null, deviceName: start.deviceName };
			return { approvalId: approval.approvalId, pollToken: fill(5), expiresAt: Date.now() + 600_000 };
		},
		"GET /v1/device/info": () => ({ approvalId: approval!.approvalId, deviceName: approval!.deviceName, kind: approval!.membersDigest ? "desktop" : "mobile", nonce: approval!.nonce, expiresAt: Date.now() + 600_000, membersDigest: approval!.membersDigest, secretHash: approval!.secretHash }),
		"POST /v1/device/passkeys": () => passkeys(),
		"POST /v1/device/approve": (body: unknown) => {
			const { assertion, link } = body as { assertion: unknown; link: { credentialId: string; publicKeyCose: string; proof: string } };
			approval!.assertion = assertion;
			approval!.link = link;
			return { ok: true };
		},
		"POST /v1/device/poll": () => {
			const link = approval!.link as { credentialId: string; publicKeyCose: string; proof: string };
			return { approvalId: approval!.approvalId, nonce: approval!.nonce, credentialId: link.credentialId, publicKeyCose: link.publicKeyCose, assertion: approval!.assertion, proof: link.proof };
		},
	};
}

const call = async (cloud: LyingCloud, route: string, body?: unknown) => {
	const [method, path] = route.split(" ");
	const res = await fetch(cloud.url + path, { method, redirect: "manual", body: body === undefined ? undefined : JSON.stringify(body) });
	if (res.status >= 400) throw new Error(`Cloud refused ${route}: ${res.status}`);
	return readJsonResponse(res, 64 * 1024);
};

/** the link touch over `members`: daemon start → desktop → page touch → poll → the daemon's check */
async function approve(cloud: LyingCloud, members: Member[], pending?: PendingLink): Promise<VerifiedLinkApproval> {
	const local = pending ?? (await PendingLink.create({ members, cloudOrigin: CLOUD, appOrigin: ORIGIN, now: NOW }));
	const started = decode(deviceStartAnswer, await call(cloud, "POST /v1/device/start", { deviceName: "Desk", kind: "desktop", secretHash: local.secretHash, membersDigest: local.membersDigest }));
	// the page, opened at the URL the desktop built, with the secret in its fragment
	const page = await readApprovalFragment(`#${local.fragment}`);
	const info = decode(deviceApprovalInfo, await call(cloud, "GET /v1/device/info"));
	const approved = await approveDevice({ approval: page, approvalId: started.approvalId, info, passkeys: (credentialId) => call(cloud, "POST /v1/device/passkeys", { credentialId }), rp: RP });
	await call(cloud, "POST /v1/device/approve", { approvalId: started.approvalId, ...approved });
	// the desktop hands the poll answer to its daemon untouched
	return verifyLinkAnswer({ pending: local, answer: await call(cloud, "POST /v1/device/poll"), now: NOW });
}

let cleanups: Array<() => unknown> = [];
afterEach(async () => {
	for (const cleanup of cleanups.reverse()) await cleanup();
	cleanups = [];
});

type Listed = { credentialId: string; publicKeyCose: string };

async function setup(algorithm: "ES256" | "Ed25519" | "RS256" = "ES256") {
	const passkey = await VirtualPasskey.create(algorithm, RP.rpId);
	let listed: Listed[] = [{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }];
	const cloud = lyingCloud(deviceRoutes(() => listed));
	cleanups.push(() => cloud.close(), installPasskeys([passkey], ORIGIN));
	const desk = await computer();
	return { passkey, cloud, desk, trust: new Trust(), list: (p: Listed[]) => (listed = p) };
}

/** the whole link of `desk` alone, ending in the trust it keeps */
async function link(cloud: LyingCloud, trust: Trust, members: Member[]): Promise<VerifiedLinkApproval> {
	const proof = await approve(cloud, members);
	trust.link(proof);
	return proof;
}

describe("linking", () => {
	test.each(["ES256", "Ed25519"] as const)("one %s touch trusts exactly that passkey", async (algorithm) => {
		const { passkey, cloud, trust, desk } = await setup(algorithm);
		const proof = await link(cloud, trust, present(desk));
		expect(trust.passkeys).toEqual([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]);
		// the touch covers the computers it was made for, and its endorsement says which
		expect(Verified.expect(proof, "link_approval").endorsement.members).toEqual(present(desk));
	});

	test("an RS256 passkey links nothing", async () => {
		const { cloud, trust, desk } = await setup("RS256");
		expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust, present(desk)))).toMatchObject({ code: "unsupported_algorithm" });
	});

	test("no lie in Cloud's poll answer changes what the computer trusts", async () => {
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		const swaps = {
			publicKeyCose: attacker.publicKeyCose,
			credentialId: attacker.credentialId,
			proof: fill(7),
			nonce: fill(8),
			approvalId: fill(9),
			"assertion.response.signature": base64UrlEncode(new Uint8Array(64)),
		};
		for (const [name, lie] of everyLie(swaps)) {
			const { cloud, trust, desk } = await setup();
			// an earlier genuine link of another computer, for the replay to reuse
			await link(cloud, new Trust(), present(await computer()));
			cloud.lie("POST /v1/device/poll", lie);
			const error = await expectTrustUnchanged(trust.read, () => link(cloud, trust, present(desk)));
			expect(error, name).toBeInstanceOf(Error);
		}
	});

	test("Cloud can't put its own key in by listing it for your passkey, or by answering with its own touch", async () => {
		const { cloud, trust, passkey, list, desk } = await setup();
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		// the page sees Cloud's key for your credential fail against your fresh touch
		list([{ credentialId: passkey.credentialId, publicKeyCose: attacker.publicKeyCose }]);
		expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust, present(desk)))).toMatchObject({ code: "bad_signature" });

		const owner = { credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose };
		const other = { credentialId: attacker.credentialId, publicKeyCose: attacker.publicKeyCose };
		for (const response of [[other], [owner, other]]) {
			list(response);
			expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust, present(desk)))).toMatchObject({ code: "wrong_target" });
		}

		// Cloud makes a complete answer with its own passkey: it has no S, so no proof
		const fresh = await setup();
		const membersDigest = (await PendingLink.create({ members: present(fresh.desk), cloudOrigin: CLOUD, appOrigin: ORIGIN, now: NOW })).membersDigest;
		fresh.cloud.lie("POST /v1/device/poll", async (honest) => {
			const body = honest.body as { approvalId: string; nonce: string };
			const local = await readApprovalFragment(`pb1.${fill(1)}.${membersDigest}`);
			const challenge = await purposeChallenge({ kind: "link", approvalId: body.approvalId, nonce: body.nonce, secretHash: local.secretHash, membersDigest });
			return { status: 200, body: { ...body, credentialId: attacker.credentialId, publicKeyCose: attacker.publicKeyCose, assertion: await attacker.assert(challenge, ORIGIN), proof: fill(3) } };
		});
		expect(await expectTrustUnchanged(fresh.trust.read, () => link(fresh.cloud, fresh.trust, present(fresh.desk)))).toMatchObject({ code: "bad_proof" });
	});

	test("an approval Cloud swapped for another device, or for other computers, is refused before any touch", async () => {
		for (const swap of [lies.set("secretHash", fill(6)), lies.set("membersDigest", fill(6)), lies.set("membersDigest", null)]) {
			const { cloud, trust, passkey, desk } = await setup();
			cloud.lie("GET /v1/device/info", swap);
			expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust, present(desk)))).toMatchObject({ code: "wrong_target" });
			expect(passkey.signCount).toBe(0);
		}
	});

	test("Cloud replaying a genuine answer gets nothing: the secret is used up", async () => {
		const { cloud, trust, desk } = await setup();
		const pending = await PendingLink.create({ members: present(desk), cloudOrigin: CLOUD, appOrigin: ORIGIN, now: NOW });
		trust.link(await approve(cloud, present(desk), pending));
		const answer = await call(cloud, "POST /v1/device/poll");
		expect(await expectTrustUnchanged(trust.read, () => verifyLinkAnswer({ pending, answer, now: NOW }))).toMatchObject({ code: "bad_proof" });
	});

	test("a Cloud value can't stand in for a proof, at compile time or at run time", async () => {
		const trust = new Trust();
		const lookalike = { controller: { credentialId: fill(1), publicKeyCose: fill(2) }, endorsement: {}, target: { cloudOrigin: CLOUD, appOrigin: ORIGIN } };
		// @ts-expect-error a decoded Cloud answer isn't Verified
		expect(await expectTrustUnchanged(trust.read, async () => trust.link(lookalike))).toMatchObject({ code: "bad_proof" });
		// @ts-expect-error an Untrusted value can't be read before a codec decodes it
		expect(untrusted(lookalike).controller).toBeDefined();
	});
});

describe("which computers a browser trusts", () => {
	/** desk and server, paired and linked by one touch; the passkey and its endorsement as Cloud keeps them */
	async function linked() {
		const env = await setup("Ed25519");
		const server = await computer("Server");
		const proof = await link(env.cloud, env.trust, present(env.desk, server));
		const endorsement = Verified.expect(proof, "link_approval").endorsement;
		return { ...env, server, endorsements: [endorsement] as unknown[], passkeys: [{ credentialId: env.passkey.credentialId, publicKeyCose: env.passkey.publicKeyCose }] as unknown[] };
	}

	/** a real handshake with `to`: its hello, as `answeredBy` signs it, and the browser's touch over it */
	async function handshake(env: Awaited<ReturnType<typeof linked>>, to: Computer, members: Member[], answeredBy = to) {
		const own = await startSession(to.computerId);
		const { daemonHello } = await respondToSession({ hello: untrusted(own.hello), computerId: to.computerId, identityKey: answeredBy.privateKey, daemonKey: to.key, members, trust: env.trust.trust });
		const transcript: SessionTranscript = {
			computerId: to.computerId,
			daemonKey: to.key,
			daemonNonce: daemonHello.daemonNonce,
			clientX25519: own.hello.x25519,
			clientMlKem: own.hello.mlKem,
			daemonX25519: daemonHello.x25519,
			mlKemCiphertext: daemonHello.mlKemCiphertext,
			membersDigest: await membersDigest(daemonHello.members),
		};
		const assertion = await env.passkey.assert(await purposeChallenge(await sessionPurpose(transcript, BROWSER_KEY)), ORIGIN);
		return { transcript, helloSignature: daemonHello.signature, helloMembers: daemonHello.members, assertion };
	}

	/** the browser's check at unlock, with what Cloud shows it and what it already knows */
	async function unlock(env: Awaited<ReturnType<typeof linked>>, to: Computer, over: { listing?: unknown; known?: Member[]; endorsements?: unknown[]; unlocks?: unknown[]; passkeys?: unknown[]; members?: Member[]; hello?: Awaited<ReturnType<typeof handshake>> } = {}): Promise<VerifiedComputer> {
		const hello = over.hello ?? (await handshake(env, to, over.members ?? present(env.desk, env.server)));
		const [listing] = await readListings(untrusted([over.listing ?? to.listing()]));
		return verifyComputer({
			...hello,
			browserKey: BROWSER_KEY,
			passkeys: untrusted(over.passkeys ?? env.passkeys),
			endorsements: untrusted(over.endorsements ?? env.endorsements),
			unlocks: untrusted(over.unlocks ?? []),
			listing: listing as ListedComputer,
			known: over.known ?? [],
			rp: RP,
			now: NOW,
		});
	}
	const outcome = (run: Promise<unknown>) => run.then(() => "trusted", (e) => (e instanceof CloudContractError ? e.code : String(e)));

	test("a computer the passkey's link touch covered, and nothing Cloud swaps", async () => {
		const env = await linked();
		const reached = Verified.expect(await unlock(env, env.desk), "computer");
		expect(reached).toMatchObject({ computerId: env.desk.computerId, credentialId: env.passkey.credentialId, members: present(env.desk, env.server) });

		// Cloud lies about the passkey, the endorsements, the computer and its key
		const attacker = await VirtualPasskey.create("Ed25519", RP.rpId);
		const impostor = await computer("Desk");
		const altered = { ...(env.endorsements[0] as object), members: present(env.desk, env.server, impostor) };
		for (const [name, over, expected] of [
			["Cloud's key for the passkey", { passkeys: [{ credentialId: env.passkey.credentialId, publicKeyCose: attacker.publicKeyCose }] }, "bad_signature"],
			["no endorsements", { endorsements: [] }, "not_trusted"],
			["an endorsement naming more computers than the touch did", { endorsements: [altered] }, "bad_signature"],
			["another passkey's endorsement", { endorsements: [{ ...(env.endorsements[0] as object), credentialId: attacker.credentialId }] }, "not_trusted"],
			["the impostor's listing under desk's id", { listing: { ...(impostor.listing() as object), computerId: env.desk.computerId } }, "wrong_target"],
		] as const) {
			expect(await outcome(unlock(env, env.desk, over as never)), name).toBe(expected);
		}
		// the impostor answers desk's hello with its own key, and is listed as itself: no touch covered it
		expect(await outcome(unlock(env, impostor))).toBe("not_trusted");
		// it answers as desk without desk's key: the hello doesn't verify
		expect(await outcome(unlock(env, env.desk, { hello: await handshake(env, env.desk, present(env.desk, env.server), impostor) }))).toBe("bad_signature");
		// a hello's members that aren't the ones the transcript covers
		const hello = await handshake(env, env.desk, present(env.desk, env.server));
		expect(await outcome(unlock(env, env.desk, { hello: { ...hello, helloMembers: present(env.desk, env.server, impostor) } }))).toBe("wrong_target");
	});

	// Attacks: an expired certificate, and a signature from an unrelated computer or the computer itself
	test("a computer that paired after the touch is trusted on a certificate from one it covered, while that lasts", async () => {
		const env = await linked();
		const later = await computer("Later");
		const stranger = await computer("Stranger");
		const fromDesk = await env.desk.certify(later);
		const members = present(env.desk, env.server, later);
		expect(Verified.expect(await unlock(env, later, { listing: later.listing([fromDesk]), members }), "computer").members).toEqual(members);

		for (const [name, certs, expected] of [
			["expired", [await env.desk.certify(later, 1, NOW)], "not_trusted"],
			["self-signed", [await later.certify(later)], "not_trusted"],
			["from a computer the touch didn't cover", [await stranger.certify(later)], "not_trusted"],
			["for another key", [{ ...(await env.desk.certify(stranger)) }], "bad_signature"],
		] as const) {
			expect(await outcome(unlock(env, later, { listing: later.listing([...certs]), members })), name).toBe(expected);
		}
	});

	// Attacks: Cloud hiding a removal, an old certificate replayed, a signer removed
	test("a removal the browser heard of stands over the touch, over Cloud, and over old certificates", async () => {
		const env = await linked();
		// desk's hello said the server was removed at life 1: the browser keeps it
		const removed = [{ key: env.desk.key, life: 1, gone: false }, { key: env.server.key, life: 1, gone: true }].sort((a, b) => (a.key < b.key ? -1 : 1));
		const known = Verified.expect(await unlock(env, env.desk, { members: removed }), "computer").members;
		expect(known).toEqual(removed);
		// Cloud lists the server with the touch that covered it, and a certificate from desk from before the removal
		expect(await outcome(unlock(env, env.server, { known, listing: env.server.listing([await env.desk.certify(env.server, 1)]), members: present(env.desk, env.server) }))).toBe("not_trusted");
		// a computer the browser knows was removed vouches for nobody
		const later = await computer("Later");
		expect(await outcome(unlock(env, later, { known, listing: later.listing([await env.server.certify(later)]), members: present(env.server, later) }))).toBe("not_trusted");
		// paired again, at a newer life, desk's certificate lets it back in
		const back = Verified.expect(await unlock(env, env.server, { known, listing: env.server.listing([await env.desk.certify(env.server, 2)]), members: present(env.desk, env.server).map((m) => ({ ...m, life: 2 })) }), "computer");
		expect(back.members.find((m) => m.key === env.server.key)).toEqual({ key: env.server.key, life: 2, gone: false });
	});

	/** a browser's whole touch unlock of `to`, as the web app runs it: the computer it verified, and the record it leaves */
	async function touchUnlock(env: Awaited<ReturnType<typeof setup>>, to: Computer, cloudShows: { members: Member[]; listing: unknown; endorsements: unknown[]; unlocks: unknown[]; now: number }) {
		const { hello, pending } = await startSession(to.computerId);
		const { daemonHello } = await respondToSession({ hello: untrusted(hello), computerId: to.computerId, identityKey: to.privateKey, daemonKey: to.key, members: cloudShows.members, trust: env.trust.trust });
		const [listing] = await readListings(untrusted([cloudShows.listing]));
		const passkeys = [{ credentialId: env.passkey.credentialId, publicKeyCose: env.passkey.publicKeyCose }];
		const { computer, record } = await pending.finish({
			daemonHello: untrusted(daemonHello),
			listing: listing!,
			known: [],
			unlock: { touch: { passkeys: untrusted(passkeys), endorsements: untrusted(cloudShows.endorsements), unlocks: untrusted(cloudShows.unlocks), rp: RP } },
			dispatch: () => undefined,
			transmit: () => undefined,
			now: cloudShows.now,
		});
		return { members: Verified.expect(computer, "computer").members, record: record! };
	}

	// Rule 5. Link a laptop alone, pair a desktop with it, remove the laptop:
	// the one link touch covers only the laptop, and the laptop's certificate
	// for the desktop runs out with nobody left to renew it.
	test("a touch unlock counts for the account's other browsers, so removing the computer you linked from locks no new browser out", async () => {
		const env = await setup("Ed25519");
		const laptop = env.desk;
		const desktop = await computer("Desktop");
		const endorsements = [Verified.expect(await link(env.cloud, env.trust, present(laptop)), "link_approval").endorsement];
		const removed = [{ key: laptop.key, life: 1, gone: true }, { key: desktop.key, life: 1, gone: false }].sort((a, b) => (a.key < b.key ? -1 : 1));
		const certified = desktop.listing([await laptop.certify(desktop, 1, NOW + COMPUTER_CERT_MS)]);
		const later = NOW + COMPUTER_CERT_MS + 1;
		// Cloud keeps only unexpired certificates
		const uncertified = desktop.listing([]);

		// one browser unlocks the desktop while the laptop's certificate lasts
		const first = await touchUnlock(env, desktop, { members: removed, listing: certified, endorsements, unlocks: [], now: NOW });
		expect(first.members).toEqual(removed);
		expect(first.record.members).toEqual(removed);

		// a browser that never unlocked, after the certificate ran out: the link touch alone doesn't cover the desktop
		const fresh = (unlocks: unknown[]) => outcome(touchUnlock(env, desktop, { members: removed, listing: uncertified, endorsements, unlocks, now: later }).then((r) => r.members));
		expect(await fresh([])).toBe("not_trusted");
		// with the first browser's unlock it trusts the desktop, and knows the laptop is gone
		expect((await touchUnlock(env, desktop, { members: removed, listing: uncertified, endorsements, unlocks: [first.record], now: later })).members).toEqual(removed);

		// Cloud can't change what the record says, or pass off one touch's browser key or session as another's
		const other = await touchUnlock(env, desktop, { members: removed, listing: certified, endorsements, unlocks: [], now: NOW });
		const impostor = await computer("Desktop");
		const attacker = await VirtualPasskey.create("Ed25519", RP.rpId);
		for (const [name, lie, expected] of [
			["members it didn't verify", { members: [...removed, { key: impostor.key, life: 1, gone: false }].sort((a, b) => (a.key < b.key ? -1 : 1)) }, "bad_signature"],
			["the laptop back", { members: present(laptop, desktop) }, "bad_signature"],
			["another touch's browser key", { browserKey: other.record.browserKey }, "bad_signature"],
			["another touch's browser key and signature", { browserKey: other.record.browserKey, signature: other.record.signature }, "bad_signature"],
			["another session", { sessionDigest: other.record.sessionDigest }, "bad_signature"],
			["another touch", { assertion: other.record.assertion }, "bad_signature"],
			["another passkey's touch", { assertion: { ...first.record.assertion, ...(await attacker.assert(fill(1), ORIGIN)), id: first.record.credentialId, rawId: first.record.credentialId } }, "bad_signature"],
			["another passkey's record", { credentialId: attacker.credentialId }, "not_trusted"],
		] as const) {
			expect(await fresh([{ ...first.record, ...lie }]), name).toBe(expected);
			// Cloud checks a record against the passkey it stores before keeping it, so a stolen session can't plant one that stops unlocks
			if (expected === "bad_signature") expect(await code(() => verifyUnlockRecord({ record: untrusted({ ...first.record, ...lie }), publicKeyCose: env.passkey.publicKeyCose, rp: RP })), name).toBe(expected);
		}
		expect(await verifyUnlockRecord({ record: untrusted(first.record), publicKeyCose: env.passkey.publicKeyCose, rp: RP })).toEqual(first.record);
	});

	test("with nothing trusted left, the browser is told to link again from a computer", async () => {
		const env = await linked();
		const gone = present(env.desk, env.server).map((m) => ({ ...m, gone: true }));
		expect(await outcome(unlock(env, env.desk, { known: gone, endorsements: [] }))).toBe("not_trusted");
	});
});

describe("sessions", () => {
	interface Ends {
		client: Session;
		/** the computer as the browser's door verified it */
		computer: VerifiedComputer;
		daemon: Session;
		/** what each end's dispatch got */
		toDaemon: unknown[];
		toClient: unknown[];
		/** every receive on each end, settled to its value or error */
		daemonReceives: Array<Promise<unknown>>;
		clientReceives: Array<Promise<unknown>>;
		relay: ReturnType<typeof lyingRelay>;
	}

	/** a linked computer alone, and what Cloud shows a browser of it */
	async function linked(algorithm: "ES256" | "Ed25519" = "Ed25519") {
		const env = await setup(algorithm);
		const proof = await link(env.cloud, env.trust, present(env.desk));
		return { ...env, proof, endorsements: [Verified.expect(proof, "link_approval").endorsement] as unknown[], passkeys: [{ credentialId: env.passkey.credentialId, publicKeyCose: env.passkey.publicKeyCose }] as unknown[] };
	}
	type Linked = Awaited<ReturnType<typeof linked>>;

	/** both ends over a relay that may lie; resolves once both sessions exist */
	async function open(env: Linked, tamper: Tamper = tampers.honest()): Promise<Ends> {
		const { desk, trust } = env;
		const relay = lyingRelay(tamper);
		const toDaemon: unknown[] = [];
		const toClient: unknown[] = [];
		const daemonReceives: Array<Promise<unknown>> = [];
		const clientReceives: Array<Promise<unknown>> = [];
		const send = (end: { send(frame: string): void }) => (message: object) => end.send(JSON.stringify(message));

		const daemon = new Promise<Session>((resolve, reject) => {
			let step: "hello" | "auth" | "frames" = "hello";
			let pending: Awaited<ReturnType<typeof respondToSession>>["pending"];
			let session: Session | null = null;
			const early: string[] = [];
			relay.daemon.onFrame(async (raw) => {
				try {
					if (step === "hello") {
						step = "auth";
						const answer = await respondToSession({ hello: untrusted(JSON.parse(raw)), computerId: desk.computerId, identityKey: desk.privateKey, daemonKey: desk.key, members: present(desk), trust: trust.trust });
						pending = answer.pending;
						send(relay.daemon)(answer.daemonHello);
					} else if (step === "auth") {
						step = "frames";
						({ session } = await pending.authenticate({ auth: untrusted(JSON.parse(raw)), trust: trust.trust, issuerKey: async (id) => (id === desk.computerId ? desk.key : null), passesNotBefore: 0, computerId: desk.computerId, identityKey: desk.privateKey, dispatch: (body) => toDaemon.push(body), transmit: send(relay.daemon), now: NOW }));
						for (const frame of early.splice(0)) daemonReceives.push(session!.receive(untrusted(JSON.parse(frame)), NOW).catch((e) => e));
						resolve(session!);
					} else if (session) {
						daemonReceives.push(session.receive(untrusted(JSON.parse(raw)), NOW).catch((e) => e));
					} else {
						early.push(raw);
					}
				} catch (err) {
					reject(err);
				}
			});
		});

		const { hello, pending } = await startSession(desk.computerId);
		const [listing] = await readListings(untrusted([desk.listing()]));
		let session: Session | null = null;
		let computer: VerifiedComputer | null = null;
		const early: string[] = [];
		const client = new Promise<Session>((resolve, reject) => {
			let answered = false;
			relay.client.onFrame(async (raw) => {
				if (!answered) {
					answered = true;
					try {
						({ session, computer } = await pending.finish({
							daemonHello: untrusted(JSON.parse(raw)),
							listing: listing!,
							known: [],
							unlock: { touch: { passkeys: untrusted(env.passkeys), endorsements: untrusted(env.endorsements), unlocks: untrusted([]), rp: RP } },
							dispatch: (body) => toClient.push(body),
							transmit: send(relay.client),
							now: NOW,
						}));
						for (const frame of early.splice(0)) await session.receive(untrusted(JSON.parse(frame)), NOW);
						resolve(session);
					} catch (err) {
						reject(err);
					}
				} else if (session) {
					clientReceives.push(session.receive(untrusted(JSON.parse(raw)), NOW).catch((e) => e));
				} else {
					early.push(raw);
				}
			});
		});
		send(relay.client)(hello);
		const [c, d] = await Promise.all([client, daemon]);
		return { client: c, computer: computer!, daemon: d, toDaemon, toClient, daemonReceives, clientReceives, relay };
	}

	/** waits for every relay delivery and every receive it started */
	const settle = async (ends: Ends) => {
		await ends.relay.idle();
		await Promise.all([...ends.daemonReceives, ...ends.clientReceives]);
		await ends.relay.idle();
	};

	test("messages and heartbeats go both ways once both ends are ready", async () => {
		const ends = await open(await linked());
		await settle(ends);
		expect(ends.client.ready && ends.daemon.ready).toBe(true);
		await ends.client.send({ id: "1", action: "files:list", params: { path: "/" } });
		await ends.client.heartbeat(NOW + 1_000);
		await ends.daemon.send({ id: "1", result: ["a.txt"] });
		await ends.daemon.heartbeat(NOW + 1_000);
		await settle(ends);
		expect(ends.toDaemon).toEqual([{ id: "1", action: "files:list", params: { path: "/" } }]);
		expect(ends.toClient).toEqual([{ id: "1", result: ["a.txt"] }]);
		expect(ends.client.closed || ends.daemon.closed).toBe(false);
		expect(ends.daemon.idle(NOW + 45_001)).toBe(true);
		expect(ends.daemon.idle(NOW + 1_000)).toBe(false);
	});

	test("nothing is sent before the other end's ready", async () => {
		// the relay drops everything the daemon sends after its hello: the client never hears its ready
		const ends = await open(await linked(), (frame, from, i) => (from === "daemon" && i > 0 ? [] : [frame]));
		await settle(ends);
		expect(ends.client.ready).toBe(false);
		expect(await code(() => ends.client.send({ id: "1" }))).toBe("bad_proof");
		expect(ends.toDaemon).toEqual([]);
	});

	// client frames through the relay: 0 hello, 1 auth, 2 ready, then messages from 3
	test.each([
		["reordered", tampers.swapWithNext("client", 3)],
		["duplicated", tampers.duplicate("client", 3)],
		["dropped", tampers.drop("client", 3)],
		["injected", tampers.inject("client", 3, JSON.stringify({ type: "session:frame", seq: 1, ciphertext: base64UrlEncode(new Uint8Array(40)) }))],
		["a dropped ready", tampers.drop("client", 2)],
	] as const)("a %s frame closes the session for good", async (_, tamper) => {
		const ends = await open(await linked(), tamper);
		await settle(ends);
		const sent = [{ n: 0 }, { n: 1 }, { n: 2 }];
		// a send may be refused once the session closes; what matters is what the daemon took
		await Promise.allSettled(sent.map((body) => ends.client.send(body)));
		await settle(ends);
		expect(ends.daemon.closed).toBe(true);
		expect(ends.toDaemon.length).toBeLessThan(sent.length);
		// whatever got through came in order, once each
		expect(ends.toDaemon).toEqual(sent.slice(0, ends.toDaemon.length));
	});

	test("frames decrypting at once are taken in order: a stale copy closes the session before the next frame counts", async () => {
		// the relay holds the client's messages (from frame 3) so the test can deliver them all at once
		const held: string[] = [];
		const ends = await open(await linked(), (frame, from, i) => (from === "client" && i >= 3 ? (held.push(frame), []) : [frame]));
		await settle(ends);
		await Promise.all([ends.client.send({ n: 0 }), ends.client.send({ n: 1 })]);
		const [first, second] = held.map((f) => untrusted(JSON.parse(f)));
		const results = await Promise.allSettled([ends.daemon.receive(first!, NOW), ends.daemon.receive(first!, NOW), ends.daemon.receive(second!, NOW)]);
		expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "rejected"]);
		expect(ends.toDaemon).toEqual([{ n: 0 }]);
		expect(ends.daemon.closed).toBe(true);
		expect(await code(() => ends.daemon.send({ n: 2 }))).toBe("bad_proof");
	});

	test("a corrupted frame and a good one behind it: neither is dispatched", async () => {
		const corrupt = (frame: string) => {
			const f = JSON.parse(frame) as { ciphertext: string };
			return JSON.stringify({ ...f, ciphertext: base64UrlEncode(new Uint8Array(40).fill(1)) });
		};
		const ends = await open(await linked(), tampers.rewrite("client", 3, corrupt));
		await settle(ends);
		await Promise.all([ends.client.send({ n: 0 }), ends.client.send({ n: 1 })]);
		await settle(ends);
		expect(ends.toDaemon).toEqual([]);
		expect(ends.daemon.closed).toBe(true);
	});

	test("a daemon answers only a hello for itself, and only while it's linked", async () => {
		const { desk, trust } = await linked();
		const { hello } = await startSession(fill(7));
		const answer = (h: unknown, t: LinkTrust) => respondToSession({ hello: untrusted(h), computerId: desk.computerId, identityKey: desk.privateKey, daemonKey: desk.key, members: present(desk), trust: t });
		expect(await code(() => answer(hello, trust.trust))).toBe("wrong_target");
		const own = await startSession(desk.computerId);
		expect(await code(() => answer(own.hello, { passkeys: [], rp: RP }))).toBe("wrong_target");
	});

	test("a session touch counts only for a passkey the link trusts now, and for the browser key it asks a pass for", async () => {
		const { desk, trust, passkey } = await linked();
		const own = await startSession(desk.computerId);
		const { daemonHello, pending } = await respondToSession({ hello: untrusted(own.hello), computerId: desk.computerId, identityKey: desk.privateKey, daemonKey: desk.key, members: present(desk), trust: trust.trust });
		const transcript: SessionTranscript = {
			computerId: desk.computerId,
			daemonKey: desk.key,
			daemonNonce: daemonHello.daemonNonce,
			clientX25519: own.hello.x25519,
			clientMlKem: own.hello.mlKem,
			daemonX25519: daemonHello.x25519,
			mlKemCiphertext: daemonHello.mlKemCiphertext,
			membersDigest: await membersDigest(daemonHello.members),
		};
		const assertion = await passkey.assert(await purposeChallenge(await sessionPurpose(transcript, BROWSER_KEY)), ORIGIN);
		// the passkey stopped counting between the hello and the touch
		const removed: LinkTrust = { passkeys: [], rp: RP };
		const noop = { dispatch: () => undefined, transmit: () => undefined, now: NOW, issuerKey: async () => null, passesNotBefore: 0, computerId: desk.computerId, identityKey: desk.privateKey };
		const auth = untrusted({ type: "session:auth", assertion, browserKey: BROWSER_KEY });
		expect(await code(() => pending.authenticate({ auth, trust: removed, ...noop }))).toBe("wrong_target");
		// a handshake is used once
		expect(await code(() => pending.authenticate({ auth, trust: trust.trust, ...noop }))).toBe("bad_proof");
		const proof = await verifySessionTouch({ transcript, assertion: untrusted(assertion), browserKey: untrusted(BROWSER_KEY), trust: trust.trust });
		expect(Verified.expect(proof, "session")).toMatchObject({ credentialId: passkey.credentialId, browserKey: BROWSER_KEY });
		// the touch covers the browser key it asks a pass for
		expect(await code(() => verifySessionTouch({ transcript, assertion: untrusted(assertion), browserKey: untrusted(fill(5, 65)), trust: trust.trust }))).toBe("bad_signature");
	});

	test("a link touch never opens a session", async () => {
		const { desk, trust, proof } = await linked("ES256");
		const transcript: SessionTranscript = { computerId: desk.computerId, daemonKey: desk.key, daemonNonce: fill(8), clientX25519: fill(9), clientMlKem: base64UrlEncode(new Uint8Array(1184).fill(10)), daemonX25519: fill(11), mlKemCiphertext: base64UrlEncode(new Uint8Array(1088).fill(12)), membersDigest: fill(13) };
		const endorsement = Verified.expect(proof, "link_approval").endorsement;
		expect(await code(() => verifySessionTouch({ transcript, assertion: untrusted(endorsement.assertion), browserKey: untrusted(BROWSER_KEY), trust: trust.trust }))).toBe("bad_signature");
	});

	test("a lying Cloud listing its own key for your passkey opens no session", async () => {
		const env = await linked();
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		env.passkeys = [{ credentialId: env.passkey.credentialId, publicKeyCose: attacker.publicKeyCose }];
		await expect(open(env)).rejects.toMatchObject({ code: "bad_signature" });
	});
});

describe("MCP grants", () => {
	test("a grant works only for its computer, its time and a passkey the link trusts now", async () => {
		const { cloud, trust, passkey, desk } = await setup();
		await link(cloud, trust, present(desk));
		const grant = { grantId: fill(5), computerId: desk.computerId, clientName: "Claude", scopes: ["files:read"], expiresAt: NOW + 86_400_000 };
		const signed = { grant, credentialId: passkey.credentialId, assertion: await passkey.assert(await purposeChallenge({ kind: "mcp_grant", grant }), ORIGIN) };
		const check = (over: Partial<{ signed: unknown; computerId: string; now: number; trust: LinkTrust }> = {}) =>
			verifyMcpGrant({ signed: untrusted(over.signed ?? signed), trust: over.trust ?? trust.trust, computerId: over.computerId ?? desk.computerId, now: over.now ?? NOW });
		expect(Verified.expect(await check(), "mcp_grant").grant.scopes).toEqual(["files:read"]);
		expect(await code(() => check({ computerId: fill(7) }))).toBe("wrong_target");
		expect(await code(() => check({ now: grant.expiresAt }))).toBe("expired");
		expect(await code(() => check({ trust: { passkeys: [], rp: RP } }))).toBe("wrong_target");
		expect(await code(() => check({ signed: { ...signed, grant: { ...grant, scopes: ["files:read", "files:write"] } } }))).toBe("bad_signature");
		const forever = { ...grant, expiresAt: NOW + 91 * 86_400_000 };
		const signedForever = { grant: forever, credentialId: passkey.credentialId, assertion: await passkey.assert(await purposeChallenge({ kind: "mcp_grant", grant: forever }), ORIGIN) };
		expect(await code(() => check({ signed: signedForever }))).toBe("malformed");
	});
});
