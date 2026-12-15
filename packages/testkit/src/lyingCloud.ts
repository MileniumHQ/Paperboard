// A Paperboard Cloud that lies, for proving a hacked Cloud can't change what
// a computer trusts. `lyingCloud` answers the routes a test gives it honestly
// until told to lie (a 401, a swapped field, a replayed answer, a redirect, an
// oversized body); `lyingRelay` carries frames between two ends and can drop,
// duplicate, reorder or rewrite them; `VirtualPasskey` makes real ES256,
// Ed25519 and RS256 WebAuthn assertions, and `installPasskeys` answers
// `navigator.credentials` with them. `expectTrustUnchanged` is the one
// invariant: whatever Cloud does in a scenario, trust reads the same after.
import type { WebAuthnAssertionPayload, WebAuthnRegistrationPayload } from "@mileniumhq/paperapi/cloud";
import { base64UrlDecode, base64UrlEncode, concatBytes, sha256 } from "@mileniumhq/paperapi/cloud";
import { canonBytes, meshIdOf, openMeshFacts, sealMeshFacts, type VerifiedMeshFacts } from "@mileniumhq/paperapi/cloud/trust";

// ---------------------------------------------------------------------------
// The HTTP side
// ---------------------------------------------------------------------------

/** an honest answer for "METHOD /path": its JSON body (status 200), or a full Response */
export type CloudRoute = (body: unknown, req: Request) => unknown | Promise<unknown>;

export interface CloudAnswer {
	status: number;
	body: unknown;
}

/** turns the honest answer into a lie; `past` holds the route's earlier honest answers, oldest first */
export type Lie = (honest: CloudAnswer, past: readonly CloudAnswer[]) => CloudAnswer | Response | Promise<CloudAnswer | Response>;

function setPath(target: unknown, path: string, value: unknown): unknown {
	const keys = path.split(".");
	let at = target as Record<string, unknown>;
	for (const key of keys.slice(0, -1)) {
		if (typeof at[key] !== "object" || at[key] === null) throw new Error(`lyingCloud: no ${path} in the honest answer`);
		at = at[key] as Record<string, unknown>;
	}
	at[keys.at(-1)!] = value;
	return target;
}

export const lies = {
	/** any status with an error body, e.g. 401 */
	status: (status: number, body: unknown = { error: "unauthenticated" }): Lie => () => ({ status, body }),
	/** the honest answer with one field (dotted path) swapped */
	set: (path: string, value: unknown): Lie => (honest) => ({ status: honest.status, body: setPath(structuredClone(honest.body), path, value) }),
	/** the route's first answer again (from an earlier request, which the test must have made) */
	replay: (): Lie => (_honest, past) => {
		if (!past[0]) throw new Error("lies.replay: this route hasn't answered yet");
		return past[0];
	},
	redirect: (location: string): Lie => () => new Response(null, { status: 302, headers: { location } }),
	/** a JSON string body of about `bytes` bytes */
	oversized: (bytes: number): Lie => () => ({ status: 200, body: "x".repeat(bytes) }),
};

/** a mesh key of a liar's own: it signs whatever record the liar writes */
async function keyOfItsOwn() {
	const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
	const publicKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
	const sign = async (tag: string, fields: Parameters<typeof canonBytes>[1]) => base64UrlEncode(new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, canonBytes(tag, fields))));
	const pkcs8 = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
	return { publicKey, meshId: await meshIdOf(publicKey), pkcs8, sign };
}

interface ForgedRecord {
	epoch: number;
	linked: { cloudOrigin: string; appOrigin: string; accountId: string } | null;
	controllers: Array<{ credentialId: string; publicKeyCose: string; since: number }>;
	removed: Array<{ credentialId: string; since: number }>;
}

/**
 * `base` under a key of the liar's own, claiming descent from `lineage`:
 * each handoff is signed by that same key, since the liar holds no other.
 */
async function recordOfItsOwn(key: Awaited<ReturnType<typeof keyOfItsOwn>>, base: ForgedRecord, lineage: string[]) {
	const handoffs = [];
	for (const [i, older] of lineage.entries()) handoffs.push({ publicKey: key.publicKey, signature: await key.sign("pb-mesh-handoff-v1", [older, lineage[i - 1] ?? key.meshId]) });
	const record = { meshId: key.meshId, epoch: base.epoch, linked: base.linked, controllers: base.controllers, removed: base.removed, lineage, handoffs };
	// the door's link record fields
	const signature = await key.sign("pb-link-record-v1", [
		record.meshId,
		record.epoch,
		record.linked ? "linked" : "unlinked",
		record.linked?.cloudOrigin ?? "",
		record.linked?.appOrigin ?? "",
		record.linked?.accountId ?? "",
		record.controllers.map((c) => `${c.credentialId}.${c.publicKeyCose}.${c.since}`),
		record.removed.map((x) => `${x.credentialId}.${x.since}`),
		lineage,
		handoffs.map((h) => `${h.publicKey}.${h.signature}`),
	]);
	return { record, signature };
}

/**
 * A mesh of Cloud's own, as `GET /v1/account` lists meshes: an unlinked
 * record whose lineage names whatever mesh ids Cloud picks.
 */
export async function meshOfItsOwn(lineage: string[]) {
	const key = await keyOfItsOwn();
	const linkRecord = await recordOfItsOwn(key, { epoch: 1, linked: null, controllers: [], removed: [] }, lineage);
	return { meshId: key.meshId, meshPublicKey: key.publicKey, linkRecord, endorsements: [] };
}

/**
 * A mesh handover (as pairing sends one) moved to a key of the liar's own
 * that claims to be a rotation of `lineage`: the record keeps the handover's
 * link and passkeys, at `epoch`. What a computer taken out of a mesh could
 * offer a peer to pass its own mesh off as the one the peer is on.
 */
export async function forgedRotation(handover: { record: { record: ForgedRecord } } & Record<string, unknown>, lineage: string[], epoch: number) {
	const key = await keyOfItsOwn();
	const record = await recordOfItsOwn(key, { ...handover.record.record, epoch }, lineage);
	return { ...structuredClone(handover), key: key.pkcs8, record };
}

/** a computer of a mesh, as far as sealing its facts goes */
interface FactsSayer {
	computerId(): string;
	meshView(): { meshId: string };
	meshSecretBytes(): Uint8Array;
	getIdentityKeyPair(): Promise<{ publicKeyBase64Url: string; privateKey: CryptoKey }>;
}

/** what `by` tells its mesh through Cloud, sealed with its own keys and opened as another computer of the mesh would */
export async function saidThroughCloud(by: FactsSayer, facts: { record: unknown; revokedGrants?: unknown; grantsRefusedUntil?: unknown }): Promise<VerifiedMeshFacts> {
	const meshId = by.meshView().meshId;
	const meshSecret = by.meshSecretBytes();
	const identity = await by.getIdentityKeyPair();
	const envelope = await sealMeshFacts({
		meshId, computerId: by.computerId(), version: 1, now: Date.now(), meshSecret, identityKey: identity.privateKey,
		facts: { lines: [], revokedGrants: [], grantsRefusedUntil: 0, ...facts },
	});
	return openMeshFacts({ envelope, meshId, meshSecret, signerKey: identity.publicKeyBase64Url });
}

/** every lie a route's answer should survive: errors, redirect, replay, oversize, and each field swapped */
export function everyLie(swaps: Record<string, unknown>): Array<[string, Lie]> {
	return [
		["401", lies.status(401)],
		["403", lies.status(403, { error: "forbidden" })],
		["404", lies.status(404, { error: "not_found" })],
		["500", lies.status(500, { error: "internal" })],
		["redirect", lies.redirect("https://evil.example/")],
		["replay", lies.replay()],
		["oversized", lies.oversized(4 * 1024 * 1024)],
		...Object.entries(swaps).map(([path, value]): [string, Lie] => [`swap ${path}`, lies.set(path, value)]),
	];
}

export interface LyingCloud {
	url: string;
	/** every request, in order */
	requests: Array<{ route: string; body: unknown }>;
	/** the next `times` answers on `route` ("METHOD /path") lie */
	lie(route: string, lie: Lie, times?: number): void;
	close(): Promise<void>;
}

export function lyingCloud(routes: Record<string, CloudRoute>): LyingCloud {
	const requests: LyingCloud["requests"] = [];
	const pending = new Map<string, Array<{ lie: Lie; times: number }>>();
	const past = new Map<string, CloudAnswer[]>();
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const route = `${req.method} ${new URL(req.url).pathname}`;
			const text = req.method === "GET" ? "" : await req.text();
			const body: unknown = text ? JSON.parse(text) : null;
			requests.push({ route, body });
			const handler = routes[route];
			if (!handler) return Response.json({ error: "not_found" }, { status: 404 });
			const result = await handler(body, req);
			const honest: CloudAnswer = { status: 200, body: result };
			const queue = pending.get(route);
			const next = queue?.[0];
			let answer: CloudAnswer | Response = honest;
			if (next) {
				answer = await next.lie(honest, past.get(route) ?? []);
				if (--next.times === 0) queue.shift();
			}
			past.set(route, [...(past.get(route) ?? []), honest]);
			return answer instanceof Response ? answer : Response.json(answer.body, { status: answer.status });
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		requests,
		lie: (route, lie, times = 1) => {
			pending.set(route, [...(pending.get(route) ?? []), { lie, times }]);
		},
		close: async () => {
			await server.stop(true);
		},
	};
}

// ---------------------------------------------------------------------------
// The relay side
// ---------------------------------------------------------------------------

export type RelaySide = "client" | "daemon";

/** what the relay forwards for one frame from `from`: [] drops it, two copies duplicate it */
export type Tamper = (frame: string, from: RelaySide, index: number) => string[];

export const tampers = {
	honest: (): Tamper => (frame) => [frame],
	drop: (side: RelaySide, index: number): Tamper => (frame, from, i) => (from === side && i === index ? [] : [frame]),
	duplicate: (side: RelaySide, index: number): Tamper => (frame, from, i) => (from === side && i === index ? [frame, frame] : [frame]),
	rewrite: (side: RelaySide, index: number, change: (frame: string) => string): Tamper => (frame, from, i) =>
		from === side && i === index ? [change(frame)] : [frame],
	/** holds frame `index` from `side` and sends it after the next one */
	swapWithNext: (side: RelaySide, index: number): Tamper => {
		let held: string | null = null;
		return (frame, from, i) => {
			if (from !== side) return [frame];
			if (i === index) {
				held = frame;
				return [];
			}
			if (held !== null && i === index + 1) {
				const out = [frame, held];
				held = null;
				return out;
			}
			return [frame];
		};
	},
	/** sends `frame` in place of frame `index` from `side`: an injected or replayed message */
	inject: (side: RelaySide, index: number, frame: string): Tamper => (original, from, i) => (from === side && i === index ? [frame] : [original]),
};

export interface RelayEnd {
	send(frame: string): void;
	/** frames the relay delivered to this end, in order */
	received: string[];
	/** an async listener's promise counts toward `idle` until it settles */
	onFrame(listener: (frame: string) => void | Promise<unknown>): void;
}

/** an in-memory relay between a client end and a daemon end; delivery is a microtask later */
export function lyingRelay(tamper: Tamper = tampers.honest()): { client: RelayEnd; daemon: RelayEnd; idle(): Promise<void> } {
	const counts: Record<RelaySide, number> = { client: 0, daemon: 0 };
	const inflight = new Set<Promise<unknown>>();
	const make = (side: RelaySide) => {
		const listeners: Array<(frame: string) => void | Promise<unknown>> = [];
		const end = {
			received: [] as string[],
			onFrame: (listener: (frame: string) => void | Promise<unknown>) => {
				listeners.push(listener);
			},
			deliver: (frame: string) => {
				end.received.push(frame);
				return listeners.map((listener) => listener(frame));
			},
			send: (frame: string) => {
				const out = tamper(frame, side, counts[side]++);
				const to = side === "client" ? daemon : client;
				const delivered = Promise.resolve().then(() => Promise.allSettled(out.flatMap((f) => to.deliver(f))));
				inflight.add(delivered);
				void delivered.then(() => inflight.delete(delivered));
			},
		};
		return end;
	};
	const client = make("client");
	const daemon = make("daemon");
	/** resolves once no frame is in flight and every async listener has settled, including frames those listeners sent */
	const idle = async () => {
		while (inflight.size > 0) await Promise.all([...inflight]);
	};
	return { client, daemon, idle };
}

// ---------------------------------------------------------------------------
// Passkeys
// ---------------------------------------------------------------------------

export type PasskeyAlgorithm = "ES256" | "Ed25519" | "RS256";

function cborHead(major: number, length: number): number[] {
	if (length < 24) return [(major << 5) | length];
	if (length < 0x100) return [(major << 5) | 24, length];
	if (length < 0x10000) return [(major << 5) | 25, length >> 8, length & 0xff];
	throw new Error("cbor: too long");
}

function cborInt(n: number): number[] {
	return n >= 0 ? cborHead(0, n) : cborHead(1, -1 - n);
}

/** a COSE key: a CBOR map of int keys to ints or bytes, in the order given */
export function coseKey(entries: Array<[number, number | Uint8Array]>): Uint8Array {
	const out: number[] = cborHead(5, entries.length);
	for (const [key, value] of entries) {
		out.push(...cborInt(key));
		if (typeof value === "number") out.push(...cborInt(value));
		else out.push(...cborHead(2, value.length), ...value);
	}
	return Uint8Array.from(out);
}

/** an Ed25519 COSE key with these raw 32 bytes, for refusing weak keys */
export function coseEd25519(raw: Uint8Array): string {
	return base64UrlEncode(coseKey([[1, 1], [3, -8], [-1, 6], [-2, raw]]));
}

const ALGORITHMS = {
	ES256: { generate: { name: "ECDSA", namedCurve: "P-256" }, sign: { name: "ECDSA", hash: "SHA-256" } },
	Ed25519: { generate: { name: "Ed25519" }, sign: { name: "Ed25519" } },
	RS256: { generate: { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, sign: { name: "RSASSA-PKCS1-v1_5" } },
} as const;

/** a software passkey making real assertions, for one relying party */
export class VirtualPasskey {
	signCount = 0;
	private constructor(
		readonly algorithm: PasskeyAlgorithm,
		readonly rpId: string,
		readonly credentialId: string,
		readonly publicKeyCose: string,
		private readonly privateKey: CryptoKey,
	) {}

	static async create(algorithm: PasskeyAlgorithm, rpId: string): Promise<VirtualPasskey> {
		const spec = ALGORITHMS[algorithm];
		const pair = (await crypto.subtle.generateKey(spec.generate, true, ["sign", "verify"])) as CryptoKeyPair;
		const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
		const b = (v: string | undefined) => base64UrlDecode(v!);
		const cose =
			algorithm === "ES256"
				? coseKey([[1, 2], [3, -7], [-1, 1], [-2, b(jwk.x)], [-3, b(jwk.y)]])
				: algorithm === "Ed25519"
					? coseKey([[1, 1], [3, -8], [-1, 6], [-2, b(jwk.x)]])
					: coseKey([[1, 3], [3, -257], [-1, b(jwk.n)], [-2, b(jwk.e)]]);
		const id = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
		return new VirtualPasskey(algorithm, rpId, id, base64UrlEncode(cose), pair.privateKey);
	}

	#fixedCount: number | null = null;

	/** answers with this count every time, as a synced passkey does; null counts up again */
	pinSignCount(count: number | null): void {
		this.#fixedCount = count;
	}

	private async authenticatorData(extra: Uint8Array = new Uint8Array()): Promise<Uint8Array> {
		this.signCount = this.#fixedCount ?? this.signCount + 1;
		const count = new Uint8Array(4);
		new DataView(count.buffer).setUint32(0, this.signCount);
		// user present + user verified, plus attested credential data when `extra` holds it
		const flags = 0x01 | 0x04 | (extra.length ? 0x40 : 0);
		return concatBytes(await sha256(new TextEncoder().encode(this.rpId)), new Uint8Array([flags]), count, extra);
	}

	/** a touch over `challenge` (base64url) from a page on `origin` */
	async assert(challenge: string, origin: string): Promise<WebAuthnAssertionPayload> {
		const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
		const authData = await this.authenticatorData();
		const signed = concatBytes(authData, await sha256(clientDataJSON));
		const signature = new Uint8Array(await crypto.subtle.sign(ALGORITHMS[this.algorithm].sign, this.privateKey, signed));
		return {
			id: this.credentialId,
			rawId: this.credentialId,
			type: "public-key",
			response: {
				clientDataJSON: base64UrlEncode(clientDataJSON),
				authenticatorData: base64UrlEncode(authData),
				signature: base64UrlEncode(signature),
				userHandle: null,
			},
		};
	}

	/** the registration that made this passkey, over `challenge` */
	async register(challenge: string, origin: string): Promise<WebAuthnRegistrationPayload> {
		const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
		const id = base64UrlDecode(this.credentialId);
		const attested = concatBytes(new Uint8Array(16), new Uint8Array([id.length >> 8, id.length & 0xff]), id, base64UrlDecode(this.publicKeyCose));
		const authData = await this.authenticatorData(attested);
		const fmt = new TextEncoder().encode("fmt");
		const none = new TextEncoder().encode("none");
		const attStmt = new TextEncoder().encode("attStmt");
		const authDataKey = new TextEncoder().encode("authData");
		const attestationObject = Uint8Array.from([
			...cborHead(5, 3),
			...cborHead(3, fmt.length), ...fmt, ...cborHead(3, none.length), ...none,
			...cborHead(3, attStmt.length), ...attStmt, ...cborHead(5, 0),
			...cborHead(3, authDataKey.length), ...authDataKey, ...cborHead(2, authData.length), ...authData,
		]);
		return {
			id: this.credentialId,
			rawId: this.credentialId,
			type: "public-key",
			response: { clientDataJSON: base64UrlEncode(clientDataJSON), attestationObject: base64UrlEncode(attestationObject) },
		};
	}
}

const buffer = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;

/**
 * Answers `navigator.credentials.get` on `origin` with these passkeys (the
 * first allowed one, or the first). Returns the undo.
 */
export function installPasskeys(passkeys: VirtualPasskey[], origin: string): () => void {
	const nav = globalThis.navigator as unknown as Record<string, unknown>;
	const before = Object.getOwnPropertyDescriptor(nav, "credentials");
	Object.defineProperty(nav, "credentials", {
		configurable: true,
		value: {
			get: async ({ publicKey }: { publicKey: { challenge: Uint8Array; allowCredentials?: Array<{ id: Uint8Array }> } }) => {
				const allowed = publicKey.allowCredentials?.map((c) => base64UrlEncode(c.id));
				const passkey = passkeys.find((p) => !allowed || allowed.includes(p.credentialId));
				if (!passkey) return null;
				const payload = await passkey.assert(base64UrlEncode(publicKey.challenge), origin);
				return {
					id: payload.id,
					rawId: buffer(base64UrlDecode(payload.rawId)),
					response: {
						clientDataJSON: buffer(base64UrlDecode(payload.response.clientDataJSON)),
						authenticatorData: buffer(base64UrlDecode(payload.response.authenticatorData)),
						signature: buffer(base64UrlDecode(payload.response.signature)),
						userHandle: null,
					},
				};
			},
			create: async () => {
				throw new Error("installPasskeys: make passkeys with VirtualPasskey.create");
			},
		},
	});
	return () => {
		if (before) Object.defineProperty(nav, "credentials", before);
		else delete nav.credentials;
	};
}

// ---------------------------------------------------------------------------
// The invariant
// ---------------------------------------------------------------------------

/**
 * Runs a lying-Cloud scenario and fails if what `readTrust` returns changed:
 * pinned passkeys, the link record, grants, anything a test chooses to read.
 * The scenario may throw (most lies should be refused); its error is returned
 * so the test can check it was the right refusal.
 */
export async function expectTrustUnchanged(readTrust: () => unknown, scenario: () => Promise<unknown>): Promise<unknown> {
	const before = structuredClone(await readTrust());
	let error: unknown = null;
	try {
		await scenario();
	} catch (err) {
		// quiet: a refusal is the expected outcome; it's returned for the test to check
		error = err;
	}
	const after = await readTrust();
	if (!Bun.deepEquals(before, after, true)) {
		throw new Error(`A lying Cloud changed trust:\nbefore ${JSON.stringify(before)}\nafter  ${JSON.stringify(after)}`);
	}
	return error;
}
