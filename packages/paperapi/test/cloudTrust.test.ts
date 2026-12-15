// The Cloud trust contract: fixed vectors (checked against an independent
// implementation when they were made), strict codecs, the link secret, the
// mesh key's transitions and merge rule, and that nothing outside the door
// can pass for a verified value. Passkey round trips, sessions and the
// lying-Cloud invariant are in packages/testkit/test/cloudTrust.test.ts.
import { describe, expect, test } from "bun:test";
import {
    b64,
    CloudContractError,
    computerIdOf,
    computerName,
    cutText,
    decode,
    deviceApprovalInfo,
    LINK_SECRET_MS,
    linkRecord,
    MESH_LINEAGE_MAX,
    MESH_REMOVED_MAX,
    MeshKey,
    type MeshState,
    mcpGrant,
    meshFactEnvelope,
    MESH_FACTS_MAX_BYTES,
    meshIdOf,
    openMeshFacts,
    object,
    optional,
    PendingLink,
    passkeyAssert,
    purposeChallenge,
    readApprovalFragment,
    readJsonResponse,
    relyingPartyOf,
    sessionDigest,
    sealMeshFacts,
    settleMesh,
    text,
    untrusted,
    Verified,
    verifyLinkAnswer,
    verifyLinkRecord,
    type LinkRecord,
    type SessionTranscript,
    type VerifiedLinkRecord,
    isText,
} from "../src/cloud/trust";
import { signSessionHello } from "../src/cloud/trust/door";
import { base64UrlDecode, base64UrlEncode } from "../src/cloud/webauthn";

const fill = (byte: number, length = 32) => base64UrlEncode(new Uint8Array(length).fill(byte));
const MESH_PKCS8 = "MC4CAQAwBQYDK2VwBCIEIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g";
const MESH_PUBLIC = "ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ";
const MESH_ID = "qh13UARGuW4eiZOkVUswRgVe3c-mLO9gY04bALOBg5w";
/** a browser key is only bytes to a challenge: any 65 do */
const BROWSER_KEY = fill(4, 65);
/** the mesh `record` was rotated from: its key (seed 0x21…0x40), id, and its handoff to MESH_ID */
const OLDER_PUBLIC = "5_FioQvsVZr-oZXk3OhLaVaNXSywlj60RsBoXisX8vA";
const OLDER_ID = "xc3ew4ftdrYosoQRtCrN3vW0OXliW9oWncgsIYkrqqM";
const HANDOFF = { publicKey: OLDER_PUBLIC, signature: "vf7EmWzg-LtOE8JaHaIO-sEiGCdEwkimJvV1wtaZXLBWFokl9EahkqqhjSSMIkW6Zdc1iDy2wwZxmCX8iGLECw" };
/** an Ed25519 COSE key: the mesh public key, a valid point */
const COSE_ED25519 = "pAEBAycgBiFYIHm1Vi6P5lT5QHixEuipi6eQH4U65pW-1-DjkQutBJZk";
/** two more valid Ed25519 COSE keys, for records with three passkeys */
const COSE_B = "pAEBAycgBiFYIBfLefsrQSDysexl5BmNbgiyjoE_6wHkpACDm4XhgIDO";
const COSE_C = "pAEBAycgBiFYINdZeTu8E6KBmoJ8dq22-6ikmu4Af0ny0JktmbglrSxI";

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
    controllers: [{ credentialId: fill(2), publicKeyCose: COSE_ED25519, since: 1 }],
    removed: [],
    lineage: [OLDER_ID],
    handoffs: [HANDOFF],
};
/** `record`, signed by the mesh key (node:crypto made these) */
const RECORD_SIGNATURE = "Q6GsVEE4Gj-SRLOra-pb54wBO6y5vPeR253-HexUvg-novD_SD5F4qqCzJCv06eu1tS_OMiITp3O5t9tc9FuCw";
/** `record` unlinked at epoch 4: its passkey removed for good */
const UNLINKED_SIGNATURE = "-1haHnYbK88Ll_Fida9LhPPCJeUZteuZmpcLa6fzvH917P9NS6A1Bi_5iaSOKvmjuRzeGVqDSMgmqfTEVCqrDw";
/** a record with three passkeys, and its signature */
const three: LinkRecord = {
    ...record,
    controllers: [
        { credentialId: fill(2), publicKeyCose: COSE_ED25519, since: 1 },
        { credentialId: fill(3), publicKeyCose: COSE_B, since: 2 },
        { credentialId: fill(4), publicKeyCose: COSE_C, since: 3 },
    ],
    lineage: [],
    handoffs: [],
};
const THREE_SIGNATURE = "U9HEvTFnfFkBO4HNdhSTueAmCiPQt7RlzN43eWymIZFFVgu95Dd5Ea7JWHyuFyhavm4AcdxcyFSlf2KFeKZ8BA";

async function meshAt(r: LinkRecord, signature: string): Promise<MeshState> {
    const meshKey = await MeshKey.fromPairing(MESH_PKCS8);
    return { meshKey, record: await verifyLinkRecord({ signed: untrusted({ record: r, signature }), meshKey }) };
}
const recordOf = (r: VerifiedLinkRecord) => Verified.expect(r, "link_record").record;
const signatureOf = (r: VerifiedLinkRecord) => Verified.expect(r, "link_record").signature;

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
            session: await purposeChallenge({ kind: "session", transcript, browserKey: BROWSER_KEY }),
            mcp_grant: await purposeChallenge({ kind: "mcp_grant", grant }),
        };
        expect(challenges).toEqual({
            account: "3wMpYXdmFRkXOEIsKAjIJyka-OtxTJSiMms8vfSbiYA",
            register: "K-fT43t9g0zpcNiDUwN9HdVB5CQX1Kq92n6xlz9Sp0Y",
            reauth: "RrR7MdOWR_FkMrlv7eAygr-B6z-PrGHG9KJG7KkH4IE",
            device: "2ntWEUAdOIixKDkMdf5WOWB_VTfWkSIJHdHTt0wobi4",
            link: "U3NKa76eb_fKQxHA3KwOxQPyRmep20TSX_k-TvIf5cs",
            session: "vGIKDQkEIVoQZvr0LiX2A0_jAnT-YFK_JQaSilr2FYU",
            mcp_grant: "pgMxc-zhd2o9Ik4pOydFvYV67RLM5p-07Q1jd_C1XmU",
        });
        expect(base64UrlEncode(await sessionDigest(transcript))).toBe("3-jFbeTf-jtRR4E3Evy602W4NT-tLs7Rh0WDV7i3bx4");
    });

    test("mesh signatures are deterministic Ed25519 over the canonical bytes", async () => {
        const mesh = await MeshKey.fromPairing(MESH_PKCS8);
        expect(await mesh.certifyMember(await computerIdOf(fill(7)), fill(7), "Desk")).toBe("GmiKm-J7zCYsyuYoE9cR52etpfTfCiZIswH9xb8ESBXwDJHNI3AC9ao6T6iScMh98VtAMflz24wRWubu6jicAg");
        // a computer's id is its key's; a certificate for another key's id is refused
        await expect(mesh.certifyMember(fill(6), fill(7), "Desk")).rejects.toMatchObject({ code: "wrong_target" });
        const { meshKey, record: verified } = await meshAt(record, RECORD_SIGNATURE);
        expect(signatureOf(await meshKey.unlink(verified))).toBe(UNLINKED_SIGNATURE);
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
        expect(() => decode(linkRecord, untrusted({ ...record, lineage: [OLDER_ID, OLDER_ID], handoffs: [HANDOFF, HANDOFF] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, lineage: [MESH_ID] }))).toThrow(CloudContractError);
        const long = Array.from({ length: MESH_LINEAGE_MAX + 1 }, (_, i) => fill(30 + i));
        expect(() => decode(linkRecord, untrusted({ ...record, lineage: long, handoffs: long.map(() => HANDOFF) }))).toThrow(CloudContractError);
        // one handoff per mesh in the lineage, no more and no fewer
        expect(() => decode(linkRecord, untrusted({ ...record, handoffs: [] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, lineage: [], handoffs: [HANDOFF] }))).toThrow(CloudContractError);

        // removals: sorted, bounded, older than the record, and never a passkey it still trusts
        const gone = (credentialId: string, since: number) => ({ credentialId, since });
        expect(decode(linkRecord, untrusted({ ...record, removed: [gone(fill(2), 2), gone(fill(3), 1)] })).removed).toHaveLength(2);
        expect(() => decode(linkRecord, untrusted({ ...record, removed: [gone(fill(3), 1), gone(fill(2), 2)] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, removed: [gone(fill(3), 1), gone(fill(3), 1)] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, removed: [gone(fill(2), 1)] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, removed: [gone(fill(3), 3)] }))).toThrow(CloudContractError);
        expect(() => decode(linkRecord, untrusted({ ...record, controllers: [{ ...record.controllers[0]!, since: 4 }] }))).toThrow(CloudContractError);
        const many = Array.from({ length: MESH_REMOVED_MAX + 1 }, (_, i) => gone(fill(3), i + 1));
        expect(() => decode(linkRecord, untrusted({ ...record, epoch: 100, removed: many }))).toThrow(CloudContractError);
    });

    test("decode reads only Untrusted values", () => {
        // @ts-expect-error a plain value has to be marked Untrusted (or go through the codec directly)
        expect(() => decode(linkRecord, { ...record, linked: null })).toThrow(CloudContractError);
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

describe("the link secret", () => {
    const pendingFor = (now = 1_000) => PendingLink.create({ meshId: MESH_ID, cloudOrigin: "https://api.paperboard.dev", appOrigin: "https://app.paperboard.dev", now });
    const answer = (approvalId = fill(4)) =>
        untrusted({
            approvalId,
            nonce: fill(3),
            credentialId: fill(2),
            publicKeyCose: COSE_ED25519,
            assertion: { id: fill(2), rawId: fill(2), type: "public-key", response: { clientDataJSON: fill(13), authenticatorData: fill(14, 37), signature: fill(15, 64) } },
            proof: fill(0),
        });

    test("S stays local: Cloud sees its hash, the page gets it in the fragment", async () => {
        const pending = await pendingFor();
        const page = await readApprovalFragment(`#${pending.fragment}`);
        expect(page.secretHash).toBe(pending.secretHash);
        expect(page.userCode).toBe(pending.userCode);
        expect(page.meshId).toBe(MESH_ID);
        expect(JSON.stringify(pending)).not.toContain(page.secret);
        expect(JSON.stringify({ ...pending })).not.toContain(page.secret);
    });

    test("an answer is checked once, whatever it says", async () => {
        const pending = await pendingFor();
        expect(await refusal(() => verifyLinkAnswer({ pending, answer: answer(), now: 1_000 }))).toBe("bad_proof");
        expect(pending.used).toBe(true);
        // a second answer, even a different one, finds no S to check against
        expect(await refusal(() => verifyLinkAnswer({ pending, answer: answer(fill(9)), now: 1_000 }))).toBe("bad_proof");
    });

    test("an answer after the secret's ten minutes is refused, and uses it up", async () => {
        const pending = await pendingFor(1_000);
        expect(await refusal(() => verifyLinkAnswer({ pending, answer: answer(), now: 1_000 + LINK_SECRET_MS + 1 }))).toBe("expired");
        expect(pending.used).toBe(true);
    });

    test("a pending link names only real origins", async () => {
        expect(await refusal(() => PendingLink.create({ meshId: MESH_ID, cloudOrigin: "https://api.paperboard.dev/x", appOrigin: "https://app.paperboard.dev", now: 0 }))).toBe("malformed");
        expect(relyingPartyOf("https://app.paperboard.dev")).toEqual({ rpId: "app.paperboard.dev", origins: ["https://app.paperboard.dev"] });
    });
});

describe("the mesh key", () => {
    test("a mesh key survives pairing with the same id, and a new mesh starts unlinked", async () => {
        const { meshKey, record: first } = await MeshKey.create();
        const joined = await MeshKey.fromPairing(await meshKey.exportForPairing());
        expect(joined.meshId).toBe(meshKey.meshId);
        expect(joined.publicKey).toBe(meshKey.publicKey);
        expect(recordOf(first)).toEqual({ meshId: meshKey.meshId, epoch: 0, linked: null, controllers: [], removed: [], lineage: [], handoffs: [] });
    });

    test("a link record verifies only under its own mesh key, untouched", async () => {
        const { meshKey, record: verified } = await meshAt(record, RECORD_SIGNATURE);
        expect(Verified.expect(verified, "link_record")).toEqual({ record, signature: RECORD_SIGNATURE });

        const signed = { record, signature: RECORD_SIGNATURE };
        const other = (await MeshKey.create()).meshKey;
        expect(await refusal(() => verifyLinkRecord({ signed: untrusted(signed), meshKey: other }))).toBe("wrong_target");
        for (const changed of [{ ...record, epoch: 4 }, { ...record, linked: null, controllers: [] }, { ...record, lineage: [], handoffs: [] }]) {
            expect(await refusal(() => verifyLinkRecord({ signed: untrusted({ ...signed, record: changed }), meshKey }))).toBe("bad_signature");
        }
    });

    test("only ES256 and Ed25519 keys of full order can be trusted", async () => {
        const meshKey = await MeshKey.fromPairing(MESH_PKCS8);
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
            const bad = { ...record, controllers: [{ credentialId: fill(2), publicKeyCose: weak, since: 1 }] };
            expect(await refusal(() => verifyLinkRecord({ signed: untrusted({ record: bad, signature: RECORD_SIGNATURE }), meshKey }))).toBe("unsupported_algorithm");
        }
    });

    test("each transition starts from the record it replaces and moves the epoch by one", async () => {
        const { meshKey, record: start } = await meshAt(three, THREE_SIGNATURE);
        const fewer = await meshKey.removePasskey(start, fill(3));
        expect(recordOf(fewer)).toMatchObject({ epoch: 4, controllers: [three.controllers[0], three.controllers[2]], removed: [{ credentialId: fill(3), since: 2 }] });
        expect(await refusal(() => meshKey.removePasskey(start, fill(9)))).toBe("wrong_target");
        const last = await meshKey.removePasskey(await meshKey.removePasskey(start, fill(2)), fill(3));
        expect(await refusal(() => meshKey.removePasskey(last, fill(4)))).toBe("wrong_target");

        const unlinked = await meshKey.unlink(start);
        expect(recordOf(unlinked)).toEqual({ ...three, epoch: 4, linked: null, controllers: [], removed: three.controllers.map(({ credentialId, since }) => ({ credentialId, since })) });
        expect(await meshKey.unlink(unlinked)).toBe(unlinked);

        // a key never moves another mesh's record
        const other = (await MeshKey.create()).meshKey;
        expect(await refusal(() => other.unlink(start))).toBe("wrong_target");
        // and nothing but a door proof stands for a record
        expect(await refusal(() => meshKey.unlink({ record: three, signature: THREE_SIGNATURE } as never))).toBe("bad_proof");
    });

    test("a rotation is a new mesh one epoch on, with the same link and the old mesh in its lineage", async () => {
        const { meshKey, record: start } = await meshAt(record, RECORD_SIGNATURE);
        const rotated = await meshKey.rotate(start);
        expect(rotated.meshKey.meshId).not.toBe(MESH_ID);
        const handoffs = recordOf(rotated.record).handoffs;
        expect(recordOf(rotated.record)).toEqual({ ...record, meshId: rotated.meshKey.meshId, epoch: 4, lineage: [MESH_ID, OLDER_ID], handoffs: [{ publicKey: MESH_PUBLIC, signature: handoffs[0]!.signature }, HANDOFF] });

        let state: MeshState = rotated;
        for (let i = 0; i < MESH_LINEAGE_MAX + 2; i++) state = await state.meshKey.rotate(state.record);
        expect(recordOf(state.record).lineage).toHaveLength(MESH_LINEAGE_MAX);
    });
});

describe("the merge rule", () => {
    test("the higher epoch wins", async () => {
        const { meshKey, record: start } = await meshAt(three, THREE_SIGNATURE);
        const later = await meshKey.removePasskey(start, fill(2));
        expect(await meshKey.merge(start, later)).toBe(later);
        expect(await meshKey.merge(later, start)).toBe(later);
    });

    test("on a tie, unlinked wins: a revocation is never undone", async () => {
        const { meshKey, record: start } = await meshAt(three, THREE_SIGNATURE);
        const unlinked = await meshKey.unlink(start);
        const fewer = await meshKey.removePasskey(start, fill(2));
        expect(await meshKey.merge(unlinked, fewer)).toBe(unlinked);
        expect(await meshKey.merge(fewer, unlinked)).toBe(unlinked);
    });

    test("two linked records on a tie keep only the passkeys both trust, one epoch on, the same everywhere", async () => {
        const { meshKey, record: start } = await meshAt(three, THREE_SIGNATURE);
        const withoutA = await meshKey.removePasskey(start, fill(2));
        const withoutB = await meshKey.removePasskey(start, fill(3));
        const ab = await meshKey.merge(withoutA, withoutB);
        const ba = await meshKey.merge(withoutB, withoutA);
        expect(recordOf(ab)).toEqual({ ...three, epoch: 5, controllers: [three.controllers[2]], removed: [{ credentialId: fill(2), since: 1 }, { credentialId: fill(3), since: 2 }] });
        expect(signatureOf(ab)).toBe(signatureOf(ba));

        // nothing in common: the mesh ends unlinked
        const onlyA = await meshKey.removePasskey(await meshKey.removePasskey(start, fill(3)), fill(4));
        const onlyB = await meshKey.removePasskey(await meshKey.removePasskey(start, fill(2)), fill(4));
        expect(recordOf(await meshKey.merge(onlyA, onlyB))).toMatchObject({ epoch: 6, linked: null, controllers: [] });
    });

    test("a rotation wins over the mesh it came from, however far that one went on", async () => {
        const current = await meshAt(three, THREE_SIGNATURE);
        const rotated = { ...(await current.meshKey.rotate(current.record)), removedHere: [], endorsement: null };
        // a computer that missed the rotation kept changing the old mesh, removing two passkeys itself
        const record = await current.meshKey.removePasskey(await current.meshKey.removePasskey(current.record, fill(2)), fill(3));
        const stale = { meshKey: current.meshKey, record, removedHere: recordOf(record).removed, endorsement: null };
        expect(recordOf(stale.record).epoch).toBeGreaterThan(recordOf(rotated.record).epoch);
        // its removals still hold in the rotation, the same record on both sides
        const onStale = await settleMesh(stale, rotated);
        const onRotated = await settleMesh(rotated, stale);
        expect(onStale).toMatchObject({ kept: "merged", lostRotation: false, meshKey: rotated.meshKey });
        expect(onRotated).toMatchObject({ kept: "merged", lostRotation: false, meshKey: rotated.meshKey });
        expect(recordOf(onStale.record)).toMatchObject({ meshId: rotated.meshKey.meshId, epoch: 5, controllers: [three.controllers[2]] });
        expect(signatureOf(onStale.record)).toBe(signatureOf(onRotated.record));
        // a rotation already holding them is kept as it is
        expect(await settleMesh({ ...onStale, removedHere: [], endorsement: null }, stale)).toMatchObject({ kept: "current", record: onStale.record });
    });

    test("a removal the old mesh only heard stays there: what the old key signs can't unlink the rotation", async () => {
        const current = await meshAt(three, THREE_SIGNATURE);
        const rotated = { ...(await current.meshKey.rotate(current.record)), removedHere: [], endorsement: null };
        // a computer taken out still holds the old key: it unlinks the old mesh, and a computer that missed the rotation hears it
        const heard = { meshKey: current.meshKey, record: await current.meshKey.unlink(current.record), removedHere: [], endorsement: null };
        expect(await settleMesh(heard, rotated)).toMatchObject({ kept: "offered", meshKey: rotated.meshKey, record: rotated.record });
        expect(await settleMesh(rotated, heard)).toMatchObject({ kept: "current", meshKey: rotated.meshKey, record: rotated.record });
    });

    test("two unlinked rotations of one mesh settle on the same one everywhere, and the loser knows", async () => {
        const start = await meshAt(record, RECORD_SIGNATURE);
        const unlinked = { meshKey: start.meshKey, record: await start.meshKey.unlink(start.record) };
        const x = { ...(await start.meshKey.rotate(unlinked.record)), removedHere: [], endorsement: null };
        const y = { ...(await start.meshKey.rotate(unlinked.record)), removedHere: [], endorsement: null };
        const onX = await settleMesh(x, y);
        const onY = await settleMesh(y, x);
        expect(onX.meshKey.meshId).toBe(onY.meshKey.meshId);
        expect([onX.lostRotation, onY.lostRotation].sort()).toEqual([false, true]);
    });

    test("two linked rotations no passkey endorsed stay apart: the old key can make one, as far ahead as it likes", async () => {
        const start = await meshAt(record, RECORD_SIGNATURE);
        const x = { ...(await start.meshKey.rotate(start.record)), removedHere: [], endorsement: null };
        let y: MeshState = await start.meshKey.rotate(start.record);
        for (let i = 0; i < 5; i++) y = await y.meshKey.rotate(y.record);
        // y's lineage passes through rotations of its own, but still meets x's
        const far = { ...y, removedHere: [], endorsement: null };
        expect(await settleMesh(x, far)).toMatchObject({ kept: "current", meshKey: x.meshKey, lostRotation: false });
        expect(await settleMesh(far, x)).toMatchObject({ kept: "current", meshKey: far.meshKey, lostRotation: false });
    });

    test("the same mesh merges, and an unrelated mesh is refused", async () => {
        const { meshKey, record: start } = await meshAt(three, THREE_SIGNATURE);
        const unlinked = await meshKey.unlink(start);
        const settling = (state: MeshState) => ({ ...state, removedHere: [], endorsement: null });
        expect(await settleMesh(settling({ meshKey, record: start }), settling({ meshKey, record: unlinked }))).toMatchObject({ kept: "offered", record: unlinked });
        const stranger = await MeshKey.create();
        expect(await refusal(() => settleMesh(settling({ meshKey, record: start }), settling(stranger)))).toBe("wrong_target");
        // a record paired with a key it doesn't belong to
        expect(await refusal(() => settleMesh(settling({ meshKey, record: start }), settling({ meshKey: stranger.meshKey, record: start })))).toBe("wrong_target");
    });
});

describe("sessions", () => {
    test("a page can't ask for a session touch on its own", async () => {
        // the type refuses it; the runtime refuses a cast before any prompt
        const session = { kind: "session", transcript } as unknown as Parameters<typeof passkeyAssert>[0];
        expect(await refusal(() => passkeyAssert(session, { rpId: "app.paperboard.dev" }))).toBe("wrong_target");
    });

    test("the daemon's hello signature covers the whole transcript", async () => {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const a = await signSessionHello(pair.privateKey, transcript);
        const b = await signSessionHello(pair.privateKey, { ...transcript, daemonNonce: fill(99) });
        expect(a).not.toBe(b);
        expect(base64UrlDecode(a)).toHaveLength(64);
    });
});

describe("mesh facts", () => {
    const facts = { version: 1, lines: ["drive", "gameserver"] };
    async function sealed() {
        const identity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const signerKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey)));
        const meshSecret = crypto.getRandomValues(new Uint8Array(32));
        const envelope = await sealMeshFacts({ meshId: MESH_ID, computerId: fill(4), version: 7, now: 1_000, meshSecret, identityKey: identity.privateKey, facts });
        return { envelope, open: { meshId: MESH_ID, meshSecret, signerKey } };
    }

    test("a sealed envelope opens only for its mesh, signer and secret", async () => {
        const { envelope, open } = await sealed();
        expect(decode(meshFactEnvelope, untrusted(envelope))).toEqual(envelope);
        expect(Verified.expect(await openMeshFacts({ envelope, ...open }), "mesh_facts")).toEqual({ meshId: MESH_ID, computerId: fill(4), facts: facts as never });
        expect(await refusal(() => openMeshFacts({ envelope, ...open, meshId: fill(5) }))).toBe("wrong_target");
        expect(await refusal(() => openMeshFacts({ envelope, ...open, signerKey: fill(9) }))).toBe("bad_signature");
        expect(await refusal(() => openMeshFacts({ envelope, ...open, meshSecret: new Uint8Array(32) }))).toBe("bad_signature");
    });

    test("Cloud can't change a field, swap the sender or move it to another mesh", async () => {
        const { envelope, open } = await sealed();
        for (const lie of [{ version: 8 }, { updatedAt: 2_000 }, { computerId: fill(6) }, { iv: fill(1, 12) }, { meshId: fill(5) }]) {
            const told = { ...envelope, ...lie };
            expect(await refusal(() => openMeshFacts({ envelope: told, ...open, meshId: told.meshId }))).toBe("bad_signature");
        }
    });

    test("facts past the limit aren't sealed", async () => {
        const identity = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const facts = "x".repeat(MESH_FACTS_MAX_BYTES);
        expect(await refusal(() => sealMeshFacts({ meshId: MESH_ID, computerId: fill(4), version: 1, now: 0, meshSecret: new Uint8Array(32), identityKey: identity.privateKey, facts }))).toBe("too_large");
    });
});

describe("Verified", () => {
    test("nothing but the door makes one", async () => {
        // a lookalike object: the type system refuses it, and so does the runtime check behind it
        const forged = { kind: "link_record", value: {} };
        expect(await refusal(() => Verified.expect(forged as never, "link_record"))).toBe("bad_proof");
        // the constructor itself refuses anyone without the door's token
        const Ctor = Verified as unknown as new (...args: unknown[]) => unknown;
        expect(await refusal(() => new Ctor(Symbol("verified-mint"), "link_record", { record, signature: RECORD_SIGNATURE }))).toBe("bad_proof");
        expect(await refusal(() => new Ctor(undefined, "link_record", {}))).toBe("bad_proof");
        expect(Object.getOwnPropertySymbols(Verified)).toEqual([]);
        expect(Object.getOwnPropertyNames(Verified).filter((n) => !["length", "name", "prototype", "expect"].includes(n))).toEqual([]);

        const { record: real } = await meshAt(record, RECORD_SIGNATURE);
        expect(await refusal(() => Verified.expect(real as never, "mcp_grant"))).toBe("bad_proof");
        expect(Object.isFrozen(Verified.expect(real, "link_record").record.controllers[0])).toBe(true);
        expect(JSON.parse(JSON.stringify(real))).toEqual({});
    });
});

describe("computer names", () => {
    test("a name cut to Cloud's length never splits a character, and lists", () => {
        const name = `${"a".repeat(79)}🦊 den`;
        const cut = cutText(name, 80);
        expect(cut).toBe("a".repeat(79));
        expect(computerName(cut, "name")).toBe(cut);
        expect(cutText("Desk", 80)).toBe("Desk");
        expect(isText("Desk\u0007", 256)).toBe(false);
    });
});
