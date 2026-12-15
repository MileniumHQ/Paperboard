// The door's WebAuthn checks against real software passkeys: both algorithms
// a computer pins, and the lies a page or a replay could tell.
import { describe, expect, test } from "bun:test";
import { base64UrlDecode, base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import { type Purpose, purposeChallenge, untrusted, Verified, verifyPasskey, verifyRegistration } from "@mileniumhq/paperapi/cloud/trust";
import { VirtualPasskey } from "../src/lyingCloud";

const RP = { rpId: "app.paperboard.dev", origins: ["https://app.paperboard.dev"] };
const ORIGIN = RP.origins[0]!;
const nonce = () => base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
const signIn = () => ({ kind: "account", nonce: nonce() }) satisfies Purpose;

async function registered(algorithm: "ES256" | "Ed25519" = "ES256") {
	const passkey = await VirtualPasskey.create(algorithm, RP.rpId);
	const n = nonce();
	const payload = await passkey.register(await purposeChallenge({ kind: "register", nonce: n }), ORIGIN);
	const reg = Verified.expect(await verifyRegistration({ nonce: n, payload, rp: RP }), "registration");
	return { passkey, reg };
}

async function touch(passkey: VirtualPasskey, purpose: Purpose, origin = ORIGIN) {
	return untrusted(await passkey.assert(await purposeChallenge(purpose), origin));
}

describe("WebAuthn", () => {
	test("verifies ES256 and Ed25519 registration and assertion", async () => {
		for (const algorithm of ["ES256", "Ed25519"] as const) {
			const { passkey, reg } = await registered(algorithm);
			expect(reg.credentialId).toBe(passkey.credentialId);
			expect(reg.algorithm).toBe(algorithm === "ES256" ? -7 : -8);
			const purpose = signIn();
			const verified = Verified.expect(await verifyPasskey({ purpose, assertion: await touch(passkey, purpose), publicKeyCose: reg.publicKeyCose, rp: RP, previousSignCount: reg.signCount }), "passkey");
			expect(verified.userVerified).toBe(true);
			expect(verified.signCount).toBeGreaterThan(reg.signCount);
		}
	});

	test("rejects a touch for another purpose, a wrong origin and a replayed count", async () => {
		const { passkey, reg } = await registered();
		const purpose = signIn();
		const good = await touch(passkey, purpose);
		const check = (p: Purpose, assertion: typeof good, previousSignCount?: number) => verifyPasskey({ purpose: p, assertion, publicKeyCose: reg.publicKeyCose, rp: RP, previousSignCount });
		await expect(check(signIn(), good)).rejects.toThrow("challenge mismatch");
		await expect(check({ kind: "reauth", nonce: purpose.nonce, action: "delete_account" }, good)).rejects.toThrow("challenge mismatch");
		const elsewhere = signIn();
		await expect(check(elsewhere, await touch(passkey, elsewhere, "https://evil.example"))).rejects.toThrow("origin");
		await expect(check(purpose, good, 99)).rejects.toThrow("signCount");
	});

	test("accepts a counterless passkey but rejects one whose counter falls back to zero", async () => {
		const { passkey, reg } = await registered();
		passkey.pinSignCount(0);
		const purpose = signIn();
		const counterless = Verified.expect(await verifyPasskey({ purpose, assertion: await touch(passkey, purpose), publicKeyCose: reg.publicKeyCose, rp: RP, previousSignCount: 0 }), "passkey");
		expect(counterless.signCount).toBe(0);
		const later = signIn();
		await expect(verifyPasskey({ purpose: later, assertion: await touch(passkey, later), publicKeyCose: reg.publicKeyCose, rp: RP, previousSignCount: 5 })).rejects.toThrow("signCount");
	});

	test("takes an ES256 signature in DER, and refuses one whose lengths don't add up", async () => {
		const { passkey, reg } = await registered();
		// what most authenticators send: SEQUENCE { INTEGER r, INTEGER s }, minimal and positive
		const integer = (half: Uint8Array) => {
			let i = 0;
			while (i < half.length - 1 && half[i] === 0) i++;
			const value = half[i]! & 0x80 ? [0, ...half.subarray(i)] : [...half.subarray(i)];
			return [0x02, value.length, ...value];
		};
		const asDer = (raw: Uint8Array) => {
			const body = [...integer(raw.subarray(0, 32)), ...integer(raw.subarray(32))];
			return Uint8Array.from([0x30, body.length, ...body]);
		};
		const signedWith = async (change: (der: Uint8Array) => Uint8Array) => {
			const purpose = signIn();
			const payload = await passkey.assert(await purposeChallenge(purpose), ORIGIN);
			const signature = base64UrlEncode(change(asDer(base64UrlDecode(payload.response.signature))));
			const assertion = untrusted({ ...payload, response: { ...payload.response, signature } });
			return verifyPasskey({ purpose, assertion, publicKeyCose: reg.publicKeyCose, rp: RP });
		};
		expect(Verified.expect(await signedWith((der) => der), "passkey").credentialId).toBe(passkey.credentialId);
		await expect(signedWith((der) => Uint8Array.from([...der, 0]))).rejects.toThrow("DER");
		await expect(signedWith((der) => Uint8Array.from([der[0]!, der[1]!, der[2]!, der[3]! + 1, ...der.subarray(4)]))).rejects.toThrow("DER");
		await expect(signedWith((der) => der.subarray(0, der.length - 1))).rejects.toThrow("DER");
	});
});
