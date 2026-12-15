// The Cloud trust contract end to end with real passkeys and a Cloud that
// lies: a link pins exactly the passkey that was touched, through any lie the
// Worker, D1 or the relay could tell; a browser reaches only a computer its
// passkey linked, and a session carries nothing the relay changed; an MCP
// grant works only for its computer, scopes and time.
import { afterEach, describe, expect, test } from "bun:test";
import { base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import {
	approveDevice,
	CloudContractError,
	computerIdOf,
	decode,
	deviceApprovalInfo,
	deviceStartAnswer,
	MeshKey,
	type MeshState,
	openMeshRotation,
	PendingLink,
	BROWSER_PASS_MS,
	purposeChallenge,
	readApprovalFragment,
	readJsonResponse,
	readListings,
	respondToSession,
	SealKey,
	sealMeshRotation,
	settleMesh,
	supersededAfter,
	type Session,
	type SessionTranscript,
	startSession,
	untrusted,
	Verified,
	type VerifiedComputer,
	type VerifiedLinkApproval,
	type VerifiedLinkRecord,
	verifyComputer,
	verifyLinkAnswer,
	verifyLinkRecord,
	verifyMcpGrant,
	verifySessionTouch,
} from "@mileniumhq/paperapi/cloud/trust";
import { everyLie, expectTrustUnchanged, installPasskeys, lies, lyingCloud, lyingRelay, meshOfItsOwn, type LyingCloud, type Tamper, tampers, VirtualPasskey } from "../src/lyingCloud";

const ORIGIN = "https://app.paperboard.dev";
const CLOUD = "https://api.paperboard.dev";
const RP = { rpId: "app.paperboard.dev", origins: [ORIGIN] };
const NOW = 1_800_000_000_000;
const fill = (byte: number, length = 32) => base64UrlEncode(new Uint8Array(length).fill(byte));
/** a browser key is only bytes to a touch: any 65 do */
const BROWSER_KEY = fill(4, 65);
const recordOf = (r: VerifiedLinkRecord) => Verified.expect(r, "link_record").record;

async function code(run: () => unknown): Promise<string> {
	try {
		await run();
	} catch (err) {
		if (err instanceof CloudContractError) return err.code;
		throw err;
	}
	throw new Error("expected a refusal");
}

/** a computer's trust, kept the only way the trust store may: from the mesh key's transitions */
class Trust {
	constructor(public state: MeshState) {}
	read = () => recordOf(this.state.record);
	async link(proof: VerifiedLinkApproval, accountId = "acct_1"): Promise<void> {
		this.state = { ...this.state, record: await this.state.meshKey.link(this.state.record, proof, accountId) };
	}
}

/** an honest Worker's device approval routes, holding one approval */
function deviceRoutes(passkeys: () => Array<{ credentialId: string; publicKeyCose: string }>) {
	let approval: { approvalId: string; nonce: string; secretHash: string; meshId: string | null; deviceName: string; link?: unknown; assertion?: unknown } | null = null;
	return {
		"POST /v1/device/start": (body: unknown) => {
			const start = body as { deviceName: string; secretHash: string; meshId?: string };
			approval = { approvalId: fill(4), nonce: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))), secretHash: start.secretHash, meshId: start.meshId ?? null, deviceName: start.deviceName };
			return { approvalId: approval.approvalId, pollToken: fill(5), expiresAt: Date.now() + 600_000 };
		},
		"GET /v1/device/info": () => ({ approvalId: approval!.approvalId, deviceName: approval!.deviceName, kind: approval!.meshId ? "desktop" : "mobile", nonce: approval!.nonce, expiresAt: Date.now() + 600_000, meshId: approval!.meshId, secretHash: approval!.secretHash }),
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

/** the link touch: daemon start → desktop → page touch → poll → the daemon's check */
async function approve(cloud: LyingCloud, meshId: string, pending?: PendingLink): Promise<VerifiedLinkApproval> {
	const local = pending ?? (await PendingLink.create({ meshId, cloudOrigin: CLOUD, appOrigin: ORIGIN, now: NOW }));
	const started = decode(deviceStartAnswer, await call(cloud, "POST /v1/device/start", { deviceName: "Desk", kind: "desktop", secretHash: local.secretHash, meshId }));
	// the page, opened at the URL the desktop built, with the secret in its fragment
	const page = await readApprovalFragment(`#${local.fragment}`);
	const info = decode(deviceApprovalInfo, await call(cloud, "GET /v1/device/info"));
	const approved = await approveDevice({ approval: page, approvalId: started.approvalId, info, passkeys: (credentialId) => call(cloud, "POST /v1/device/passkeys", { credentialId }), rp: RP });
	await call(cloud, "POST /v1/device/approve", { approvalId: started.approvalId, ...approved });
	// the desktop hands the poll answer to its daemon untouched
	return verifyLinkAnswer({ pending: local, answer: await call(cloud, "POST /v1/device/poll"), now: NOW });
}

/** the whole link, ending in the trust store's transition */
async function link(cloud: LyingCloud, trust: Trust): Promise<VerifiedLinkApproval> {
	const proof = await approve(cloud, trust.state.meshKey.meshId);
	await trust.link(proof);
	return proof;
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
	return { passkey, cloud, trust: new Trust(await MeshKey.create()), list: (p: Listed[]) => (listed = p) };
}

describe("linking", () => {
	test.each(["ES256", "Ed25519"] as const)("one %s touch pins exactly that passkey", async (algorithm) => {
		const { passkey, cloud, trust } = await setup(algorithm);
		await link(cloud, trust);
		expect(trust.read()).toMatchObject({ epoch: 1, linked: { cloudOrigin: CLOUD, appOrigin: ORIGIN, accountId: "acct_1" }, controllers: [{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }] });
	});

	test("an RS256 passkey links nothing", async () => {
		const { cloud, trust } = await setup("RS256");
		expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust))).toMatchObject({ code: "unsupported_algorithm" });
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
			const { cloud, trust } = await setup();
			// an earlier genuine link on another mesh, for the replay to reuse
			await link(cloud, new Trust(await MeshKey.create()));
			cloud.lie("POST /v1/device/poll", lie);
			const error = await expectTrustUnchanged(trust.read, () => link(cloud, trust));
			expect(error, name).toBeInstanceOf(Error);
		}
	});

	test("Cloud can't put its own key in by listing it for your passkey, or by answering with its own touch", async () => {
		const { cloud, trust, passkey, list } = await setup();
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		// the page sees Cloud's key for your credential fail against your fresh touch
		list([{ credentialId: passkey.credentialId, publicKeyCose: attacker.publicKeyCose }]);
		expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust))).toMatchObject({ code: "bad_signature" });

		const owner = { credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose };
		const other = { credentialId: attacker.credentialId, publicKeyCose: attacker.publicKeyCose };
		for (const response of [[other], [owner, other]]) {
			list(response);
			expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust))).toMatchObject({ code: "wrong_target" });
		}

		// Cloud makes a complete answer with its own passkey: it has no S, so no proof
		const fresh = await setup();
		const meshId = fresh.trust.state.meshKey.meshId;
		fresh.cloud.lie("POST /v1/device/poll", async (honest) => {
			const body = honest.body as { approvalId: string; nonce: string };
			const local = await readApprovalFragment(`pb1.${fill(1)}.${meshId}`);
			const challenge = await purposeChallenge({ kind: "link", approvalId: body.approvalId, nonce: body.nonce, secretHash: local.secretHash, meshId });
			return { status: 200, body: { ...body, credentialId: attacker.credentialId, publicKeyCose: attacker.publicKeyCose, assertion: await attacker.assert(challenge, ORIGIN), proof: fill(3) } };
		});
		expect(await expectTrustUnchanged(fresh.trust.read, () => link(fresh.cloud, fresh.trust))).toMatchObject({ code: "bad_proof" });
	});

	test("an approval Cloud swapped for another device is refused before any touch", async () => {
		const { cloud, trust, passkey } = await setup();
		cloud.lie("GET /v1/device/info", lies.set("secretHash", fill(6)));
		const before = passkey.signCount;
		expect(await expectTrustUnchanged(trust.read, () => link(cloud, trust))).toMatchObject({ code: "wrong_target" });
		expect(passkey.signCount).toBe(before);
	});

	test("Cloud replaying a genuine answer gets nothing: the secret is used up", async () => {
		const { cloud, trust } = await setup();
		const pending = await PendingLink.create({ meshId: trust.state.meshKey.meshId, cloudOrigin: CLOUD, appOrigin: ORIGIN, now: NOW });
		await trust.link(await approve(cloud, trust.state.meshKey.meshId, pending));
		const answer = await call(cloud, "POST /v1/device/poll");
		expect(await expectTrustUnchanged(trust.read, () => verifyLinkAnswer({ pending, answer, now: NOW }))).toMatchObject({ code: "bad_proof" });
	});

	test("a touch for one mesh can't link another", async () => {
		const { cloud, trust } = await setup();
		const proof = await approve(cloud, (await MeshKey.create()).meshKey.meshId);
		expect(await expectTrustUnchanged(trust.read, () => trust.link(proof))).toMatchObject({ code: "wrong_target" });
	});

	test("another passkey adds to the controllers, whatever account Cloud names", async () => {
		const { cloud, trust, passkey, list } = await setup();
		await link(cloud, trust);
		const second = await VirtualPasskey.create("Ed25519", RP.rpId);
		cleanups.push(installPasskeys([second], ORIGIN));
		list([{ credentialId: second.credentialId, publicKeyCose: second.publicKeyCose }]);
		// Cloud lies about the account: a real touch still only adds its passkey
		await trust.link(await approve(cloud, trust.state.meshKey.meshId), "acct_2");
		const both = [passkey.credentialId, second.credentialId].sort();
		expect(trust.read()).toMatchObject({ epoch: 2, linked: { accountId: "acct_2" } });
		expect(trust.read().controllers.map((c) => c.credentialId)).toEqual(both);

		// touching a trusted passkey again keeps the rest
		await trust.link(await approve(cloud, trust.state.meshKey.meshId), "acct_3");
		expect(trust.read().controllers.map((c) => c.credentialId)).toEqual(both);
	});
});

describe("removed passkeys", () => {
	/** a mesh trusting passkeys A and B, and a way to touch new ones */
	async function twoPasskeys() {
		const env = await setup();
		await link(env.cloud, env.trust);
		const touch = async () => {
			const passkey = await VirtualPasskey.create("Ed25519", RP.rpId);
			cleanups.push(installPasskeys([passkey], ORIGIN));
			env.list([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]);
			return { passkey, proof: await approve(env.cloud, env.trust.state.meshKey.meshId) };
		};
		const b = await touch();
		await env.trust.link(b.proof);
		return { ...env, a: env.passkey, b: b.passkey, touch };
	}
	const ids = (r: VerifiedLinkRecord) => recordOf(r).controllers.map((c) => c.credentialId);

	test("a removal holds against a concurrent add, tied or not, in either merge order", async () => {
		const { trust, a, b, touch } = await twoPasskeys();
		const { meshKey, record: start } = trust.state;
		const removedB = await meshKey.removePasskey(start, b.credentialId);
		const c = await touch();
		const d = await touch();
		const addedC = await meshKey.link(start, c.proof, "acct_1");
		const addedCD = await meshKey.link(addedC, d.proof, "acct_1");

		// not a tie: the add went further, and still loses B
		const xy = await meshKey.merge(removedB, addedCD);
		const yx = await meshKey.merge(addedCD, removedB);
		expect(Verified.expect(xy, "link_record")).toEqual(Verified.expect(yx, "link_record"));
		expect(ids(xy)).toEqual([a.credentialId, c.passkey.credentialId, d.passkey.credentialId].sort());
		expect(recordOf(xy).removed.map((r) => r.credentialId)).toEqual([b.credentialId]);

		// a tie keeps what both trust, which isn't B either
		const tie = await meshKey.merge(removedB, addedC);
		expect(Verified.expect(tie, "link_record")).toEqual(Verified.expect(await meshKey.merge(addedC, removedB), "link_record"));
		expect(ids(tie)).toEqual([a.credentialId]);

		// and a later edit on the side that never saw the removal can't bring B back either
		const further = await meshKey.removePasskey(addedCD, c.passkey.credentialId);
		expect(ids(await meshKey.merge(xy, further))).not.toContain(b.credentialId);
		expect(ids(await meshKey.merge(further, removedB))).not.toContain(b.credentialId);
	});

	test("Cloud replaying an old record that still trusts the passkey restores nothing", async () => {
		const { trust, b, touch } = await twoPasskeys();
		const before = trust.state.record;
		const fork = await trust.state.meshKey.link(before, (await touch()).proof, "acct_1");
		const forkFurther = await trust.state.meshKey.link(fork, (await touch()).proof, "acct_1");
		trust.state = { ...trust.state, record: await trust.state.meshKey.merge(await trust.state.meshKey.removePasskey(before, b.credentialId), forkFurther) };
		const stored = [before, fork, forkFurther].map((r) => structuredClone(Verified.expect(r, "link_record")));
		const cloud = lyingCloud({ "GET /v1/mesh/record": () => stored.shift() });
		cleanups.push(() => cloud.close());
		for (let i = 0; i < 3; i++) {
			await expectTrustUnchanged(trust.read, async () => {
				const record = await verifyLinkRecord({ signed: await call(cloud, "GET /v1/mesh/record"), meshKey: trust.state.meshKey });
				const settled = await settleMesh({ ...trust.state, removedHere: [], endorsement: null }, { meshKey: trust.state.meshKey, record, removedHere: [], endorsement: null });
				expect(settled.kept).toBe("current");
				trust.state = settled;
			});
		}
		expect(trust.read().controllers.map((c) => c.credentialId)).not.toContain(b.credentialId);
	});

	test("a removed passkey comes back only through a new touch, and stays back", async () => {
		const { cloud, trust, b, list } = await twoPasskeys();
		const { meshKey } = trust.state;
		const start = trust.state.record;
		const removed = await meshKey.removePasskey(start, b.credentialId);
		trust.state = { ...trust.state, record: removed };
		list([{ credentialId: b.credentialId, publicKeyCose: b.publicKeyCose }]);
		await link(cloud, trust);
		const back = trust.state.record;
		expect(ids(back)).toContain(b.credentialId);
		// the old removal names the old add, not this one: merging with it, or with a record from before it, keeps B
		expect(await meshKey.merge(back, removed)).toBe(back);
		expect(await meshKey.merge(start, back)).toBe(back);
		// removed again, a computer that never saw any of it and went further can't restore the first add
		const again = await meshKey.removePasskey(back, b.credentialId);
		let stale = start;
		for (let i = 0; i < 4; i++) stale = await meshKey.link(stale, await approve(cloud, meshKey.meshId), "acct_1");
		expect(recordOf(stale).epoch).toBeGreaterThan(recordOf(again).epoch);
		expect(ids(await meshKey.merge(again, stale))).not.toContain(b.credentialId);
		expect(ids(await meshKey.merge(stale, again))).not.toContain(b.credentialId);
	});
});

test("a Cloud value can't stand in for a proof, at compile time or at run time", async () => {
	const trust = new Trust(await MeshKey.create());
	const lookalike = { controller: { credentialId: fill(1), publicKeyCose: fill(2) }, meshId: trust.state.meshKey.meshId, endorsement: {}, target: { cloudOrigin: CLOUD, appOrigin: ORIGIN } };
	// @ts-expect-error a decoded Cloud answer isn't Verified
	expect(await expectTrustUnchanged(trust.read, () => trust.link(lookalike))).toMatchObject({ code: "bad_proof" });
	// @ts-expect-error an Untrusted value can't be read before a codec decodes it
	expect(untrusted(lookalike).controller).toBeDefined();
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

	/** a linked computer: its identity, Cloud's listing of it and its mesh */
	async function computer(passkey: VirtualPasskey, trust: Trust, endorsement: unknown) {
		const identity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
		const daemonKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey)));
		const { meshKey } = trust.state;
		const computerId = await computerIdOf(daemonKey);
		return {
			computerId,
			identity,
			daemonKey,
			listing: { computerId, meshId: meshKey.meshId, identityPublicKey: daemonKey, memberCert: await meshKey.certifyMember(computerId, daemonKey, "Desk"), name: "Desk", os: "linux", arch: "x64", online: true },
			mesh: { meshId: meshKey.meshId, meshPublicKey: meshKey.publicKey, linkRecord: Verified.expect(trust.state.record, "link_record"), endorsements: [endorsement] },
			passkeys: [{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }],
		};
	}

	/** what a browser reads of Cloud's listing: only what the door certified */
	async function listed(computers: unknown[], meshes: unknown[], superseded: readonly string[] = []) {
		return readListings({ computers: untrusted(computers), meshes: untrusted(meshes), superseded });
	}
	async function listingOf(desk: { listing: unknown; mesh: unknown }) {
		const [listing] = await listed([desk.listing], [desk.mesh]);
		if (!listing) throw new Error("not listed");
		return listing;
	}

	/** both ends over a relay that may lie; resolves once both sessions exist */
	async function open(trust: Trust, desk: Awaited<ReturnType<typeof computer>>, tamper: Tamper = tampers.honest()): Promise<Ends> {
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
						const answer = await respondToSession({ hello: untrusted(JSON.parse(raw)), computerId: desk.computerId, identityKey: desk.identity.privateKey, daemonKey: desk.daemonKey, record: trust.state.record });
						pending = answer.pending;
						send(relay.daemon)(answer.daemonHello);
					} else if (step === "auth") {
						step = "frames";
						session = await pending.authenticate({ auth: untrusted(JSON.parse(raw)), record: trust.state.record, meshPublicKey: trust.state.meshKey.publicKey, issuePass: (proof) => trust.state.meshKey.browserPass(proof, trust.state.record, NOW), dispatch: (body) => toDaemon.push(body), transmit: send(relay.daemon), now: NOW });
						for (const frame of early.splice(0)) daemonReceives.push(session.receive(untrusted(JSON.parse(frame)), NOW).catch((e) => e));
						resolve(session);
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
							listing: await listingOf(desk),
							unlock: { touch: { passkeys: untrusted(desk.passkeys), rp: RP } },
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

	async function linked(algorithm: "ES256" | "Ed25519" = "Ed25519") {
		const env = await setup(algorithm);
		const proof = await link(env.cloud, env.trust);
		const desk = await computer(env.passkey, env.trust, Verified.expect(proof, "link_approval").endorsement);
		return { ...env, desk, proof };
	}

	test("messages and heartbeats go both ways once both ends are ready", async () => {
		const { trust, desk } = await linked();
		const ends = await open(trust, desk);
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
		const { trust, desk } = await linked();
		// the relay drops everything the daemon sends after its hello: the client never hears its ready
		const ends = await open(trust, desk, (frame, from, i) => (from === "daemon" && i > 0 ? [] : [frame]));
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
		const { trust, desk } = await linked();
		const ends = await open(trust, desk, tamper);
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
		const { trust, desk } = await linked();
		// the relay holds the client's messages (from frame 3) so the test can deliver them all at once
		const held: string[] = [];
		const ends = await open(trust, desk, (frame, from, i) => (from === "client" && i >= 3 ? (held.push(frame), []) : [frame]));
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
		const { trust, desk } = await linked();
		const corrupt = (frame: string) => {
			const f = JSON.parse(frame) as { ciphertext: string };
			return JSON.stringify({ ...f, ciphertext: base64UrlEncode(new Uint8Array(40).fill(1)) });
		};
		const ends = await open(trust, desk, tampers.rewrite("client", 3, corrupt));
		await settle(ends);
		await Promise.all([ends.client.send({ n: 0 }), ends.client.send({ n: 1 })]);
		await settle(ends);
		expect(ends.toDaemon).toEqual([]);
		expect(ends.daemon.closed).toBe(true);
	});

	test("a daemon answers only a hello for itself, and only while its mesh is linked", async () => {
		const { trust, desk } = await linked();
		const { hello } = await startSession(fill(7));
		expect(await code(() => respondToSession({ hello: untrusted(hello), computerId: desk.computerId, identityKey: desk.identity.privateKey, daemonKey: desk.daemonKey, record: trust.state.record }))).toBe("wrong_target");
		const unlinked = await trust.state.meshKey.unlink(trust.state.record);
		const own = await startSession(desk.computerId);
		expect(await code(() => respondToSession({ hello: untrusted(own.hello), computerId: desk.computerId, identityKey: desk.identity.privateKey, daemonKey: desk.daemonKey, record: unlinked }))).toBe("wrong_target");
	});

	test("a session touch counts only for the mesh's current controllers", async () => {
		const { trust, desk, passkey } = await linked();
		const own = await startSession(desk.computerId);
		const { daemonHello, pending } = await respondToSession({ hello: untrusted(own.hello), computerId: desk.computerId, identityKey: desk.identity.privateKey, daemonKey: desk.daemonKey, record: trust.state.record });
		const transcript: SessionTranscript = {
			computerId: desk.computerId,
			daemonKey: desk.daemonKey,
			daemonNonce: daemonHello.daemonNonce,
			clientX25519: own.hello.x25519,
			clientMlKem: own.hello.mlKem,
			daemonX25519: daemonHello.x25519,
			mlKemCiphertext: daemonHello.mlKemCiphertext,
		};
		const assertion = await passkey.assert(await purposeChallenge({ kind: "session", transcript, browserKey: BROWSER_KEY }), ORIGIN);
		// the passkey was unlinked between the hello and the touch
		const unlinked = await trust.state.meshKey.unlink(trust.state.record);
		const noop = { dispatch: () => undefined, transmit: () => undefined, now: NOW, meshPublicKey: trust.state.meshKey.publicKey, issuePass: async () => null };
		const auth = untrusted({ type: "session:auth", assertion, browserKey: BROWSER_KEY });
		expect(await code(() => pending.authenticate({ auth, record: unlinked, ...noop }))).toBe("wrong_target");
		// a handshake is used once
		expect(await code(() => pending.authenticate({ auth, record: trust.state.record, ...noop }))).toBe("bad_proof");
		const proof = await verifySessionTouch({ transcript, assertion: untrusted(assertion), browserKey: untrusted(BROWSER_KEY), record: trust.state.record });
		expect(Verified.expect(proof, "session")).toMatchObject({ credentialId: passkey.credentialId, browserKey: BROWSER_KEY });
		// the touch covers the browser key it asks a pass for
		expect(await code(() => verifySessionTouch({ transcript, assertion: untrusted(assertion), browserKey: untrusted(fill(5, 65)), record: trust.state.record }))).toBe("bad_signature");
		// and the pass names it, the passkey and the mesh, for as long as a pass lasts
		const pass = (await trust.state.meshKey.browserPass(proof, trust.state.record, NOW))!;
		expect(pass).toMatchObject({ meshId: trust.state.meshKey.meshId, credentialId: passkey.credentialId, browserKey: BROWSER_KEY, expiresAt: NOW + BROWSER_PASS_MS });
		// a mesh that no longer trusts the passkey gives none
		expect(await code(() => trust.state.meshKey.browserPass(proof, unlinked, NOW))).toBe("wrong_target");
	});

	test("a link touch never opens a session", async () => {
		const { trust, desk, proof } = await linked("ES256");
		const transcript: SessionTranscript = { computerId: desk.computerId, daemonKey: desk.daemonKey, daemonNonce: fill(8), clientX25519: fill(9), clientMlKem: base64UrlEncode(new Uint8Array(1184).fill(10)), daemonX25519: fill(11), mlKemCiphertext: base64UrlEncode(new Uint8Array(1088).fill(12)) };
		const endorsement = Verified.expect(proof, "link_approval").endorsement;
		expect(await code(() => verifySessionTouch({ transcript, assertion: untrusted(endorsement.assertion), browserKey: untrusted(BROWSER_KEY), record: trust.state.record }))).toBe("bad_signature");
	});

	test("a browser reaches the computer its passkey linked, and nothing Cloud swaps", async () => {
		const { trust, desk, passkey } = await linked();
		// a real handshake for desk, answered by whichever identity key holds the line
		const handshake = async (identityKey: CryptoKey) => {
			const own = await startSession(desk.computerId);
			const { daemonHello } = await respondToSession({ hello: untrusted(own.hello), computerId: desk.computerId, identityKey, daemonKey: desk.daemonKey, record: trust.state.record });
			const transcript: SessionTranscript = {
				computerId: desk.computerId,
				daemonKey: desk.daemonKey,
				daemonNonce: daemonHello.daemonNonce,
				clientX25519: own.hello.x25519,
				clientMlKem: own.hello.mlKem,
				daemonX25519: daemonHello.x25519,
				mlKemCiphertext: daemonHello.mlKemCiphertext,
			};
			return { transcript, helloSignature: daemonHello.signature, assertion: await passkey.assert(await purposeChallenge({ kind: "session", transcript, browserKey: BROWSER_KEY }), ORIGIN) };
		};
		const { transcript, helloSignature, assertion } = await handshake(desk.identity.privateKey);
		const s = {
			transcript,
			helloSignature,
			assertion,
			mesh: desk.mesh as unknown,
			computer: desk.listing as unknown,
			passkeys: desk.passkeys as unknown,
		};
		const check = async (over: Partial<typeof s>) => {
			const o = { ...s, ...over };
			const [listing] = await listed([o.computer], [o.mesh]);
			if (!listing) throw new CloudContractError("wrong_target", "computer", "not listed");
			return verifyComputer({ transcript: o.transcript, helloSignature: o.helloSignature, assertion: o.assertion, browserKey: BROWSER_KEY, passkeys: untrusted(o.passkeys), listing, rp: RP });
		};
		expect(Verified.expect(await check({}), "computer")).toMatchObject({ computerId: desk.computerId, name: "Desk", meshId: trust.state.meshKey.meshId });

		const otherTrust = new Trust(await MeshKey.create());
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		const impostor = await computer(passkey, otherTrust, desk.mesh.endorsements[0]);
		// the impostor answers desk's hello with its own identity key; the touch covers its transcript
		const impostorHello = await handshake(impostor.identity.privateKey);
		for (const over of [
			{ passkeys: [{ credentialId: passkey.credentialId, publicKeyCose: attacker.publicKeyCose }] },
			{ mesh: { ...desk.mesh, meshPublicKey: otherTrust.state.meshKey.publicKey } },
			{ mesh: { ...desk.mesh, endorsements: [] } },
			{ mesh: impostor.mesh, computer: impostor.listing },
			{ computer: { ...desk.listing, memberCert: impostor.listing.memberCert } },
			{ computer: { ...desk.listing, name: "Server" } },
			{ mesh: { ...desk.mesh, linkRecord: impostor.mesh.linkRecord } },
			impostorHello,
			{ transcript: { ...transcript, daemonNonce: fill(99) } },
		]) {
			expect(await check(over).then(() => "accepted", (e) => (e instanceof CloudContractError ? "refused" : String(e)))).toBe("refused");
		}
	});

	test("a browser offers only names and ids the mesh key certified", async () => {
		const { trust, desk, passkey } = await linked();
		const server = await computer(passkey, trust, desk.mesh.endorsements[0]);
		const serverListing = { ...server.listing, name: "Server", memberCert: await trust.state.meshKey.certifyMember(server.computerId, server.daemonKey, "Server") };
		const both = await listed([desk.listing, serverListing], [desk.mesh]);
		expect(both.map((l) => Verified.expect(l, "listing").computer.name)).toEqual(["Desk", "Server"]);
		// Cloud swapping the labels, or naming one computer with another's key, is a lie the door refuses
		expect(await code(() => listed([{ ...desk.listing, name: "Server" }, { ...serverListing, name: "Desk" }], [desk.mesh]))).toBe("bad_signature");
		expect(await code(() => listed([{ ...serverListing, computerId: desk.computerId }], [desk.mesh]))).toBe("wrong_target");
		// one computer listed twice, as if in two places at once
		expect(await code(() => listed([desk.listing, desk.listing], [desk.mesh]))).toBe("malformed");
		// a certificate is for one key's own computer
		expect(await code(() => trust.state.meshKey.certifyMember(desk.computerId, server.daemonKey, "Desk"))).toBe("wrong_target");
	});

	test("a mesh an unpair replaced is never offered again once the browser reached the new one, even when Cloud lists it alone", async () => {
		const { trust, desk, passkey, cloud } = await linked();
		const old = { ...desk };
		// the others rotate after an unpair, and the passkey endorses the new mesh; the removed computer keeps the old mesh's key and listing
		const rotated = new Trust(await trust.state.meshKey.rotate(trust.state.record));
		const stays = await computer(passkey, rotated, Verified.expect(await link(cloud, rotated), "link_approval").endorsement);
		const both = await listed([old.listing, stays.listing], [old.mesh, stays.mesh]);
		expect(both.map((l) => Verified.expect(l, "listing").mesh.meshId)).toEqual([rotated.state.meshKey.meshId]);
		// later, Cloud shows only the old mesh: a browser that opened the new one remembers
		const ends = await open(rotated, stays);
		const superseded = supersededAfter(ends.computer, []);
		expect(superseded).toEqual([trust.state.meshKey.meshId]);
		expect(await listed([old.listing], [old.mesh], superseded)).toEqual([]);
		expect(await listed([old.listing], [old.mesh])).toHaveLength(1);
		// a record that isn't the mesh's own can't add a lineage, or hide one
		const forged = { ...stays.mesh, linkRecord: old.mesh.linkRecord };
		expect(await code(() => listed([stays.listing], [forged]))).toBe("wrong_target");
	});

	test("a lying Cloud can't name a live mesh as replaced, or make the browser forget an old one", async () => {
		const { trust, desk, passkey, cloud } = await linked();
		const old = { ...desk };
		const rotated = new Trust(await trust.state.meshKey.rotate(trust.state.record));
		const stays = await computer(passkey, rotated, Verified.expect(await link(cloud, rotated), "link_approval").endorsement);
		const superseded = supersededAfter((await open(rotated, stays)).computer, []);
		// a record of Cloud's own naming the live mesh: only that mesh's key could hand over from it
		const naming = await meshOfItsOwn([rotated.state.meshKey.meshId]);
		expect(await code(() => listed([stays.listing], [stays.mesh, naming], superseded))).toBe("wrong_target");
		// meshes of its own, each rotated from more of its own, fill a lineage the browser never learns from
		const flood = [];
		for (let i = 0; i < 4; i++) {
			let made = await MeshKey.create();
			for (let hop = 0; hop < 16; hop++) made = await made.meshKey.rotate(made.record);
			flood.push({ meshId: made.meshKey.meshId, meshPublicKey: made.meshKey.publicKey, linkRecord: Verified.expect(made.record, "link_record"), endorsements: [] });
		}
		expect(await listed([stays.listing], [stays.mesh, ...flood], superseded)).toHaveLength(1);
		expect(await listed([old.listing], [old.mesh], superseded)).toEqual([]);
	});

	test("a lying Cloud listing its own key for your passkey opens no session", async () => {
		const { trust, desk, passkey } = await linked();
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		desk.passkeys = [{ credentialId: passkey.credentialId, publicKeyCose: attacker.publicKeyCose }];
		await expect(open(trust, desk)).rejects.toMatchObject({ code: "bad_signature" });
	});
});

describe("MCP grants", () => {
	test("a grant works only for its computer, its time and a passkey the mesh trusts now", async () => {
		const { cloud, trust, passkey } = await setup();
		await link(cloud, trust);
		const meshId = trust.state.meshKey.meshId;
		const grant = { grantId: fill(5), meshId, computerId: fill(6), clientName: "Claude", scopes: ["files:read"], expiresAt: NOW + 86_400_000 };
		const signed = { grant, credentialId: passkey.credentialId, assertion: await passkey.assert(await purposeChallenge({ kind: "mcp_grant", grant }), ORIGIN) };
		const check = (over: Partial<{ signed: unknown; computerId: string; now: number; record: VerifiedLinkRecord }> = {}) =>
			verifyMcpGrant({ signed: untrusted(over.signed ?? signed), record: over.record ?? trust.state.record, computerId: over.computerId ?? fill(6), now: over.now ?? NOW });
		expect(Verified.expect(await check(), "mcp_grant").grant.scopes).toEqual(["files:read"]);
		expect(await code(() => check({ computerId: fill(7) }))).toBe("wrong_target");
		expect(await code(() => check({ now: grant.expiresAt }))).toBe("expired");
		const unlinked = await trust.state.meshKey.unlink(trust.state.record);
		expect(await code(() => check({ record: unlinked }))).toBe("wrong_target");
		expect(await code(() => check({ signed: { ...signed, grant: { ...grant, scopes: ["files:read", "files:write"] } } }))).toBe("bad_signature");
		const forever = { ...grant, expiresAt: NOW + 91 * 86_400_000 };
		const signedForever = { grant: forever, credentialId: passkey.credentialId, assertion: await passkey.assert(await purposeChallenge({ kind: "mcp_grant", grant: forever }), ORIGIN) };
		expect(await code(() => check({ signed: signedForever }))).toBe("malformed");
	});
});

describe("mesh rotation through Cloud", () => {
	const SECRET = fill(8);
	/** who the sealer's list says is in the mesh: the door carries it as it is, for the computer it reaches to read */
	const MEMBERS = [{ key: "computer/stays", gone: false }];
	/** a linked mesh on the computer that stays (`stays`), the one that rotates, and the one that was taken out (`removed`) */
	async function rotation() {
		const env = await setup();
		await link(env.cloud, env.trust);
		const copy = async () => new Trust({ meshKey: await MeshKey.fromPairing(await env.trust.state.meshKey.exportForPairing()), record: env.trust.state.record });
		const stays = await copy();
		const removed = await copy();
		const sealKey = await SealKey.create();
		// the unpair: a new key, then the owner's touch endorses it
		const rotator = new Trust(await env.trust.state.meshKey.rotate(env.trust.state.record));
		const endorsement = Verified.expect(await link(env.cloud, rotator), "link_approval").endorsement;
		const sealed = await sealMeshRotation({ to: sealKey.publicKey, mesh: rotator.state, secret: SECRET, endorsement, members: MEMBERS });
		const take = async (box: unknown, on: Trust = stays) => {
			const opened = await openMeshRotation({ sealed: untrusted(box), sealKey, current: on.state.record });
			const settled = await settleMesh({ ...on.state, removedHere: [], endorsement: null }, { ...opened.mesh, removedHere: [], endorsement: opened.endorsement });
			on.state = { meshKey: settled.meshKey, record: settled.record };
			return opened;
		};
		return { ...env, stays, removed, rotator, sealKey, endorsement, sealed, take };
	}
	const readMesh = (t: Trust) => () => ({ meshId: t.state.meshKey.meshId, record: t.read() });

	test("the computer that stays takes the rotation its owner endorsed, the same as the rotator holds", async () => {
		const { stays, rotator, sealed, take } = await rotation();
		const opened = await take(sealed);
		expect(opened.members as unknown).toEqual(MEMBERS);
		expect(opened.secret).toBe(SECRET);
		expect(stays.state.meshKey.meshId).toBe(rotator.state.meshKey.meshId);
		expect(stays.read()).toEqual(rotator.read());
	});

	test("a rotation Cloud changed, or sealed to another computer, doesn't open", async () => {
		const { stays, rotator, endorsement, sealed, take } = await rotation();
		const other = await SealKey.create();
		for (const lie of [{ ciphertext: sealed.ciphertext.slice(0, -2) + (sealed.ciphertext.endsWith("A") ? "BA" : "AA") }, { iv: fill(1).slice(0, 16) }, { meshId: fill(9) }, { x25519: other.publicKey.slice(0, 43) }]) {
			const err = await expectTrustUnchanged(readMesh(stays), () => take({ ...sealed, ...lie }));
			expect(err).toBeInstanceOf(CloudContractError);
		}
		const elsewhere = await sealMeshRotation({ to: other.publicKey, mesh: rotator.state, secret: SECRET, endorsement, members: [] });
		expect(await expectTrustUnchanged(readMesh(stays), () => take(elsewhere))).toMatchObject({ code: "bad_signature" });
	});

	test("the removed computer's own rotation, with no touch of its own, is refused", async () => {
		const { stays, removed, sealKey, endorsement, take } = await rotation();
		const own = new Trust(await removed.state.meshKey.rotate(removed.state.record));
		// it can replay the owner's endorsement of the real rotation, or the old link's, but neither names its mesh
		const oldLink = Verified.expect(await approve((await setup()).cloud, removed.state.meshKey.meshId), "link_approval").endorsement;
		for (const replayed of [endorsement, oldLink]) {
			const lie = { ...replayed, meshId: own.state.meshKey.meshId };
			const sealed = await sealMeshRotation({ to: sealKey.publicKey, mesh: own.state, secret: SECRET, endorsement: lie, members: [] });
			expect(await expectTrustUnchanged(readMesh(stays), () => take(sealed))).toBeInstanceOf(CloudContractError);
		}
	});

	test("a rotation endorsed by a passkey this computer doesn't trust is refused", async () => {
		const { stays, rotator, sealKey, cloud, list } = await rotation();
		const stranger = await VirtualPasskey.create("Ed25519", RP.rpId);
		cleanups.push(installPasskeys([stranger], ORIGIN));
		list([{ credentialId: stranger.credentialId, publicKeyCose: stranger.publicKeyCose }]);
		const endorsement = Verified.expect(await approve(cloud, rotator.state.meshKey.meshId), "link_approval").endorsement;
		const sealed = await sealMeshRotation({ to: sealKey.publicKey, mesh: rotator.state, secret: SECRET, endorsement, members: [] });
		const take = () => openMeshRotation({ sealed: untrusted(sealed), sealKey, current: stays.state.record });
		expect(await expectTrustUnchanged(readMesh(stays), take)).toMatchObject({ code: "wrong_target" });
	});

	test("the removed computer's own rotation, however far ahead and whoever endorsed it, loses to the one the owner endorsed", async () => {
		const { cloud, list, rotator, removed, endorsement } = await rotation();
		// the removed computer rotates the old mesh itself, far ahead, and links a passkey of its own to it
		let own = new Trust(await removed.state.meshKey.rotate(removed.state.record));
		for (let i = 0; i < 5; i++) own = new Trust(await own.state.meshKey.rotate(own.state.record));
		const stranger = await VirtualPasskey.create("Ed25519", RP.rpId);
		cleanups.push(installPasskeys([stranger], ORIGIN));
		list([{ credentialId: stranger.credentialId, publicKeyCose: stranger.publicKeyCose }]);
		const its = Verified.expect(await link(cloud, own), "link_approval").endorsement;
		expect(recordOf(own.state.record).epoch).toBeGreaterThan(recordOf(rotator.state.record).epoch);

		const real = { ...rotator.state, removedHere: [], endorsement };
		const fake = { ...own.state, removedHere: [], endorsement: its };
		expect(await settleMesh(real, fake)).toMatchObject({ kept: "current", meshKey: rotator.state.meshKey });
		expect(await settleMesh(fake, real)).toMatchObject({ kept: "offered", meshKey: rotator.state.meshKey, lostRotation: true });
		// the owner's touch of the real rotation, renamed for the fake one, is a lie
		const renamed = { ...fake, endorsement: { ...endorsement, meshId: own.state.meshKey.meshId } };
		expect(await code(() => settleMesh(real, renamed))).toBe("bad_signature");
		// before the owner endorses the real one, neither moves: the fake one's epoch counts for nothing
		const unendorsed = { ...real, endorsement: null };
		expect(await settleMesh(unendorsed, fake)).toMatchObject({ kept: "current", meshKey: rotator.state.meshKey });
	});

	test("Cloud replaying an older rotation moves nothing back", async () => {
		const { stays, rotator, sealed, sealKey, cloud, take } = await rotation();
		await take(sealed);
		// a second unpair rotates again; the computer that stays takes that too
		const next = new Trust(await rotator.state.meshKey.rotate(rotator.state.record));
		const endorsement = Verified.expect(await link(cloud, next), "link_approval").endorsement;
		await take(await sealMeshRotation({ to: sealKey.publicKey, mesh: next.state, secret: SECRET, endorsement, members: [] }));
		expect(stays.state.meshKey.meshId).toBe(next.state.meshKey.meshId);
		await expectTrustUnchanged(readMesh(stays), () => take(sealed));
	});
});
