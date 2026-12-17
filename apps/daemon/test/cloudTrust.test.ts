// What paired computers trust for Paperboard Cloud, held against a lying
// Cloud: a link is checked against this computer's own one-use secret; the
// link, its passkeys and revoked grants are lines of the paired list, so they
// reach every paired computer the way the list does, directly or sealed
// through Cloud; and nothing Cloud answers (an error, a swapped key, a forged
// proof, a replay, a missing row) changes which passkeys count.
import "testkit/setup";
import { tempDir } from "testkit/fs";
import { everyLie, expectTrustUnchanged, installPasskeys, lies, lyingCloud, VirtualPasskey, type LyingCloud } from "testkit/lyingCloud";
import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import {
    approveDevice,
    CloudContractError,
    COMPUTER_CERT_MS,
    computerIdOf,
    membersDigest,
    mergeMembers,
    readApprovalFragment,
    relyingPartyOf,
    sealFacts,
    untrusted,
    type Untrusted,
} from "@mileniumhq/paperapi/cloud/trust";
import { base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import * as storage from "../src/core/storage";
import { CLOUD_TRUST_FILE, CloudTrustStore, TrustRefusal } from "../src/cloud/trustStore";
import { CloudMeshLink } from "../src/cloud/meshLink";
import { CloudMeshSync, MESH_FACTS_FILE, type MeshPullResult } from "../src/cloud/meshSync";
import { LINK_KEY } from "../src/peers/linkLines";
import { type Computer, computer, pair, settleAll, stopComputers, sync } from "./helpers/paired";

const APP = "https://app.paperboard.test";
const RP_ID = new URL(APP).hostname;
const DAY_MS = 24 * 60 * 60 * 1000;
const fill = (byte: number) => base64UrlEncode(new Uint8Array(32).fill(byte));

let clouds: LyingCloud[] = [];
afterEach(async () => {
    setSystemTime();
    stopComputers();
    for (const cloud of clouds.splice(0)) await cloud.close();
});

/** the passkeys a computer's link counts, by credential */
const counted = (c: Computer) => (c.store.trust()?.passkeys ?? []).map((p) => p.credentialId).sort();

/** what a computer trusts, as a test compares it before and after Cloud lies */
async function trustOf(c: Computer) {
    return { link: await c.store.link(), trust: c.store.trust(), grants: c.store.grants(), members: c.store.members() };
}

/**
 * A Cloud whose device poll hands back what the approval page signed, the way
 * the real one does: the test's passkey touches on the page, Cloud carries the
 * answer, and whatever lie it's told to tell happens on the way.
 */
function deviceCloud() {
    let next: unknown = null;
    const cloud = lyingCloud({
        "GET /v1/auth/device/poll": () => ({ status: "approved", sessionToken: fill(9), sessionId: "s1", expiresAt: Date.now() + 60_000, linkAnswer: next }),
    });
    clouds.push(cloud);
    return {
        cloud,
        /** the page's touch for this start, left with Cloud for the next poll; `info` is what Cloud says of the approval */
        async approve(start: { fragment: string; secretHash: string; membersDigest: string }, passkey: VirtualPasskey, info: { approvalId?: string; nonce?: string; membersDigest?: string } = {}) {
            const approval = await readApprovalFragment(start.fragment);
            const approvalId = info.approvalId ?? fill(4);
            const nonce = info.nonce ?? fill(5);
            const undo = installPasskeys([passkey], APP);
            try {
                const part = await approveDevice({
                    approval,
                    approvalId,
                    info: { approvalId, nonce, secretHash: start.secretHash, membersDigest: info.membersDigest ?? start.membersDigest },
                    passkeys: untrusted([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]),
                    rp: relyingPartyOf(APP),
                });
                next = { approvalId, nonce, credentialId: part.link!.credentialId, publicKeyCose: part.link!.publicKeyCose, assertion: part.assertion, proof: part.link!.proof };
            } finally {
                undo();
            }
        },
        /** the poll's link answer, as it reaches the desktop */
        async poll(): Promise<Untrusted> {
            const res = await fetch(`${cloud.url}/v1/auth/device/poll`, { redirect: "error" });
            if (!res.ok) throw new Error(`Cloud answered ${res.status}`);
            const body = (await res.json()) as { linkAnswer?: unknown };
            return untrusted(body.linkAnswer);
        },
    };
}

async function linkGenuinely(c: Computer, passkey: VirtualPasskey, device = deviceCloud(), accountId = "acct-1") {
    const start = await c.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
    await device.approve(start, passkey);
    await c.store.finishLink(await device.poll(), accountId);
    return device;
}

const listFile = (c: Computer) => path.join(c.dir, "shared.json");
const listOnDisk = (c: Computer): SharedLine[] => JSON.parse(fs.readFileSync(listFile(c), "utf8")).lines;

/**
 * Runs `run`, and expects each copy of a computer's paired list that reached
 * its disk meanwhile to be the list before or the one after: what a crash
 * right then would leave.
 */
async function savesWhole(computers: Computer[], run: () => Promise<unknown>): Promise<void> {
    const before = new Map(computers.map((c) => [listFile(c), listOnDisk(c)]));
    const write = storage.writeJsonAtomicSync;
    const saved: Array<{ file: string; lines: SharedLine[] }> = [];
    const spy = spyOn(storage, "writeJsonAtomicSync").mockImplementation((file, value, options) => {
        if (before.has(file)) saved.push({ file, lines: structuredClone((value as { lines: SharedLine[] }).lines) });
        write(file, value, options);
    });
    try {
        await run();
    } finally {
        spy.mockRestore();
    }
    expect(saved.length).toBeGreaterThan(0);
    for (const { file, lines } of saved) {
        const after = JSON.parse(fs.readFileSync(file, "utf8")).lines;
        expect([before.get(file), after]).toContainEqual(lines);
    }
}

async function refusalOf(run: () => Promise<unknown> | unknown): Promise<string> {
    try {
        await run();
    } catch (err) {
        if (err instanceof TrustRefusal || err instanceof CloudContractError) return err.code;
        throw err;
    }
    throw new Error("expected a refusal");
}

describe("linking", () => {
    test("a genuine link trusts the touched passkey on every paired computer, and another touch adds to it", async () => {
        const [a, b] = [await computer(1), await computer(2)];
        await pair(b, a);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const device = await linkGenuinely(a, owner);
        const link = (await a.store.link())!;
        expect(link.target).toEqual({ cloudOrigin: device.cloud.url, appOrigin: APP, accountId: "acct-1" });
        expect(counted(a)).toEqual([owner.credentialId]);

        await sync(a, b);
        expect(counted(b)).toEqual([owner.credentialId]);
        expect((await b.store.link())!.meshId).toBe(link.meshId);
        // each computer has its own binding with Cloud under the one link
        expect((await b.store.link())!.linkId).not.toBe(link.linkId);

        // a second passkey, touched on the other computer, counts on both
        const laptop = await VirtualPasskey.create("Ed25519", RP_ID);
        await linkGenuinely(b, laptop, device);
        await sync(b, a);
        expect(counted(a)).toEqual([owner.credentialId, laptop.credentialId].sort());
        expect(counted(b)).toEqual(counted(a));
    });

    test("the trust file is kept 0600 and holds the same computer across a restart; one that won't read keeps Cloud off and is never written over", async () => {
        const dir = tempDir();
        const a = await computer(1, dir);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        await linkGenuinely(a, owner);
        const file = path.join(dir, "cloud", CLOUD_TRUST_FILE);
        if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        const before = await trustOf(a);
        a.peers.stop();
        const again = await computer(1, dir);
        expect(again.store.computerId()).toBe(a.store.computerId());
        expect(await trustOf(again)).toEqual(before);

        for (const kept of ["{\"version\": 4, \"identi", JSON.stringify({ version: 3, identityKey: null })]) {
            fs.writeFileSync(file, kept);
            const store = new CloudTrustStore(path.join(dir, "cloud"), again.peers.linkPort());
            expect(await refusalOf(() => store.ready())).toBe("trust_unreadable");
            expect(await refusalOf(() => store.startLink({ cloudOrigin: APP, appOrigin: APP }))).toBe("trust_unreadable");
            expect(fs.readFileSync(file, "utf8")).toBe(kept);
            expect(fs.readdirSync(path.join(dir, "cloud"))).toEqual([CLOUD_TRUST_FILE]);
        }
    });

    test("the account Cloud names is only a label: another account never drops a passkey", async () => {
        const a = await computer(1);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const device = await linkGenuinely(a, owner);
        // a real touch of the same passkey, but Cloud says it's someone else's account
        expect(await expectTrustUnchanged(() => counted(a), () => linkGenuinely(a, owner, device, "acct-cloud-made-up"))).toBeNull();
        // a new passkey under a made-up account is added beside the old one, never in its place
        const laptop = await VirtualPasskey.create("Ed25519", RP_ID);
        await linkGenuinely(a, laptop, device, "acct-other");
        expect(counted(a)).toEqual([owner.credentialId, laptop.credentialId].sort());
        expect((await a.store.link())!.target.accountId).toBe("acct-1");
    });

    test("whatever a lying Cloud does to the answer, nothing is linked and trust stays as it was", async () => {
        const a = await computer(1);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const intruder = await VirtualPasskey.create("ES256", RP_ID);
        const device = deviceCloud();
        // one honest round first, so Cloud has an old answer to replay
        await linkGenuinely(a, owner, device);
        const lieList = everyLie({
            "linkAnswer.publicKeyCose": intruder.publicKeyCose,
            "linkAnswer.credentialId": intruder.credentialId,
            "linkAnswer.proof": fill(7),
            "linkAnswer.nonce": fill(8),
            "linkAnswer.approvalId": fill(6),
        });
        for (const [name, lie] of lieList) {
            const error = await expectTrustUnchanged(() => trustOf(a), async () => {
                const start = await a.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
                await device.approve(start, owner, { nonce: fill(11) });
                device.cloud.lie("GET /v1/auth/device/poll", lie);
                await a.store.finishLink(await device.poll(), "acct-evil");
            });
            expect(error, name).toBeInstanceOf(Error);
        }
    });

    test("Cloud can't put its own passkey in, even with an assertion that passkey really made", async () => {
        const a = await computer(1);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const intruder = await VirtualPasskey.create("ES256", RP_ID);
        const device = deviceCloud();
        const error = await expectTrustUnchanged(() => trustOf(a), async () => {
            const start = await a.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
            // the owner touches; Cloud swaps in a touch its own passkey made over the same challenge
            await device.approve(start, owner);
            const honest = (await (await fetch(`${device.cloud.url}/v1/auth/device/poll`)).json()) as { linkAnswer: Record<string, unknown> };
            await device.approve(start, intruder);
            const swapped = (await (await fetch(`${device.cloud.url}/v1/auth/device/poll`)).json()) as { linkAnswer: Record<string, unknown> };
            await a.store.finishLink(untrusted({ ...swapped.linkAnswer, proof: honest.linkAnswer.proof }), "acct-1");
        });
        expect(error).toBeInstanceOf(CloudContractError);
        expect(a.store.isLinked()).toBe(false);
    });

    test("a link touch covers the paired computers as they are, and Cloud can't swap them on the page", async () => {
        const [a, b] = [await computer(1), await computer(2)];
        await pair(b, a);
        const start = await a.store.startLink({ cloudOrigin: APP, appOrigin: APP });
        expect(a.store.members().map((m) => m.key).sort()).toEqual([a.identityKey, b.identityKey].sort());
        expect(start.membersDigest).toBe(await membersDigest(a.store.members()));
        // Cloud names other computers for the approval: the page refuses before any touch
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const device = deviceCloud();
        expect(await refusalOf(() => device.approve(start, owner, { membersDigest: fill(3) }))).toBe("wrong_target");
        expect(owner.signCount).toBe(0);
    });

    test("the link secret answers once, expires after ten minutes, and a new start replaces the old", async () => {
        const a = await computer(1);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const device = deviceCloud();

        // spent by a wrong answer: the right one can't follow
        const start = await a.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        await device.approve(start, owner);
        const answer = await device.poll();
        expect(await refusalOf(() => a.store.finishLink(untrusted({ ...(answer as unknown as object), proof: fill(1) }), "acct-1"))).toBe("bad_proof");
        expect(await refusalOf(() => a.store.finishLink(answer, "acct-1"))).toBe("link_not_started");

        // replaced by a newer start
        const first = await a.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        await device.approve(first, owner);
        const old = await device.poll();
        await a.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        expect(await refusalOf(() => a.store.finishLink(old, "acct-1"))).toBe("bad_proof");

        // expired
        const late = await a.store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        await device.approve(late, owner);
        const lateAnswer = await device.poll();
        setSystemTime(new Date(Date.now() + 10 * 60_000 + 1_000));
        expect(await refusalOf(() => a.store.finishLink(lateAnswer, "acct-1"))).toBe("link_not_started");
        expect(a.store.isLinked()).toBe(false);
    });

    test("a start names real origins only", async () => {
        const a = await computer(1);
        expect(await refusalOf(() => a.store.startLink({ cloudOrigin: "https://cloud.test/path", appOrigin: APP }))).toBe("malformed");
        expect(await refusalOf(() => a.store.startLink({ cloudOrigin: "https://cloud.test", appOrigin: "javascript:alert(1)" }))).toBe("malformed");
    });
});

describe("the link across paired computers", () => {
    async function linkedThree() {
        const [a, b, c] = [await computer(1), await computer(2), await computer(3)];
        await pair(b, a);
        await pair(c, a);
        await settleAll(a, b, c);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const laptop = await VirtualPasskey.create("Ed25519", RP_ID);
        const device = await linkGenuinely(a, owner);
        await linkGenuinely(a, laptop, device);
        await settleAll(a, b, c);
        expect(counted(c)).toEqual([owner.credentialId, laptop.credentialId].sort());
        return { a, b, c, owner, laptop, device };
    }

    test("unlinking and removing a passkey reach every paired computer; the last passkey can't be removed", async () => {
        const { a, b, c, owner, laptop } = await linkedThree();
        b.store.removePasskey(laptop.credentialId);
        await settleAll(a, b, c);
        expect(counted(a)).toEqual([owner.credentialId]);
        expect(counted(c)).toEqual([owner.credentialId]);
        expect(await refusalOf(() => c.store.removePasskey(owner.credentialId))).toBe("last_passkey");
        expect(await refusalOf(() => c.store.removePasskey(laptop.credentialId))).toBe("unknown_passkey");

        c.store.unlink();
        await settleAll(a, b, c);
        for (const each of [a, b, c]) expect(each.store.isLinked()).toBe(false);
        expect(await refusalOf(() => a.store.removePasskey(owner.credentialId))).toBe("not_linked");
    });

    // Attack: a removed passkey comes back from a computer that was away, also after an unlink
    test("a removed passkey doesn't come back from a computer that was away, and one added there during an unlink never counts", async () => {
        const { a, b, c, owner, laptop, device } = await linkedThree();
        // c is away while a takes the laptop's passkey out
        a.store.removePasskey(laptop.credentialId);
        await sync(a, b);
        expect(counted(c)).toEqual([owner.credentialId, laptop.credentialId].sort());
        // c comes back, still trusting it, and hands its lines first
        await sync(c, a);
        await settleAll(a, b, c);
        for (const each of [a, b, c]) expect(counted(each)).toEqual([owner.credentialId]);

        // c is away again, and a touch there adds a phone while a unlinks
        const phone = await VirtualPasskey.create("ES256", RP_ID);
        await linkGenuinely(c, phone, device);
        a.store.unlink();
        await sync(c, a);
        await settleAll(a, b, c);
        for (const each of [a, b, c]) expect(each.store.isLinked()).toBe(false);

        // a new link counts only the passkey it touched
        await linkGenuinely(b, owner, device);
        await settleAll(a, b, c);
        for (const each of [a, b, c]) expect(counted(each)).toEqual([owner.credentialId]);
        // and a removed passkey is back only through a new touch of its own
        await linkGenuinely(c, laptop, device);
        await settleAll(a, b, c);
        expect(counted(a)).toEqual([owner.credentialId, laptop.credentialId].sort());
    });

    // Attack: two linked groups pair
    test("two linked groups that pair keep the group's link; an unlinked group takes the joiner's", async () => {
        const [a, b, c] = [await computer(1), await computer(2), await computer(3)];
        await pair(b, a);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const stranger = await VirtualPasskey.create("ES256", RP_ID);
        await linkGenuinely(a, owner);
        await sync(a, b);
        // c is linked on its own, to another passkey and another Cloud, and linked again since, so its link's line outlives the group's
        const elsewhere = await linkGenuinely(c, stranger);
        c.store.unlink();
        await linkGenuinely(c, stranger, elsewhere);
        const group = (await a.store.link())!;
        await pair(c, a);
        await settleAll(a, b, c);
        for (const each of [a, b, c]) {
            expect(counted(each)).toEqual([owner.credentialId]);
            expect((await each.store.link())!.meshId).toBe(group.meshId);
        }

        // an unlinked group takes the link a joiner brings
        const [d, e] = [await computer(4), await computer(5)];
        await pair(e, d);
        await pair(a, d);
        await settleAll(a, b, c, d, e);
        for (const each of [d, e]) expect(counted(each)).toEqual([owner.credentialId]);
    });

    // Attack: a crash while pairing
    test("pairing saves each list once, so a crash can't bring back the group's ended link or take the joiner's", async () => {
        const [a, b, c] = [await computer(1), await computer(2), await computer(3)];
        await pair(b, a);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const stranger = await VirtualPasskey.create("ES256", RP_ID);
        await linkGenuinely(a, owner);
        a.store.unlink();
        await settleAll(a, b);
        // c is linked on its own, and linked again since, so its link's line outlives the group's
        const elsewhere = await linkGenuinely(c, stranger);
        c.store.unlink();
        await linkGenuinely(c, stranger, elsewhere);
        // c enters a's code: a takes it in, and c keeps a's answer
        const { lines, cert } = await c.peers.invite();
        await savesWhole([a, c], () => c.peers.keep(a.peers.join(cert, lines, "127.0.0.1"), a.cert, { host: "127.0.0.1", port: 1 }));
        for (const each of [a, c]) expect(await each.store.link()).toBeNull();
        // and after a restart
        a.peers.stop();
        expect((await computer(1, a.dir)).store.isLinked()).toBe(false);
    });

    test("a computer that missed its removal and pairs again saves its list once, as does the one it pairs with", async () => {
        const [a, b, c] = [await computer(1), await computer(2), await computer(3)];
        await pair(b, a);
        await pair(c, a);
        await settleAll(a, b, c);
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        // b hasn't heard, and enters a's code again: it leaves the others and comes back with only itself
        const { lines, cert } = await b.peers.invite();
        await savesWhole([a, b], () => b.peers.keep(a.peers.join(cert, lines, "127.0.0.1"), a.cert, { host: "127.0.0.1", port: 1 }));
        expect(b.others()).toEqual([a.cert, c.cert].sort());
    });

    // Attack: a crash mid-removal
    test("a passkey removal and a computer removal stand across a restart right after them", async () => {
        const { a, b, owner, laptop } = await linkedThree();
        a.store.removePasskey(laptop.credentialId);
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        a.peers.stop();
        const again = await computer(1, a.dir);
        expect(counted(again)).toEqual([owner.credentialId]);
        expect(again.store.members().find((m) => m.key === b.identityKey)).toMatchObject({ gone: true });
        expect(await again.store.identityKeyOf(await computerIdOf(b.identityKey))).toBeNull();
    });

    test("the computers a touch covers carry their lives, so a removal and a pairing again tell apart", async () => {
        const [a, b] = [await computer(1), await computer(2)];
        await pair(b, a);
        await settleAll(a, b);
        const present = a.store.members().find((m) => m.key === b.identityKey)!;
        expect(present.gone).toBe(false);
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        const removed = a.store.members().find((m) => m.key === b.identityKey)!;
        expect(removed).toEqual({ key: b.identityKey, life: present.life, gone: true });
        // b hears it, and pairs again: a newer life, present
        await sync(b, a);
        await pair(b, a);
        const back = a.store.members().find((m) => m.key === b.identityKey)!;
        expect(back.gone).toBe(false);
        expect(back.life).toBeGreaterThan(removed.life);
        // removed again: the same life, gone
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        expect(a.store.members().find((m) => m.key === b.identityKey)).toEqual({ key: b.identityKey, life: back.life, gone: true });
    });

    // Attack: a key's life going down, so a browser that saw the newer life keeps trusting it
    test("a computer that pairs again under a new certificate and is removed again stays gone past every life it had", async () => {
        const [a, b] = [await computer(1), await computer(2)];
        await pair(b, a);
        await settleAll(a, b);
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        await sync(b, a);
        // b gets a new certificate and keeps its Cloud identity
        b.peers.stop();
        fs.rmSync(path.join(b.dir, "tls_identity.json"));
        const renewed = await computer(2, b.dir);
        expect(renewed.cert).not.toBe(b.cert);
        expect(renewed.identityKey).toBe(b.identityKey);
        await pair(renewed, a);
        const back = a.store.members().find((m) => m.key === b.identityKey)!;
        expect(back).toMatchObject({ gone: false });
        expect(back.life).toBeGreaterThan(1);
        void a.peers.remove(renewed.cert); // quiet: a isn't running, so the removal is written at once
        expect(a.store.members().find((m) => m.key === b.identityKey)).toEqual({ key: b.identityKey, life: back.life, gone: true });
    });

    test("a removed computer linked on its own counts itself present, past its removal", async () => {
        const [a, b] = [await computer(1), await computer(2)];
        await pair(b, a);
        await settleAll(a, b);
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        const removed = a.store.members().find((m) => m.key === b.identityKey)!;
        await sync(b, a);
        expect(b.others()).toEqual([]);
        await linkGenuinely(b, await VirtualPasskey.create("ES256", RP_ID));
        const alone = b.store.members();
        expect(alone).toEqual([{ key: b.identityKey, life: removed.life + 1, gone: false }]);
        // a browser that heard of the removal trusts it again
        expect(mergeMembers([removed], alone)).toEqual(alone);
        // pairing again is no older than that, and the next removal ends it
        await pair(b, a);
        expect(a.store.members().find((m) => m.key === b.identityKey)).toEqual(alone[0]);
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        expect(mergeMembers(alone, a.store.members()).find((m) => m.key === b.identityKey)).toEqual({ ...alone[0], gone: true });
    });

    test("a revoked grant reaches every paired computer and stays revoked", async () => {
        const { a, b, c } = await linkedThree();
        const grantId = fill(12);
        b.store.revokeGrant(grantId);
        await settleAll(a, b, c);
        for (const each of [a, b, c]) expect(each.store.isRevoked(grantId)).toBe(true);
        // revoking again changes nothing, and an unlink doesn't bring it back
        b.store.revokeGrant(grantId);
        a.store.unlink();
        await settleAll(a, b, c);
        expect(c.store.isRevoked(grantId)).toBe(true);
    });
});

describe("Cloud lists the paired computers", () => {
    test("each with this computer's certificate at its life, the removed ones taken off; Cloud's refusals change nothing, and a 401 isn't an unlink", async () => {
        const [a, b, c] = [await computer(1), await computer(2), await computer(3)];
        await pair(b, a);
        await pair(c, a);
        await settleAll(a, b, c);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const device = await linkGenuinely(a, owner);
        const link = (await a.store.link())!;
        const route = `POST /v1/meshes/${link.meshId}/computers`;
        const listed: Array<{ computers: Array<{ computerId: string; linkId: string; meshId: string; cert?: { issuer: string; life: number; expiresAt: number } }>; removed: string[] }> = [];
        const meshCloud = lyingCloud({ [route]: () => ({ computers: {}, refused: [] }) });
        clouds.push(meshCloud);
        const meshLink = new CloudMeshLink({
            trustStore: a.store,
            own: async () => ({ name: "Desk", cloud: { identityPublicKey: a.identityKey, daemonTokenHash: a.store.daemonTokenHash(), sealPublicKey: a.store.sealKey().publicKey, os: "linux", arch: "x64", daemonVersion: "1.0.0" } }),
            computers: () => a.peers.cloudComputers(),
            fetchImpl: (url, init) => {
                listed.push(JSON.parse(String(init?.body)));
                return fetch(String(url).replace(device.cloud.url, meshCloud.url), init);
            },
        });
        meshLink.start();
        await meshLink.check();
        expect(meshLink.lastFailure()).toBeNull();
        const sent = listed.at(-1)!;
        const ids = { a: a.store.computerId(), b: await computerIdOf(b.identityKey), c: await computerIdOf(c.identityKey) };
        expect(sent.computers.map((x) => x.computerId).sort()).toEqual([ids.a, ids.b, ids.c].sort());
        expect(sent.removed).toEqual([]);
        for (const x of sent.computers) expect(x.meshId).toBe(link.meshId);
        expect(sent.computers.find((x) => x.computerId === ids.a)!.cert).toBeUndefined();
        const certB = sent.computers.find((x) => x.computerId === ids.b)!.cert!;
        expect(certB.issuer).toBe(a.identityKey);
        expect(certB.life).toBe(a.store.members().find((m) => m.key === b.identityKey)!.life);
        expect(certB.expiresAt % DAY_MS).toBe(0);
        expect(certB.expiresAt).toBeGreaterThan(Date.now() + COMPUTER_CERT_MS - DAY_MS);

        for (const [name, lie] of everyLie({ computers: { [ids.a]: fill(1) }, refused: [] })) {
            // a fresh start sends the listing again: once as it starts, once more as asked
            meshLink.stop();
            meshCloud.lie(route, lie, 2);
            meshLink.start();
            const error = await expectTrustUnchanged(() => trustOf(a), () => meshLink.check());
            expect(error, name).toBeNull();
            // the listing takes nothing from a 200, whatever it says; an error or a redirect is tried again later
            if (/^\d|redirect/.test(name)) expect(meshLink.lastFailure(), name).not.toBeNull();
        }

        // a removed computer comes off, with no certificate left for it
        void a.peers.remove(c.cert); // quiet: a isn't running, so the removal is written at once
        meshLink.stop();
        meshLink.start();
        await meshLink.check();
        const after = listed.at(-1)!;
        expect(after.removed).toEqual([ids.c]);
        expect(after.computers.map((x) => x.computerId).sort()).toEqual([ids.a, ids.b].sort());
        meshLink.stop();
    });
});

describe("facts through Cloud", () => {
    /** what a pull took, with what `c` trusts held still across it */
    async function pullHeld(c: Computer, sync: CloudMeshSync): Promise<MeshPullResult> {
        let result: MeshPullResult | undefined;
        expect(await expectTrustUnchanged(() => trustOf(c), async () => (result = await sync.pullNow()))).toBeNull();
        return result!;
    }

    /** a, b and c are paired and linked; each leaves and takes facts through one Cloud */
    async function overCloud() {
        const [a, b, c] = [await computer(1), await computer(2), await computer(3)];
        await pair(b, a);
        await pair(c, a);
        await settleAll(a, b, c);
        const owner = await VirtualPasskey.create("ES256", RP_ID);
        const laptop = await VirtualPasskey.create("Ed25519", RP_ID);
        const device = await linkGenuinely(a, owner);
        await linkGenuinely(a, laptop, device);
        await settleAll(a, b, c);
        const meshId = (await a.store.link())!.meshId;
        const kept: unknown[] = [];
        const facts = lyingCloud({
            [`PUT /v1/mesh/${meshId}/facts`]: (body) => {
                const from = (body as { computerId: string }).computerId;
                kept.splice(0, kept.length, ...kept.filter((e) => (e as { computerId: string }).computerId !== from), body);
                return { ok: true };
            },
            [`GET /v1/mesh/${meshId}/facts`]: () => ({ envelopes: kept }),
        });
        clouds.push(facts);
        const syncOf = (x: Computer) =>
            new CloudMeshSync({
                dir: path.join(x.dir, "cloud"),
                trustStore: x.store,
                getLocalFacts: () => x.peers.sharedLines(),
                mergePeerFacts: (lines) => x.peers.mergeSharedLines(lines),
                computers: () => x.peers.cloudComputers(),
                fetchImpl: ((url: string, init?: RequestInit) => fetch(String(url).replace(device.cloud.url, facts.url), init)) as typeof fetch,
            });
        return { a, b, c, owner, laptop, facts, kept, meshId, syncOf };
    }

    test("a removed passkey, a revoked grant and an unlink reach a computer that meets the others only through Cloud", async () => {
        const { a, b, c, owner, laptop, syncOf } = await overCloud();
        a.store.removePasskey(laptop.credentialId);
        a.store.revokeGrant(fill(12));
        await sync(a, b);
        await syncOf(a).pushNow();
        await syncOf(c).pullNow();
        expect(counted(c)).toEqual([owner.credentialId]);
        expect(c.store.isRevoked(fill(12))).toBe(true);

        b.store.unlink();
        // b is still listed with Cloud under the link it had
        await syncOf(b).pushNow({ cloudOrigin: (await c.store.link())!.target.cloudOrigin, meshId: (await c.store.link())!.meshId });
        expect((await syncOf(c).pullNow()).changed).toBe(true);
        expect(c.store.isLinked()).toBe(false);
    });

    test("facts are taken once: Cloud replaying them, even after a restart, changes nothing", async () => {
        const { a, c, owner, laptop, kept, facts, meshId, syncOf } = await overCloud();
        await syncOf(a).pushNow();
        const old = structuredClone(kept);
        expect((await syncOf(c).pullNow()).applied).toBe(1);

        a.store.removePasskey(laptop.credentialId);
        await syncOf(a).pushNow();
        const restarted = syncOf(c);
        expect((await restarted.pullNow()).applied).toBe(1);
        expect(counted(c)).toEqual([owner.credentialId]);
        expect(JSON.parse(fs.readFileSync(path.join(c.dir, "cloud", MESH_FACTS_FILE), "utf8")).peers[a.store.computerId()]).toBeGreaterThan(0);

        // Cloud hands the older envelope, which still lists the laptop's passkey, to a restarted sync
        kept.splice(0, kept.length, ...old);
        expect(await pullHeld(c, syncOf(c))).toEqual({ applied: 0, rejected: 0, changed: false });
        // a higher version Cloud wrote on it doesn't open
        kept.splice(0, kept.length, { ...(old[0] as object), version: Date.now() + 1_000_000 });
        expect((await pullHeld(c, syncOf(c))).rejected).toBe(1);
        facts.lie(`GET /v1/mesh/${meshId}/facts`, lies.status(401));
        expect(await expectTrustUnchanged(() => trustOf(c), () => syncOf(c).pullNow())).toBeInstanceOf(Error);
    });

    // Attacks: a signature from an unrelated computer or a removed one; Cloud swapping keys
    test("facts count only from a computer this one lists, sealed to it, as signed", async () => {
        const { a, b, c, laptop, kept, syncOf } = await overCloud();
        // a stranger that was never paired seals the passkey's removal to c with its own keys
        const stranger = await computer(9);
        const removal = (await a.peers.sharedLines()).map((line) => (line.key.startsWith("cloud/passkey/") ? { ...line, gone: true, life: line.life + 1 } : line));
        const signed = (await stranger.store.getIdentityKeyPair()).privateKey;
        const sealTo = [{ computerId: c.store.computerId(), sealKey: c.store.sealKey().publicKey }];
        kept.splice(0, kept.length, await sealFacts({ computerId: stranger.store.computerId(), version: Date.now(), now: Date.now(), identityKey: signed, to: sealTo, facts: { lines: removal } }));
        // one naming a listed computer's id but signed by the stranger
        kept.push(await sealFacts({ computerId: a.store.computerId(), version: Date.now(), now: Date.now(), identityKey: signed, to: sealTo, facts: { lines: removal } }));
        expect((await pullHeld(c, syncOf(c))).rejected).toBe(2);

        // a computer removed from the list: its facts stop counting at once
        void a.peers.remove(b.cert); // quiet: a isn't running, so the removal is written at once
        await syncOf(a).pushNow();
        await syncOf(c).pullNow();
        expect(await c.store.identityKeyOf(await computerIdOf(b.identityKey))).toBeNull();
        // only b's own envelope is left with Cloud
        kept.splice(0, kept.length);
        b.store.removePasskey(laptop.credentialId);
        await syncOf(b).pushNow();
        expect((await pullHeld(c, syncOf(c))).rejected).toBe(1);

        // a's own envelope as Cloud hands it on: sealed only to another computer, or with its entries swapped
        const ownKey = (await a.store.getIdentityKeyPair()).privateKey;
        const both = [sealTo[0]!, { computerId: stranger.store.computerId(), sealKey: stranger.store.sealKey().publicKey }];
        const elsewhere = await sealFacts({ computerId: a.store.computerId(), version: Date.now() + 10_000, now: Date.now(), identityKey: ownKey, to: [both[1]!], facts: { lines: removal } });
        kept.splice(0, kept.length, elsewhere);
        expect((await pullHeld(c, syncOf(c))).rejected).toBe(1);
        const sealed = await sealFacts({ computerId: a.store.computerId(), version: Date.now() + 20_000, now: Date.now(), identityKey: ownKey, to: both, facts: { lines: removal } });
        const swapped = { ...sealed, to: sealed.to.map((t) => ({ ...t, computerId: t.computerId === both[0]!.computerId ? both[1]!.computerId : both[0]!.computerId })) };
        kept.splice(0, kept.length, swapped);
        expect((await pullHeld(c, syncOf(c))).rejected).toBe(1);
        // the same envelope as a sealed it opens
        kept.splice(0, kept.length, sealed);
        expect((await syncOf(c).pullNow()).applied).toBe(1);
    });

    test("a facts file that won't read keeps Cloud off and is never written over", async () => {
        const a = await computer(1);
        const file = path.join(a.dir, "cloud", MESH_FACTS_FILE);
        fs.writeFileSync(file, "{\"own\": 3, \"pee");
        const bytes = fs.readFileSync(file);
        let fetched = 0;
        const meshSync = new CloudMeshSync({
            dir: path.join(a.dir, "cloud"),
            trustStore: a.store,
            getLocalFacts: async () => [],
            mergePeerFacts: async () => false,
            computers: () => [],
            fetchImpl: (async () => {
                fetched++;
                return Response.json({});
            }) as unknown as typeof fetch,
        });
        expect(meshSync.unreadable?.code).toBe("trust_unreadable");
        meshSync.start();
        meshSync.stop();
        expect(await refusalOf(() => meshSync.pushNow({ cloudOrigin: APP, meshId: fill(1) }))).toBe("trust_unreadable");
        expect(() => meshSync.listedWith({ cloudOrigin: APP, meshId: fill(1) })).toThrow(TrustRefusal);
        expect(fetched).toBe(0);
        expect(fs.readFileSync(file)).toEqual(bytes);
    });
});

test("link lines are written only as the trust store writes them", async () => {
    const a = await computer(1);
    // what a peer may hand is checked line by line: a link line that makes no sense is left out
    const nonsense: SharedLine = { key: LINK_KEY, value: { meshId: "x" }, by: "x", count: 1, life: 1 };
    await a.peers.mergeSharedLines([nonsense]);
    expect(a.store.isLinked()).toBe(false);
    expect(() => a.peers.linkPort().write([{ key: "computer/x", value: {} }])).toThrow();
});
