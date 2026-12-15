// The Cloud trust contract: fixed vectors (checked against an independent
// implementation when they were made), strict codecs, the mesh key, link
// records, the link proof, sessions, and that nothing outside the door can
// pass for a verified value. Passkey round trips and the lying-Cloud
// invariant are in packages/testkit/test/cloudTrust.test.ts.
import { describe, expect, test } from "bun:test";
import { clientFinishHybrid, daemonRespondHybrid, E2ETunnelCipher, generateHybridClientKeyPair } from "../src/cloud";
import {
    b64,
    CloudContractError,
    decode,
    deriveSessionKeys,
    deviceApprovalInfo,
    linkRecord,
    MeshKey,
    mcpGrant,
    meshIdOf,
    newerLinkRecord,
    object,
    optional,
    purposeChallenge,
    readApprovalFragment,
    readJsonResponse,
    sessionDigest,
    signSessionHello,
    text,
    untrusted,
    Verified,
    verifyLinkAnswer,
    verifyLinkRecord,
    type LinkRecord,
    type SessionTranscript,
    type VerifiedLinkRecord,
} from "../src/cloud/trust";
import { base64UrlDecode, base64UrlEncode } from "../src/cloud/webauthn";

const fill = (byte: number, length = 32) => base64UrlEncode(new Uint8Array(length).fill(byte));
const MESH_PKCS8 = "MC4CAQAwBQYDK2VwBCIEIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g";
const MESH_PUBLIC = "ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ";
const MESH_ID = "qh13UARGuW4eiZOkVUswRgVe3c-mLO9gY04bALOBg5w";
/** an Ed25519 COSE key: the mesh public key, a valid point */
const COSE_ED25519 = "pAEBAycgBiFYIHm1Vi6P5lT5QHixEuipi6eQH4U65pW-1-DjkQutBJZk";
const RP = { rpId: "app.paperboard.dev", origins: ["https://app.paperboard.dev"] };

const transcript: SessionTranscript = {
    computerId: fill(6),
    daemonKey: fill(7),
    daemonNonce: fill(8),
    clientX25519: fill(9),
    clientMlKem: fill(10, 1184),
    daemonX25519: fill(11),
    mlKemCiphertext: fill(12, 1088),
};
const grant = { grantId: fill(5), meshId: MESH_ID, computerId: fill(6), clientName: "Claude ✓ é", scopes: ["files:read", "panels:list"], expiresAt: 1800000000000 };
const record: LinkRecord = {
    meshId: MESH_ID,
    epoch: 3,
    linked: { cloudOrigin: "https://api.paperboard.dev", appOrigin: "https://app.paperboard.dev", accountId: "acct_1" },
    controllers: [{ credentialId: fill(2), publicKeyCose: COSE_ED25519 }],
};

async function refusal(run: () => unknown): Promise<string> {
    try {
        await run();
    } catch (err) {
        if (err instanceof CloudContractError) return err.code;
        throw err;
    }
    throw new Error("expected a refusal");
}

describe("vectors", () => {
    test("the mesh id is the hash of the mesh public key", async () => {
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        expect(mesh.publicKey).toBe(MESH_PUBLIC);
        expect(mesh.meshId).toBe(MESH_ID);
        expect(await meshIdOf(MESH_PUBLIC)).toBe(MESH_ID);
    });

    test("the approval secret gives the same hash, code and fragment everywhere", async () => {
        const approval = await readApprovalFragment(`#pb1.${fill(1)}.${MESH_ID}`);
        expect(approval.secretHash).toBe("YMTTjE7q6DYx6pSHLYWpiMAlx6UHS5sXStODgEt8FgY");
        expect(approval.userCode).toBe("A5ZJ-AMSN");
        expect(approval.fragment).toBe(`pb1.${fill(1)}.${MESH_ID}`);
        expect((await readApprovalFragment(`pb1.${fill(1)}`)).meshId).toBeNull();
    });

    test("every purpose has its own challenge", async () => {
        const secretHash = "YMTTjE7q6DYx6pSHLYWpiMAlx6UHS5sXStODgEt8FgY";
        const challenges = {
            account: await purposeChallenge({ kind: "account", nonce: fill(3) }),
            register: await purposeChallenge({ kind: "register", nonce: fill(3) }),
            reauth: await purposeChallenge({ kind: "reauth", nonce: fill(3), action: "delete_account" }),
            device: await purposeChallenge({ kind: "device", approvalId: fill(4), nonce: fill(3), secretHash }),
            link: await purposeChallenge({ kind: "link", approvalId: fill(4), nonce: fill(3), secretHash, meshId: MESH_ID }),
            session: await purposeChallenge({ kind: "session", transcript }),
            mcp_grant: await purposeChallenge({ kind: "mcp_grant", grant }),
        };
        expect(challenges).toEqual({
            account: "3wMpYXdmFRkXOEIsKAjIJyka-OtxTJSiMms8vfSbiYA",
            register: "K-fT43t9g0zpcNiDUwN9HdVB5CQX1Kq92n6xlz9Sp0Y",
            reauth: "RrR7MdOWR_FkMrlv7eAygr-B6z-PrGHG9KJG7KkH4IE",
            device: "2ntWEUAdOIixKDkMdf5WOWB_VTfWkSIJHdHTt0wobi4",
            link: "U3NKa76eb_fKQxHA3KwOxQPyRmep20TSX_k-TvIf5cs",
            session: "PsTGopxHkMZSSfMlEr8BttBxNqCl4rtZkV2aoB0VEGs",
            mcp_grant: "pgMxc-zhd2o9Ik4pOydFvYV67RLM5p-07Q1jd_C1XmU",
        });
        expect(base64UrlEncode(await sessionDigest(transcript))).toBe("3-jFbeTf-jtRR4E3Evy602W4NT-tLs7Rh0WDV7i3bx4");
    });

    test("mesh signatures are deterministic Ed25519 over the canonical bytes", async () => {
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        expect(await mesh.certifyMember(fill(6), fill(7))).toBe("nHHK-yperNU4ddEPNDiTD9RNpVFvvO3fzjHt5icnv5FxIxw3VMC24tLK5W0kMYLnWNY_8txHIEKwODA4jETOBg");
        expect((await mesh.signLinkRecord(record)).signature).toBe("0L4Gw70G6woIKYBWtA0XqkibqK5jucVDkguMlfq-u5Cvryfs5_3u3QMWAohw8kmenE8APLyvIMqNUAU1qHrGCw");
    });

    test("the link proof is HMAC-SHA256 under S: a right proof gets to the passkey check, a wrong one stops there", async () => {
        const approval = await readApprovalFragment(`pb1.${fill(1)}.${MESH_ID}`);
        const answer = {
            approvalId: fill(4),
            nonce: fill(3),
            credentialId: fill(2),
            publicKeyCose: COSE_ED25519,
            assertion: { id: fill(2), rawId: fill(2), type: "public-key", response: { clientDataJSON: fill(13), authenticatorData: fill(14, 37), signature: fill(15, 64) } },
            proof: "wE_CXpiuIKM-TnVwRryFY63GsonCTEbQ16SrggRbM0Y",
        };
        expect(await refusal(() => verifyLinkAnswer({ approval, answer: untrusted(answer), rp: RP }))).toBe("bad_signature");
        expect(await refusal(() => verifyLinkAnswer({ approval, answer: untrusted({ ...answer, proof: fill(0) }), rp: RP }))).toBe("bad_proof");
        const otherSecret = await readApprovalFragment(`pb1.${fill(9)}.${MESH_ID}`);
        expect(await refusal(() => verifyLinkAnswer({ approval: otherSecret, answer: untrusted(answer), rp: RP }))).toBe("bad_proof");
    });
});

describe("codecs", () => {
    const info = { approvalId: fill(1), deviceName: "Desk", kind: "desktop", nonce: fill(2), expiresAt: 5, meshId: MESH_ID, secretHash: fill(3) };

    test("a well-formed value decodes to itself", () => {
        expect(decode(deviceApprovalInfo, untrusted(info))).toEqual(info as never);
    });

    const malformed: [string, unknown][] = [
        ["an unknown key", { ...info, extra: 1 }],
        ["a missing key", { ...info, nonce: undefined }],
        ["a short id", { ...info, approvalId: fill(1, 31) }],
        ["padded base64", { ...info, nonce: `${fill(2)}=` }],
        ["non-canonical base64", { ...info, nonce: `${fill(2).slice(0, -1)}F` }],
        ["a control character", { ...info, deviceName: "De\u0007sk" }],
        ["a lone surrogate", { ...info, deviceName: "De\uD800sk" }],
        ["an unknown kind", { ...info, kind: "toaster" }],
        ["a float", { ...info, expiresAt: 1.5 }],
        ["an array for an object", [info]],
        ["a prototype trick", Object.assign(Object.create({ approvalId: fill(1) }), { ...info, approvalId: undefined })],
    ];
    for (const [name, value] of malformed) {
        test(`refuses ${name}`, () => {
            expect(() => decode(deviceApprovalInfo, untrusted(value))).toThrow(CloudContractError);
        });
    }

    test("lists that must be sorted and unique are", () => {
        expect(() => decode(mcpGrant, untrusted({ ...grant, scopes: ["panels:list", "files:read"] }))).toThrow(CloudContractError);
        expect(() => decode(mcpGrant, untrusted({ ...grant, scopes: ["files:read", "files:read"] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, linked: null }))).toThrow(CloudContractError);
    });

    test("optional fields are absent or valid, never null", () => {
        const codec = object({ a: optional(text(4)) });
        expect(decode(codec, untrusted({}))).toEqual({});
        expect(() => decode(codec, untrusted({ a: null }))).toThrow(CloudContractError);
        expect(() => decode(b64([1, 2]), untrusted(fill(1, 3)))).toThrow(CloudContractError);
    });

    test("a Cloud response is refused when redirected or too large, before it's parsed", async () => {
        expect(await refusal(() => readJsonResponse(new Response(null, { status: 302, headers: { location: "/x" } }), 100))).toBe("redirected");
        expect(await refusal(() => readJsonResponse(new Response("x".repeat(101)), 100))).toBe("too_large");
        const stream = new ReadableStream({
            pull(controller) {
                controller.enqueue(new Uint8Array(64));
            },
        });
        expect(await refusal(() => readJsonResponse(new Response(stream), 1000))).toBe("too_large");
        expect(await refusal(() => readJsonResponse(new Response("{"), 100))).toBe("malformed");
        expect(await readJsonResponse(Response.json({ ok: true }), 100)).toEqual(untrusted({ ok: true }));
    });

    test("an approval fragment is exactly one form", async () => {
        for (const bad of ["", "pb1.", `pb2.${fill(1)}`, `pb1.${fill(1)}.${MESH_ID}.x`, `pb1.${fill(1, 31)}`, `pb1.${fill(1)}=`]) {
            expect(await refusal(() => readApprovalFragment(bad))).toBe("malformed");
        }
    });
});

describe("mesh key and link records", () => {
    test("a mesh key survives pairing with the same id", async () => {
        const mesh = await MeshKey.create();
        const joined = await MeshKey.fromPairing(await mesh.exportForPairing());
        expect(joined.meshId).toBe(mesh.meshId);
        expect(joined.publicKey).toBe(mesh.publicKey);
    });

    test("a link record verifies only under its own mesh key, untouched", async () => {
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        const signed = await mesh.signLinkRecord(record);
        const verified = await verifyLinkRecord({ signed: untrusted(signed), meshPublicKey: MESH_PUBLIC });
        expect(Verified.expect(verified, "link_record")).toEqual(signed);

        const other = await MeshKey.create();
        expect(await refusal(() => verifyLinkRecord({ signed: untrusted(signed), meshPublicKey: other.publicKey }))).toBe("wrong_target");
        const raised = { ...signed, record: { ...signed.record, epoch: 4 } };
        expect(await refusal(() => verifyLinkRecord({ signed: untrusted(raised), meshPublicKey: MESH_PUBLIC }))).toBe("bad_signature");
        const unlinked = { ...signed, record: { ...signed.record, linked: null, controllers: [] } };
        expect(await refusal(() => verifyLinkRecord({ signed: untrusted(unlinked), meshPublicKey: MESH_PUBLIC }))).toBe("bad_signature");
    });

    test("the higher epoch wins, and a tie picks the same record on every computer", async () => {
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        const at = async (r: LinkRecord): Promise<VerifiedLinkRecord> => verifyLinkRecord({ signed: untrusted(await mesh.signLinkRecord(r)), meshPublicKey: MESH_PUBLIC });
        const old = await at(record);
        const unlinked = await at({ meshId: MESH_ID, epoch: 4, linked: null, controllers: [] });
        expect(await newerLinkRecord(old, unlinked)).toBe(unlinked);
        expect(await newerLinkRecord(unlinked, old)).toBe(unlinked);
        const tie = await at({ ...record, linked: { ...record.linked!, accountId: "acct_2" } });
        expect(await newerLinkRecord(old, tie)).toBe(await newerLinkRecord(tie, old));
    });

    test("only ES256 and Ed25519 keys of full order can be trusted", async () => {
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        const cose = (entries: number[]) => base64UrlEncode(Uint8Array.from(entries));
        const ed = (raw: Uint8Array) => cose([0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21, 0x58, 0x20, ...raw]);
        const identity = new Uint8Array(32);
        identity[0] = 1;
        const order8 = Uint8Array.from(Buffer.from("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", "hex"));
        const order8Signed = Uint8Array.from(order8);
        order8Signed[31]! |= 0x80;
        const pastField = new Uint8Array(32).fill(0xff);
        pastField[0] = 0xee;
        pastField[31] = 0x7f;
        // kty 3 (RSA), alg -257, a 32-byte n and e = 65537: an RS256 key
        const rs256 = cose([0xa4, 0x01, 0x03, 0x03, 0x39, 0x01, 0x00, 0x20, 0x58, 0x20, ...new Uint8Array(32).fill(0xc5), 0x21, 0x43, 0x01, 0x00, 0x01]);
        for (const weak of [ed(identity), ed(order8), ed(order8Signed), ed(pastField), rs256]) {
            const bad = { ...record, controllers: [{ credentialId: fill(2), publicKeyCose: weak }] };
            expect(await refusal(() => mesh.signLinkRecord(bad))).toBe("unsupported_algorithm");
        }
    });
});

describe("sessions", () => {
    test("both ends derive the same keys from a real hybrid exchange, and a changed transcript doesn't", async () => {
        const client = await generateHybridClientKeyPair();
        const daemon = await daemonRespondHybrid(client.x25519PublicKeyRaw, client.mlKemPublicKey);
        const clientSecret = await clientFinishHybrid(client, daemon.daemonX25519PublicKeyRaw, daemon.mlKemCiphertext);
        const t: SessionTranscript = {
            ...transcript,
            clientX25519: base64UrlEncode(client.x25519PublicKeyRaw),
            clientMlKem: base64UrlEncode(client.mlKemPublicKey),
            daemonX25519: base64UrlEncode(daemon.daemonX25519PublicKeyRaw),
            mlKemCiphertext: base64UrlEncode(daemon.mlKemCiphertext),
        };
        const clientSide = new E2ETunnelCipher("client", await deriveSessionKeys(clientSecret, t));
        const daemonSide = new E2ETunnelCipher("daemon", await deriveSessionKeys(daemon.sharedSecret, t));
        const frame = await clientSide.encryptJson({ kind: "ready" });
        expect(await daemonSide.decryptJson(frame.seq, frame.ciphertext)).toEqual({ kind: "ready" });
        await expect(daemonSide.decryptJson(frame.seq, frame.ciphertext)).rejects.toThrow();

        // two copies of one frame at once: only one gets through
        const racing = new E2ETunnelCipher("daemon", await deriveSessionKeys(daemon.sharedSecret, t));
        const results = await Promise.allSettled([racing.decryptJson(0, frame.ciphertext), racing.decryptJson(0, frame.ciphertext)]);
        expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);

        const swapped = new E2ETunnelCipher("daemon", await deriveSessionKeys(daemon.sharedSecret, { ...t, daemonNonce: fill(99) }));
        const next = await clientSide.encryptJson({ kind: "heartbeat", at: 1 });
        await expect(swapped.decryptJson(0, next.ciphertext)).rejects.toThrow();
    });

    test("the daemon's hello signature covers the whole transcript", async () => {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const a = await signSessionHello(pair.privateKey, transcript);
        const b = await signSessionHello(pair.privateKey, { ...transcript, daemonNonce: fill(99) });
        expect(a).not.toBe(b);
        expect(base64UrlDecode(a)).toHaveLength(64);
    });
});

describe("Verified", () => {
    test("nothing but the door makes one", async () => {
        // a lookalike object: the type system refuses it, and so does the runtime check behind it
        const forged = { kind: "link_record", value: {} };
        expect(await refusal(() => Verified.expect(forged as never, "link_record"))).toBe("bad_proof");
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        const real = await verifyLinkRecord({ signed: untrusted(await mesh.signLinkRecord(record)), meshPublicKey: MESH_PUBLIC });
        expect(await refusal(() => Verified.expect(real as never, "mcp_grant"))).toBe("bad_proof");
        expect(Object.isFrozen(Verified.expect(real, "link_record").record.controllers[0])).toBe(true);
        expect(JSON.parse(JSON.stringify(real))).toEqual({});
    });
});
