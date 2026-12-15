// The Cloud trust contract end to end with real passkeys and a Cloud that
// lies: a link pins exactly the passkey that was touched, through any lie the
// Worker, D1 or the relay could tell; a browser reaches only a computer its
// passkey linked; an MCP grant works only for its computer, scopes and time.
import { afterEach, describe, expect, test } from "bun:test";
import { E2ETunnelCipher, base64UrlEncode, clientFinishHybrid, daemonRespondHybrid, generateHybridClientKeyPair } from "@mileniumhq/paperapi/cloud";
import {
	approveDevice,
	CloudContractError,
	type Controller,
	createApprovalSecret,
	decode,
	deriveSessionKeys,
	deviceApprovalInfo,
	deviceStartAnswer,
	MeshKey,
	purposeChallenge,
	readApprovalFragment,
	readJsonResponse,
	type SessionTranscript,
	signSessionHello,
	untrusted,
	Verified,
	type VerifiedLinkApproval,
	verifyComputer,
	verifyLinkAnswer,
	verifyMcpGrant,
	verifySessionTouch,
} from "@mileniumhq/paperapi/cloud/trust";
import { everyLie, expectTrustUnchanged, installPasskeys, lies, lyingCloud, lyingRelay, tampers, type LyingCloud, VirtualPasskey } from "../src/lyingCloud";

const ORIGIN = "https://app.paperboard.dev";
const RP = { rpId: "app.paperboard.dev", origins: [ORIGIN] };
const fill = (byte: number) => base64UrlEncode(new Uint8Array(32).fill(byte));

async function code(run: () => unknown): Promise<string> {
	try {
		await run();
	} catch (err) {
		if (err instanceof CloudContractError) return err.code;
		throw err;
	}
	throw new Error("expected a refusal");
}

/** a computer's trust, kept the only way the trust store may: from Verified proofs */
class Trust {
	controllers: Controller[] = [];
	pin(proof: VerifiedLinkApproval): void {
		this.controllers.push(Verified.expect(proof, "link_approval").controller);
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

/** the whole link: daemon start → desktop → page touch → poll → daemon check → pin */
async function link(cloud: LyingCloud, trust: Trust, mesh: MeshKey): Promise<VerifiedLinkApproval> {
	const local = await createApprovalSecret(mesh.meshId);
	const started = decode(deviceStartAnswer, await call(cloud, "POST /v1/device/start", { deviceName: "Desk", kind: "desktop", secretHash: local.secretHash, meshId: mesh.meshId }));
	// the page, opened at the URL the desktop built, with the secret in its fragment
	const page = await readApprovalFragment(`#${local.fragment}`);
	const info = decode(deviceApprovalInfo, await call(cloud, "GET /v1/device/info"));
	const approved = await approveDevice({ approval: page, approvalId: started.approvalId, info, passkeys: (credentialId) => call(cloud, "POST /v1/device/passkeys", { credentialId }), rp: RP });
	await call(cloud, "POST /v1/device/approve", { approvalId: started.approvalId, ...approved });
	// the desktop hands the poll answer to its daemon untouched
	const proof = await verifyLinkAnswer({ approval: local, answer: await call(cloud, "POST /v1/device/poll"), rp: RP });
	trust.pin(proof);
	return proof;
}

let cleanups: Array<() => unknown> = [];
afterEach(async () => {
	for (const cleanup of cleanups.reverse()) await cleanup();
	cleanups = [];
});

async function setup(algorithm: "ES256" | "Ed25519" | "RS256" = "ES256") {
	const passkey = await VirtualPasskey.create(algorithm, RP.rpId);
	type Listed = { credentialId: string; publicKeyCose: string };
	let listed: Listed[] = [{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }];
	const cloud = lyingCloud(deviceRoutes(() => listed));
	cleanups.push(() => cloud.close(), installPasskeys([passkey], ORIGIN));
	return { passkey, cloud, mesh: await MeshKey.create(), trust: new Trust(), list: (p: Listed[]) => (listed = p) };
}

describe("linking", () => {
	test.each(["ES256", "Ed25519"] as const)("one %s touch pins exactly that passkey", async (algorithm) => {
		const { passkey, cloud, mesh, trust } = await setup(algorithm);
		await link(cloud, trust, mesh);
		expect(trust.controllers).toEqual([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]);
	});

	test("an RS256 passkey links nothing", async () => {
		const { cloud, mesh, trust } = await setup("RS256");
		expect(await code(() => link(cloud, trust, mesh))).toBe("unsupported_algorithm");
		expect(trust.controllers).toEqual([]);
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
			const { cloud, mesh, trust } = await setup();
			// an earlier genuine link on another computer, for the replay to reuse
			await link(cloud, new Trust(), mesh);
			cloud.lie("POST /v1/device/poll", lie);
			const error = await expectTrustUnchanged(() => trust.controllers, () => link(cloud, trust, mesh));
			expect(error, name).toBeInstanceOf(Error);
		}
	});

	test("Cloud can't put its own key in by listing it for your passkey, or by answering with its own touch", async () => {
		const { cloud, mesh, trust, passkey, list } = await setup();
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		// the page sees Cloud's key for your credential fail against your fresh touch
		list([{ credentialId: passkey.credentialId, publicKeyCose: attacker.publicKeyCose }]);
		expect(await expectTrustUnchanged(() => trust.controllers, () => link(cloud, trust, mesh))).toMatchObject({ code: "bad_signature" });

		const owner = { credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose };
		const other = { credentialId: attacker.credentialId, publicKeyCose: attacker.publicKeyCose };
		for (const response of [[other], [owner, other]]) {
			list(response);
			expect(await expectTrustUnchanged(() => trust.controllers, () => link(cloud, trust, mesh))).toMatchObject({ code: "wrong_target" });
		}

		// Cloud makes a complete answer with its own passkey: it has no S, so no proof
		const fresh = await setup();
		fresh.cloud.lie("POST /v1/device/poll", async (honest) => {
			const body = honest.body as { approvalId: string; nonce: string };
			const local = await readApprovalFragment(`pb1.${fill(1)}.${fresh.mesh.meshId}`);
			const challenge = await purposeChallenge({ kind: "link", approvalId: body.approvalId, nonce: body.nonce, secretHash: local.secretHash, meshId: fresh.mesh.meshId });
			return { status: 200, body: { ...body, credentialId: attacker.credentialId, publicKeyCose: attacker.publicKeyCose, assertion: await attacker.assert(challenge, ORIGIN), proof: fill(3) } };
		});
		expect(await expectTrustUnchanged(() => fresh.trust.controllers, () => link(fresh.cloud, fresh.trust, fresh.mesh))).toMatchObject({ code: "bad_proof" });
	});

	test("an approval Cloud swapped for another device is refused before any touch", async () => {
		const { cloud, mesh, trust, passkey } = await setup();
		cloud.lie("GET /v1/device/info", lies.set("secretHash", fill(6)));
		const before = passkey.signCount;
		expect(await code(() => link(cloud, trust, mesh))).toBe("wrong_target");
		expect(passkey.signCount).toBe(before);
	});
});

test("a Cloud value can't stand in for a proof, at compile time or at run time", () => {
	const trust = new Trust();
	const lookalike = { controller: { credentialId: fill(1), publicKeyCose: fill(2) }, meshId: fill(3), endorsement: {} };
	// @ts-expect-error a decoded Cloud answer isn't Verified
	expect(() => trust.pin(lookalike)).toThrow(CloudContractError);
	// @ts-expect-error an Untrusted value can't be read before a codec decodes it
	expect(untrusted(lookalike).controller).toBeDefined();
	expect(trust.controllers).toEqual([]);
});

describe("sessions", () => {
	async function session(passkey: VirtualPasskey, mesh: MeshKey, endorsement: unknown) {
		const identity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
		const daemonKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey)));
		const computerId = fill(6);
		const transcript: SessionTranscript = {
			computerId,
			daemonKey,
			daemonNonce: fill(8),
			clientX25519: fill(9),
			clientMlKem: base64UrlEncode(new Uint8Array(1184).fill(10)),
			daemonX25519: fill(11),
			mlKemCiphertext: base64UrlEncode(new Uint8Array(1088).fill(12)),
		};
		const computer = { computerId, meshId: mesh.meshId, identityPublicKey: daemonKey, memberCert: await mesh.certifyMember(computerId, daemonKey), name: "Desk", os: "linux", arch: "x64", online: true };
		return {
			transcript,
			computer,
			helloSignature: await signSessionHello(identity.privateKey, transcript),
			assertion: await passkey.assert(await purposeChallenge({ kind: "session", transcript }), ORIGIN),
			mesh: { meshId: mesh.meshId, meshPublicKey: mesh.publicKey, endorsements: [endorsement] },
			passkeys: [{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }],
		};
	}

	test("a browser reaches the computer its passkey linked, and nothing Cloud swaps", async () => {
		const { cloud, mesh, trust, passkey } = await setup("Ed25519");
		const linked = await link(cloud, trust, mesh);
		const endorsement = Verified.expect(linked, "link_approval").endorsement;
		const s = await session(passkey, mesh, endorsement);
		const check = (over: Partial<typeof s>) => {
			const o = { ...s, ...over };
			return verifyComputer({ transcript: o.transcript, helloSignature: o.helloSignature, assertion: o.assertion, passkeys: untrusted(o.passkeys), mesh: untrusted(o.mesh), computer: untrusted(o.computer), rp: RP });
		};
		expect(Verified.expect(await check({}), "computer")).toMatchObject({ computerId: s.computer.computerId, meshId: mesh.meshId });

		const otherMesh = await MeshKey.create();
		const attacker = await VirtualPasskey.create("ES256", RP.rpId);
		const impostor = await session(passkey, otherMesh, endorsement);
		for (const over of [
			{ passkeys: [{ credentialId: passkey.credentialId, publicKeyCose: attacker.publicKeyCose }] },
			{ mesh: { ...s.mesh, meshPublicKey: otherMesh.publicKey } },
			{ mesh: { ...s.mesh, endorsements: [] } },
			{ mesh: impostor.mesh, computer: impostor.computer },
			{ computer: { ...s.computer, memberCert: impostor.computer.memberCert } },
			{ helloSignature: impostor.helloSignature },
			{ transcript: { ...s.transcript, daemonNonce: fill(99) } },
		]) {
			expect(await check(over).then(() => "accepted", (e) => (e instanceof CloudContractError ? "refused" : String(e)))).toBe("refused");
		}

		// the daemon side: only its own controllers' session touches count
		expect(Verified.expect(await verifySessionTouch({ transcript: s.transcript, assertion: untrusted(s.assertion), controllers: trust.controllers, rp: RP }), "session").credentialId).toBe(passkey.credentialId);
		expect(await code(() => verifySessionTouch({ transcript: s.transcript, assertion: untrusted(s.assertion), controllers: [], rp: RP }))).toBe("wrong_target");
	});

	test("a link touch never opens a session, and a session touch never links", async () => {
		const { cloud, mesh, trust, passkey } = await setup();
		const linked = Verified.expect(await link(cloud, trust, mesh), "link_approval");
		const s = await session(passkey, mesh, linked.endorsement);
		expect(await code(() => verifySessionTouch({ transcript: s.transcript, assertion: untrusted(linked.endorsement.assertion), controllers: trust.controllers, rp: RP }))).toBe("bad_signature");
	});

	test("a lying relay's reordered, duplicated or injected frames are refused", async () => {
		const client = await generateHybridClientKeyPair();
		const daemon = await daemonRespondHybrid(client.x25519PublicKeyRaw, client.mlKemPublicKey);
		const transcript: SessionTranscript = {
			computerId: fill(6),
			daemonKey: fill(7),
			daemonNonce: fill(8),
			clientX25519: base64UrlEncode(client.x25519PublicKeyRaw),
			clientMlKem: base64UrlEncode(client.mlKemPublicKey),
			daemonX25519: base64UrlEncode(daemon.daemonX25519PublicKeyRaw),
			mlKemCiphertext: base64UrlEncode(daemon.mlKemCiphertext),
		};
		const clientKeys = await deriveSessionKeys(await clientFinishHybrid(client, daemon.daemonX25519PublicKeyRaw, daemon.mlKemCiphertext), transcript);
		const daemonKeys = await deriveSessionKeys(daemon.sharedSecret, transcript);
		for (const tamper of [tampers.swapWithNext("client", 0), tampers.duplicate("client", 0), tampers.drop("client", 0), tampers.inject("client", 1, JSON.stringify({ seq: 1, ciphertext: fill(1) }))]) {
			const relay = lyingRelay(tamper);
			const sender = new E2ETunnelCipher("client", clientKeys);
			const receiver = new E2ETunnelCipher("daemon", daemonKeys);
			const handled: unknown[] = [];
			const failures: unknown[] = [];
			const decrypting: Array<Promise<unknown>> = [];
			relay.daemon.onFrame((frame) => {
				const { seq, ciphertext } = JSON.parse(frame) as { seq: number; ciphertext: string };
				decrypting.push(receiver.decryptJson(seq, ciphertext).then((m) => handled.push(m), (e) => failures.push(e)));
			});
			const frames = [JSON.stringify(await sender.encryptJson({ n: 0 })), JSON.stringify(await sender.encryptJson({ n: 1 }))];
			for (const frame of frames) relay.client.send(frame);
			// delivery is a queued microtask: one await lets it run, then every decrypt settles
			await null;
			await Promise.all(decrypting);
			expect(failures.length).toBeGreaterThan(0);
			expect(handled.length).toBeLessThan(2);
		}
	});
});

describe("MCP grants", () => {
	test("a grant works only for its computer, its time and a trusted passkey", async () => {
		const { cloud, mesh, trust, passkey } = await setup();
		await link(cloud, trust, mesh);
		const now = 1_800_000_000_000;
		const grant = { grantId: fill(5), meshId: mesh.meshId, computerId: fill(6), clientName: "Claude", scopes: ["files:read"], expiresAt: now + 86_400_000 };
		const signed = { grant, credentialId: passkey.credentialId, assertion: await passkey.assert(await purposeChallenge({ kind: "mcp_grant", grant }), ORIGIN) };
		const check = (over: Partial<{ signed: unknown; computerId: string; now: number; controllers: Controller[] }> = {}) =>
			verifyMcpGrant({ signed: untrusted(over.signed ?? signed), controllers: over.controllers ?? trust.controllers, meshId: mesh.meshId, computerId: over.computerId ?? fill(6), now: over.now ?? now, rp: RP });
		expect(Verified.expect(await check(), "mcp_grant").grant.scopes).toEqual(["files:read"]);
		expect(await code(() => check({ computerId: fill(7) }))).toBe("wrong_target");
		expect(await code(() => check({ now: grant.expiresAt }))).toBe("expired");
		expect(await code(() => check({ controllers: [] }))).toBe("wrong_target");
		expect(await code(() => check({ signed: { ...signed, grant: { ...grant, scopes: ["files:read", "files:write"] } } }))).toBe("bad_signature");
		const forever = { ...grant, expiresAt: now + 91 * 86_400_000 };
		const signedForever = { grant: forever, credentialId: passkey.credentialId, assertion: await passkey.assert(await purposeChallenge({ kind: "mcp_grant", grant: forever }), ORIGIN) };
		expect(await code(() => check({ signed: signedForever }))).toBe("malformed");
	});
});
