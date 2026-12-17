// The Cloud trust contract: fixed vectors (checked against an independent
// implementation when they were made), strict codecs, the link secret,
// what a browser keeps of the paired computers, certificates, sealed facts,
// and that nothing outside the door can pass for a verified value. Passkey
// round trips, sessions and the lying-Cloud invariant are in
// packages/testkit/test/cloudTrust.test.ts.
import { describe, expect, test } from "bun:test";
import {
    b64,
    certifyComputer,
    CloudContractError,
    computerIdOf,
    computerName,
    cutText,
    decode,
    deviceApprovalInfo,
    FACTS_MAX_BYTES,
    factsEnvelope,
    isPinnable,
    isText,
    LINK_SECRET_MS,
    type Member,
    mcpGrant,
    members,
    membersDigest,
    mergeMembers,
    object,
    openFacts,
    optional,
    PendingLink,
    passkeyAssert,
    purposeChallenge,
    readApprovalFragment,
    readJsonResponse,
    readListings,
    relyingPartyOf,
    SealKey,
    sealFacts,
    type SessionTranscript,
    sessionDigest,
    sessionPurpose,
    text,
    untrusted,
    Verified,
    verifyLinkAnswer,
} from "../src/cloud/trust";
import { signSessionHello } from "../src/cloud/trust/door";
import { base64UrlDecode, base64UrlEncode } from "../src/cloud/webauthn";

const fill = (byte: number, length = 32) => base64UrlEncode(new Uint8Array(length).fill(byte));
/** an Ed25519 key (seed 0x01…0x20) and its PKCS#8 */
const PKCS8 = "MC4CAQAwBQYDK2VwBCIEIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g";
const PUBLIC = "ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ";
/** a browser key is only bytes to a challenge: any 65 do */
const BROWSER_KEY = fill(4, 65);
/** an Ed25519 COSE key: PUBLIC, a valid point */
const COSE_ED25519 = "pAEBAycgBiFYIHm1Vi6P5lT5QHixEuipi6eQH4U65pW-1-DjkQutBJZk";

const MEMBERS: Member[] = [
    { key: fill(7), life: 2, gone: false },
    { key: fill(8), life: 1, gone: true },
];
const transcript: SessionTranscript = {
    computerId: fill(6),
    daemonKey: fill(7),
    daemonNonce: fill(8),
    clientX25519: fill(9),
    clientMlKem: fill(10, 1184),
    daemonX25519: fill(11),
    mlKemCiphertext: fill(12, 1088),
    membersDigest: fill(13),
};
const grant = { grantId: fill(5), computerId: fill(6), clientName: "Claude ✓ é", scopes: ["files:read", "panels:list"], expiresAt: 1800000000000 };

const identityKey = () => crypto.subtle.importKey("pkcs8", base64UrlDecode(PKCS8), { name: "Ed25519" }, false, ["sign"]);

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
    test("the approval secret gives the same hash, code and fragment everywhere", async () => {
        const approval = await readApprovalFragment(`#pb1.${fill(1)}.${fill(13)}`);
        expect(approval.secretHash).toBe("YMTTjE7q6DYx6pSHLYWpiMAlx6UHS5sXStODgEt8FgY");
        expect(approval.userCode).toBe("A5ZJ-AMSN");
        expect(approval.fragment).toBe(`pb1.${fill(1)}.${fill(13)}`);
        expect(approval.membersDigest).toBe(fill(13));
        expect((await readApprovalFragment(`pb1.${fill(1)}`)).membersDigest).toBeNull();
    });

    test("every purpose has its own challenge", async () => {
        const secretHash = "YMTTjE7q6DYx6pSHLYWpiMAlx6UHS5sXStODgEt8FgY";
        const challenges = {
            account: await purposeChallenge({ kind: "account", nonce: fill(3) }),
            register: await purposeChallenge({ kind: "register", nonce: fill(3) }),
            reauth: await purposeChallenge({ kind: "reauth", nonce: fill(3), action: "delete_account" }),
            device: await purposeChallenge({ kind: "device", approvalId: fill(4), nonce: fill(3), secretHash }),
            link: await purposeChallenge({ kind: "link", approvalId: fill(4), nonce: fill(3), secretHash, membersDigest: fill(13) }),
            session: await purposeChallenge(await sessionPurpose(transcript, BROWSER_KEY)),
            mcp_grant: await purposeChallenge({ kind: "mcp_grant", grant }),
        };
        expect(challenges).toEqual({
            account: "3wMpYXdmFRkXOEIsKAjIJyka-OtxTJSiMms8vfSbiYA",
            register: "K-fT43t9g0zpcNiDUwN9HdVB5CQX1Kq92n6xlz9Sp0Y",
            reauth: "RrR7MdOWR_FkMrlv7eAygr-B6z-PrGHG9KJG7KkH4IE",
            device: "2ntWEUAdOIixKDkMdf5WOWB_VTfWkSIJHdHTt0wobi4",
            link: "UySDWp9hbbPJGqUP_5itw0Mx6sQZgqaU1GV7Rixxszo",
            session: "6NBvf2oberDX75bfl9BoVj8-Zbj0GqgZfOGVUQK55eo",
            mcp_grant: "s7cj-Lo6Uuf6AhyxPV86UflW4ND9bR98_-Bcc3qkGMk",
        });
        expect(base64UrlEncode(await sessionDigest(transcript))).toBe("9CwyErGd07XaWTrb-RGG4LDD3jty9T78FNbPyX2VTq4");
        expect(await membersDigest(MEMBERS)).toBe("Kgbw_Nv7BPZFOwgELgsEKLxu8x4H04yIUO00qUQXNl0");
    });

    test("a computer's certificate is deterministic Ed25519 over the canonical bytes", async () => {
        const cert = await certifyComputer({ identityKey: await identityKey(), issuer: PUBLIC, subjectKey: fill(7), life: 2, expiresAt: 1800000000000 });
        expect(cert).toEqual({ issuer: PUBLIC, life: 2, expiresAt: 1800000000000, signature: "INul80iezdKPpdP9jVwQaQBBLIvgU1ak-nPStJgIHNdbFusnfnL-qeNs-BLmL2pF-WNEPLaCb1O-uy2A9-pwDg" });
        expect(await computerIdOf(PUBLIC)).toBe("pOuvemJT-6Xag8ZNhn16KZdEJtyMHNZ70FIPkLDteuU");
    });
});

describe("codecs", () => {
    const info = { approvalId: fill(1), deviceName: "Desk", kind: "desktop", nonce: fill(2), expiresAt: 5, membersDigest: fill(13), secretHash: fill(3) };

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
        expect(decode(members, untrusted(MEMBERS))).toEqual(MEMBERS);
        expect(() => decode(members, untrusted([...MEMBERS].reverse()))).toThrow(CloudContractError);
        expect(() => decode(members, untrusted([MEMBERS[0], MEMBERS[0]]))).toThrow(CloudContractError);
    });

    test("decode reads only Untrusted values", () => {
        // @ts-expect-error a plain value has to be marked Untrusted (or go through the codec directly)
        expect(() => decode(members, [...MEMBERS].reverse())).toThrow(CloudContractError);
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
        for (const bad of ["", "pb1.", `pb2.${fill(1)}`, `pb1.${fill(1)}.${fill(13)}.x`, `pb1.${fill(1, 31)}`, `pb1.${fill(1)}=`]) {
            expect(await refusal(() => readApprovalFragment(bad))).toBe("malformed");
        }
    });
});

describe("the link secret", () => {
    const pendingFor = (now = 1_000) => PendingLink.create({ members: MEMBERS, cloudOrigin: "https://api.paperboard.dev", appOrigin: "https://app.paperboard.dev", now });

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
        expect(page.membersDigest).toBe(await membersDigest(MEMBERS));
        expect(pending.members).toEqual(MEMBERS);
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
        expect(await refusal(() => PendingLink.create({ members: MEMBERS, cloudOrigin: "https://api.paperboard.dev/x", appOrigin: "https://app.paperboard.dev", now: 0 }))).toBe("malformed");
        expect(relyingPartyOf("https://app.paperboard.dev")).toEqual({ rpId: "app.paperboard.dev", origins: ["https://app.paperboard.dev"] });
    });
});

describe("passkey keys", () => {
    test("only ES256 and Ed25519 keys of full order can be pinned", () => {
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
        for (const weak of [ed(identity), ed(order8), ed(order8Signed), ed(pastField), rs256]) expect(isPinnable(weak)).toBe(false);
        expect(isPinnable(COSE_ED25519)).toBe(true);
    });
});

describe("what a browser knows of the paired computers", () => {
    const a = (life: number, gone = false) => ({ key: fill(7), life, gone });
    test("the higher life stands, and a removal over the same life, whatever the order", () => {
        for (const [x, y, kept] of [
            [a(1), a(2), a(2)],
            [a(2, true), a(3), a(3)],
            [a(2), a(2, true), a(2, true)],
            [a(3), a(2, true), a(3)],
        ] as const) {
            expect(mergeMembers([x], [y])).toEqual([kept]);
            expect(mergeMembers([y], [x])).toEqual([kept]);
        }
        expect(mergeMembers([MEMBERS[1]!], [MEMBERS[0]!])).toEqual(MEMBERS);
    });

    test("Cloud's listing is read under each computer's own key's id, once each", async () => {
        const computer = { computerId: await computerIdOf(PUBLIC), meshId: fill(1), identityPublicKey: PUBLIC, name: "Desk", os: "linux", arch: "x64", online: true, certs: [] };
        expect(await readListings(untrusted([computer]))).toEqual([computer]);
        expect(await refusal(() => readListings(untrusted([{ ...computer, identityPublicKey: fill(7) }])))).toBe("wrong_target");
        expect(await refusal(() => readListings(untrusted([computer, computer])))).toBe("malformed");
    });
});

describe("sessions", () => {
    test("a page can't ask for a session touch on its own", async () => {
        // the type refuses it; the runtime refuses a cast before any prompt
        const session = { kind: "session", transcript } as unknown as Parameters<typeof passkeyAssert>[0];
        expect(await refusal(() => passkeyAssert(session, { rpId: "app.paperboard.dev" }))).toBe("wrong_target");
    });

    test("the daemon's hello signature covers the whole transcript, its paired list too", async () => {
        const key = await identityKey();
        const a = await signSessionHello(key, transcript);
        expect(await signSessionHello(key, { ...transcript, daemonNonce: fill(99) })).not.toBe(a);
        expect(await signSessionHello(key, { ...transcript, membersDigest: fill(99) })).not.toBe(a);
        expect(base64UrlDecode(a)).toHaveLength(64);
    });
});

describe("facts", () => {
    const facts = { lines: ["drive", "gameserver"] };
    async function sealed() {
        const sender = { id: await computerIdOf(PUBLIC), key: await identityKey() };
        const [b, c] = [await SealKey.create(), await SealKey.create()];
        const to = [
            { computerId: fill(21), sealKey: b.publicKey },
            { computerId: fill(22), sealKey: c.publicKey },
        ];
        const envelope = await sealFacts({ computerId: sender.id, version: 7, now: 1_000, identityKey: sender.key, to, facts });
        const signerKey = async (id: string) => (id === sender.id ? PUBLIC : null);
        return { envelope, sender, b, c, signerKey };
    }

    test("an envelope opens for each computer it was sealed to, from the computer that signed it", async () => {
        const { envelope, sender, b, c, signerKey } = await sealed();
        expect(decode(factsEnvelope, untrusted(envelope))).toEqual(envelope);
        expect(Verified.expect(await openFacts({ envelope: untrusted(envelope), signerKey, computerId: fill(21), sealKey: b }), "facts")).toEqual({ computerId: sender.id, version: 7, facts: facts as never });
        expect(Verified.expect(await openFacts({ envelope: untrusted(envelope), signerKey, computerId: fill(22), sealKey: c }), "facts").version).toBe(7);
        // another computer's seal key, or a computer it wasn't sealed to
        expect(await refusal(async () => openFacts({ envelope: untrusted(envelope), signerKey, computerId: fill(21), sealKey: c }))).toBe("bad_signature");
        expect(await refusal(async () => openFacts({ envelope: untrusted(envelope), signerKey, computerId: fill(23), sealKey: b }))).toBe("wrong_target");
        // a sender this computer doesn't list
        expect(await refusal(async () => openFacts({ envelope: untrusted(envelope), signerKey: async () => null, computerId: fill(21), sealKey: b }))).toBe("wrong_target");
    });

    test("Cloud can't change a field, drop or swap a recipient, or pass one computer's facts off as another's", async () => {
        const { envelope, b, signerKey } = await sealed();
        const lies = [{ version: 8 }, { updatedAt: 2_000 }, { iv: fill(1, 12) }, { to: [envelope.to[0]!] }, { to: [{ ...envelope.to[0]!, computerId: fill(22) }, envelope.to[1]!] }];
        for (const lie of lies) {
            expect(await refusal(async () => openFacts({ envelope: untrusted({ ...envelope, ...lie }), signerKey, computerId: fill(21), sealKey: b }))).toBe("bad_signature");
        }
        const other = await computerIdOf(fill(7));
        expect(await refusal(async () => openFacts({ envelope: untrusted({ ...envelope, computerId: other }), signerKey: async () => fill(7), computerId: fill(21), sealKey: b }))).toBe("bad_signature");
    });

    test("facts past the limit aren't sealed", async () => {
        const facts = "x".repeat(FACTS_MAX_BYTES);
        expect(await refusal(async () => sealFacts({ computerId: fill(4), version: 1, now: 0, identityKey: await identityKey(), to: [], facts }))).toBe("too_large");
    });
});

describe("Verified", () => {
    test("nothing but the door makes one", async () => {
        // a lookalike object: the type system refuses it, and so does the runtime check behind it
        const forged = { kind: "facts", value: {} };
        expect(await refusal(() => Verified.expect(forged as never, "facts"))).toBe("bad_proof");
        // the constructor itself refuses anyone without the door's token
        const Ctor = Verified as unknown as new (...args: unknown[]) => unknown;
        expect(await refusal(() => new Ctor(Symbol("verified-mint"), "facts", {}))).toBe("bad_proof");
        expect(await refusal(() => new Ctor(undefined, "facts", {}))).toBe("bad_proof");
        expect(Object.getOwnPropertySymbols(Verified)).toEqual([]);
        expect(Object.getOwnPropertyNames(Verified).filter((n) => !["length", "name", "prototype", "expect"].includes(n))).toEqual([]);

        const seal = await SealKey.create();
        const envelope = await sealFacts({ computerId: await computerIdOf(PUBLIC), version: 1, now: 0, identityKey: await identityKey(), to: [{ computerId: fill(21), sealKey: seal.publicKey }], facts: { a: [1] } });
        const real = await openFacts({ envelope: untrusted(envelope), signerKey: async () => PUBLIC, computerId: fill(21), sealKey: seal });
        expect(await refusal(() => Verified.expect(real as never, "mcp_grant"))).toBe("bad_proof");
        expect(Object.isFrozen((Verified.expect(real, "facts").facts as unknown as { a: number[] }).a)).toBe(true);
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
