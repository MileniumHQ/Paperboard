// What a computer trusts for Paperboard Cloud, held against a lying Cloud: the
// link is checked against this computer's own one-use secret, the mesh moves
// between paired computers only by their own rules, and nothing Cloud answers
// (an error, a swapped key, a forged proof, a replay, a missing row) changes
// the signed link record, the pinned passkeys or the revoked grants.
import "testkit/setup";
import { dataDir } from "testkit/fs";
import { waitFor } from "testkit/wait";
import { everyLie, expectTrustUnchanged, forgedRotation, lies, lyingCloud, saidThroughCloud, VirtualPasskey, installPasskeys, type LyingCloud } from "testkit/lyingCloud";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { approveDevice, CloudContractError, MCP_GRANT_MAX_MS, readApprovalFragment, readPublishedRecord, relyingPartyOf, sealMeshFacts, untrusted, type Untrusted } from "@mileniumhq/paperapi/cloud/trust";
import { base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { CLOUD_TRUST_FILE, CloudTrustStore, TrustRefusal } from "../src/cloud/trustStore";
import { CloudMeshLink } from "../src/cloud/meshLink";
import { CloudMeshSync, MESH_FACTS_FILE } from "../src/cloud/meshSync";

const APP = "https://app.paperboard.test";
const fill = (byte: number) => base64UrlEncode(new Uint8Array(32).fill(byte));

let clouds: LyingCloud[] = [];
afterEach(async () => {
    setSystemTime();
    for (const cloud of clouds.splice(0)) await cloud.close();
});

/** what a computer trusts, as a test compares it before and after Cloud lies */
async function trustOf(store: CloudTrustStore) {
    await store.ready();
    const { record: _record, ...view } = store.meshView();
    return { view, link: await store.link().then((l) => l && { ...l, record: undefined }), handover: store.handover(), grants: store.grants() };
}

async function freshStore(dir = dataDir()): Promise<CloudTrustStore> {
    const store = new CloudTrustStore(path.join(dir, "local"));
    await store.ready();
    return store;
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
        /** the page's touch for this start, left with Cloud for the next poll */
        async approve(start: { fragment: string; secretHash: string; meshId: string }, passkey: VirtualPasskey, approvalId = fill(4), nonce = fill(5)) {
            const approval = await readApprovalFragment(start.fragment);
            const undo = installPasskeys([passkey], APP);
            try {
                const part = await approveDevice({
                    approval,
                    approvalId,
                    info: { approvalId, nonce, secretHash: start.secretHash, meshId: start.meshId },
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

async function linkGenuinely(store: CloudTrustStore, passkey: VirtualPasskey, device = deviceCloud(), accountId = "acct-1") {
    const start = await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
    await device.approve(start, passkey);
    await store.finishLink(await device.poll(), accountId);
    return device;
}

async function refusalOf(run: () => Promise<unknown>): Promise<string> {
    try {
        await run();
    } catch (err) {
        if (err instanceof TrustRefusal || err instanceof CloudContractError) return err.code;
        throw err;
    }
    throw new Error("expected a refusal");
}

/** hands `from`'s mesh to `to` the way pairing does: as JSON over the wire */
const hand = (from: CloudTrustStore, to: CloudTrustStore, how: "join" | "sync") =>
    to.takeMesh(untrusted(JSON.parse(JSON.stringify(from.handover()))), how);

describe("linking", () => {
    test("a genuine link pins the touched passkey, is kept 0600 across a restart, and adds a second passkey", async () => {
        const dir = dataDir();
        const store = await freshStore(dir);
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const device = await linkGenuinely(store, owner);

        const link = (await store.link())!;
        expect(link.target).toEqual({ cloudOrigin: device.cloud.url, appOrigin: APP, accountId: "acct-1" });
        expect(link.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
        expect(link.endorsed).toBe(true);
        const file = path.join(dir, "local", CLOUD_TRUST_FILE);
        if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);

        const reloaded = await freshStore(dir);
        expect(await trustOf(reloaded)).toEqual(await trustOf(store));

        const laptop = await VirtualPasskey.create("Ed25519", new URL(APP).hostname);
        await linkGenuinely(reloaded, laptop, device);
        expect((await reloaded.link())!.controllers.map((c) => c.credentialId).sort()).toEqual([owner.credentialId, laptop.credentialId].sort());
    });

    test("a trust file that won't read keeps Cloud off and is never written over", async () => {
        const unreadable = async (dir: string) => {
            const file = path.join(dir, "local", CLOUD_TRUST_FILE);
            const bytes = fs.readFileSync(file);
            const store = new CloudTrustStore(path.join(dir, "local"));
            expect(await refusalOf(() => store.ready())).toBe("trust_unreadable");
            expect(await refusalOf(() => store.startLink({ cloudOrigin: APP, appOrigin: APP }))).toBe("trust_unreadable");
            expect(() => store.revokeGrant(fill(12))).toThrow(TrustRefusal);
            expect(fs.readFileSync(file)).toEqual(bytes);
            expect(fs.readdirSync(path.join(dir, "local"))).toEqual([CLOUD_TRUST_FILE]);
        };

        // not JSON
        const torn = dataDir();
        await freshStore(torn);
        fs.writeFileSync(path.join(torn, "local", CLOUD_TRUST_FILE), "{\"version\": 3, \"identi");
        await unreadable(torn);

        // JSON, but its mesh record isn't signed by its mesh key
        const forged = dataDir();
        const store = await freshStore(forged);
        const file = path.join(forged, "local", CLOUD_TRUST_FILE);
        const kept = JSON.parse(fs.readFileSync(file, "utf8"));
        kept.mesh.record.record.epoch += 1;
        fs.writeFileSync(file, JSON.stringify(kept));
        await unreadable(forged);
        // and fixing the file brings the same computer back
        kept.mesh.record.record.epoch -= 1;
        fs.writeFileSync(file, JSON.stringify(kept));
        expect((await freshStore(forged)).computerId()).toBe(store.computerId());
    });

    test("the account Cloud names is only a label: another account never drops a passkey", async () => {
        const store = await freshStore();
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const device = await linkGenuinely(store, owner);
        const controllers = async () => (await store.link())!.controllers.map((c) => c.credentialId).sort();

        // a real touch of the same passkey, but Cloud says it's someone else's account
        await expectTrustUnchanged(controllers, () => linkGenuinely(store, owner, device, "acct-cloud-made-up"));
        // a new passkey under a made-up account is added beside the old one, never in its place
        const laptop = await VirtualPasskey.create("Ed25519", new URL(APP).hostname);
        await linkGenuinely(store, laptop, device, "acct-other");
        expect(await controllers()).toEqual([owner.credentialId, laptop.credentialId].sort());
    });

    test("whatever a lying Cloud does to the answer, nothing is linked and trust stays as it was", async () => {
        const store = await freshStore();
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const intruder = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const device = deviceCloud();
        // one honest round first, so Cloud has an old answer to replay
        await linkGenuinely(store, owner, device);
        const route = "GET /v1/auth/device/poll";
        const lieList = everyLie({
            "linkAnswer.publicKeyCose": intruder.publicKeyCose,
            "linkAnswer.credentialId": intruder.credentialId,
            "linkAnswer.proof": fill(7),
            "linkAnswer.nonce": fill(8),
            "linkAnswer.approvalId": fill(6),
        });
        for (const [name, lie] of lieList) {
            const error = await expectTrustUnchanged(() => trustOf(store), async () => {
                const start = await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
                await device.approve(start, owner, fill(4), fill(11));
                device.cloud.lie(route, lie);
                await store.finishLink(await device.poll(), "acct-evil");
            });
            expect(error, name).toBeInstanceOf(Error);
        }
    });

    test("Cloud can't put its own passkey in, even with an assertion that passkey really made", async () => {
        const store = await freshStore();
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const intruder = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const device = deviceCloud();
        const error = await expectTrustUnchanged(() => trustOf(store), async () => {
            const start = await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
            // the owner touches; Cloud swaps in a touch its own passkey made over the same challenge
            await device.approve(start, owner);
            const honest = (await (await fetch(`${device.cloud.url}/v1/auth/device/poll`)).json()) as { linkAnswer: Record<string, unknown> };
            await device.approve(start, intruder);
            const swapped = (await (await fetch(`${device.cloud.url}/v1/auth/device/poll`)).json()) as { linkAnswer: Record<string, unknown> };
            await store.finishLink(untrusted({ ...swapped.linkAnswer, proof: honest.linkAnswer.proof }), "acct-1");
        });
        expect(error).toBeInstanceOf(CloudContractError);
        expect(await store.isLinked()).toBe(false);
    });

    test("the link secret answers once, expires after ten minutes, and a new start replaces the old", async () => {
        const store = await freshStore();
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const device = deviceCloud();

        // spent by a wrong answer: the right one can't follow
        const start = await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        await device.approve(start, owner);
        const answer = await device.poll();
        expect(await refusalOf(() => store.finishLink(untrusted({ ...(answer as unknown as object), proof: fill(1) }), "acct-1"))).toBe("bad_proof");
        expect(await refusalOf(() => store.finishLink(answer, "acct-1"))).toBe("link_not_started");

        // replaced by a newer start
        const first = await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        await device.approve(first, owner);
        const old = await device.poll();
        await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        expect(await refusalOf(() => store.finishLink(old, "acct-1"))).toBe("bad_proof");

        // expired
        const late = await store.startLink({ cloudOrigin: device.cloud.url, appOrigin: APP });
        await device.approve(late, owner);
        const lateAnswer = await device.poll();
        setSystemTime(new Date(Date.now() + 10 * 60_000 + 1_000));
        expect(await refusalOf(() => store.finishLink(lateAnswer, "acct-1"))).toBe("link_not_started");
        expect(store.isLinked()).toBe(false);
    });

    test("a start names real origins only", async () => {
        const store = await freshStore();
        expect(await refusalOf(() => store.startLink({ cloudOrigin: "https://cloud.test/path", appOrigin: APP }))).toBe("malformed");
        expect(await refusalOf(() => store.startLink({ cloudOrigin: "https://cloud.test", appOrigin: "javascript:alert(1)" }))).toBe("malformed");
    });
});

describe("Cloud's answers never erase trust", () => {
    test("refusals listing the mesh change nothing, and a 401 isn't an unlink", async () => {
        const dir = dataDir();
        const store = await freshStore(dir);
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const listed: unknown[] = [];
        const device = await linkGenuinely(store, owner);
        const meshId = store.meshView().meshId;
        const meshCloud = lyingCloud({ [`POST /v1/meshes/${meshId}/computers`]: () => ({ computers: {}, refused: [] }) });
        clouds.push(meshCloud);
        const identity = await store.getIdentityKeyPair();
        const self = {
            name: "Desk",
            cloud: { identityPublicKey: identity.publicKeyBase64Url, daemonTokenHash: store.daemonTokenHash(), sealPublicKey: store.sealPublicKey(), os: "linux", arch: "x64", daemonVersion: "1.0.0" },
        };
        const link = new CloudMeshLink({
            trustStore: store,
            own: async () => self,
            computers: () => [],
            members: () => [],
            fetchImpl: (url, init) => {
                listed.push(JSON.parse(String(init?.body)));
                return fetch(String(url).replace(device.cloud.url, meshCloud.url), init);
            },
        });
        link.start();
        await link.check();
        expect(link.lastFailure()).toBeNull();
        const route = `POST /v1/meshes/${meshId}/computers`;
        for (const [name, lie] of everyLie({ computers: { [store.computerId()]: fill(1) }, refused: [] })) {
            // a fresh start sends the listing again: once as it starts, once more as asked
            link.stop();
            meshCloud.lie(route, lie, 2);
            link.start();
            const error = await expectTrustUnchanged(() => trustOf(store), () => link.check());
            expect(error, name).toBeNull();
            // the listing takes nothing from a 200, whatever it says; an error or a redirect is tried again later
            if (/^\d|redirect/.test(name)) expect(link.lastFailure(), name).not.toBeNull();
        }
        link.stop();
        expect(await trustOf(await freshStore(dir))).toEqual(await trustOf(store));
        const [sent] = listed as Array<{ computers: Array<{ computerId: string; memberCert: string; meshId: string; meshPublicKey: string }>; record: unknown }>;
        expect(sent!.computers.map((c) => c.computerId)).toEqual([store.computerId()]);
        expect(sent!.computers[0]!.meshId).toBe(store.meshView().meshId);
        // the mesh's signed record goes along, so browsers can read which meshes it replaced
        const view = store.meshView();
        expect(await readPublishedRecord({ signed: untrusted(sent!.record), meshId: view.meshId, meshPublicKey: view.meshPublicKey })).toEqual({ epoch: view.epoch, lineage: [] });
    });
});

describe("the mesh across paired computers", () => {
    test("pairing hands over the whole mesh: a joiner takes the group's link, and an unlinked group takes a linked joiner's while it still can", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const a = await freshStore();
        const b = await freshStore();
        await linkGenuinely(a, owner);
        expect(await hand(a, b, "join")).toBe(true);
        expect(b.meshView().meshId).toBe(a.meshView().meshId);
        expect((await b.link())!.controllers).toEqual((await a.link())!.controllers);
        expect(b.meshSecretBytes()).toEqual(a.meshSecretBytes());
        expect(await hand(a, b, "sync")).toBe(false);

        // a linked computer joining an unlinked pair brings its link to them
        const c = await freshStore();
        const d = await freshStore();
        await hand(c, d, "join");
        const e = await freshStore();
        await linkGenuinely(e, owner);
        await hand(c, e, "join");
        expect(e.isLinked()).toBe(true);
        await hand(e, c, "sync");
        await hand(c, d, "sync");
        expect(c.meshView().meshId).toBe(e.meshView().meshId);
        expect(d.meshView().meshId).toBe(e.meshView().meshId);

        // a group that unpaired someone can't take another mesh as it keeps up, so a linked joiner takes the group's
        const f = await freshStore();
        const g = await freshStore();
        await hand(f, g, "join");
        await f.rotateMesh();
        await hand(f, g, "sync");
        const h = await freshStore();
        await linkGenuinely(h, owner);
        expect(await hand(f, h, "join")).toBe(true);
        expect(h.meshView().meshId).toBe(f.meshView().meshId);
        expect(h.isLinked()).toBe(false);
        expect(await hand(h, f, "sync")).toBe(false);
        expect(g.meshView().meshId).toBe(f.meshView().meshId);
    });

    test("unlinking and removing a passkey spread to paired computers; the last passkey can't be removed", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const laptop = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const a = await freshStore();
        const b = await freshStore();
        const device = await linkGenuinely(a, owner);
        await linkGenuinely(a, laptop, device);
        await hand(a, b, "join");

        expect(await refusalOf(() => a.removePasskey(fill(3)))).toBe("unknown_passkey");
        const epoch = await b.removePasskey(laptop.credentialId);
        await hand(b, a, "sync");
        expect(a.meshView().epoch).toBe(epoch);
        expect((await a.link())!.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
        expect(await refusalOf(() => a.removePasskey(owner.credentialId))).toBe("last_passkey");

        await a.unlink();
        await hand(a, b, "sync");
        expect(b.isLinked()).toBe(false);
        expect(await refusalOf(() => b.removePasskey(owner.credentialId))).toBe("not_linked");
    });

    test("a passkey removed on the mesh a rotation replaced stays removed on the rotated one", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const laptop = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const a = await freshStore();
        const b = await freshStore();
        const device = await linkGenuinely(a, owner);
        await linkGenuinely(a, laptop, device);
        await hand(a, b, "join");

        // a rotates while b, not hearing it yet, removes the laptop on the mesh a left
        await a.rotateMesh();
        const rotated = a.meshView().meshId;
        await b.removePasskey(laptop.credentialId);
        expect(await hand(a, b, "sync")).toBe(true);
        expect(b.meshView().meshId).toBe(rotated);
        expect(b.needsEndorsement()).toBe(true);
        expect((await b.link())!.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
        await hand(b, a, "sync");
        expect((await a.link())!.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
        // handing it on again changes nothing
        expect(await hand(a, b, "sync")).toBe(false);
    });

    test("removing a computer rotates the mesh, and neither it nor an offline peer can bring an old one back", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const [a, b, gone] = [await freshStore(), await freshStore(), await freshStore()];
        await linkGenuinely(a, owner);
        await hand(a, b, "join");
        await hand(a, gone, "join");
        const before = a.meshView();
        // b sat offline holding the mesh as it was before a passkey change
        const stale = JSON.parse(JSON.stringify(b.handover()));

        await a.rotateMesh();
        const rotated = a.meshView();
        expect(rotated.meshId).not.toBe(before.meshId);
        expect(a.isLinked()).toBe(true);
        expect(a.needsEndorsement()).toBe(true);
        expect(a.meshSecretBytes()).not.toEqual(gone.meshSecretBytes());

        // the removed computer still holds the old mesh: handing it back changes nothing
        await expectTrustUnchanged(() => trustOf(a), () => hand(gone, a, "sync"));
        await expectTrustUnchanged(() => trustOf(a), () => a.takeMesh(untrusted(stale), "sync"));
        // the computer that stays follows the rotation
        await hand(a, b, "sync");
        expect(b.meshView().meshId).toBe(rotated.meshId);
        await expectTrustUnchanged(() => trustOf(b), () => b.takeMesh(untrusted(stale), "sync"));

        // a link round endorses the new key
        await linkGenuinely(a, owner);
        expect(a.needsEndorsement()).toBe(false);
    });

    test("a rotated mesh takes removals made on the mesh it replaced, however far that one's epoch went", async () => {
        const [owner, laptop, phone] = [
            await VirtualPasskey.create("ES256", new URL(APP).hostname),
            await VirtualPasskey.create("ES256", new URL(APP).hostname),
            await VirtualPasskey.create("ES256", new URL(APP).hostname),
        ];
        const a = await freshStore();
        const b = await freshStore();
        const device = await linkGenuinely(a, owner);
        await hand(a, b, "join");
        await a.rotateMesh();
        // b, not hearing it, adds and removes two passkeys on the old mesh: its removals name epochs past a's
        await linkGenuinely(b, laptop, device);
        await linkGenuinely(b, phone, device);
        await b.removePasskey(laptop.credentialId);
        await b.removePasskey(phone.credentialId);
        expect(b.meshView().epoch).toBeGreaterThan(a.meshView().epoch + 1);

        expect(await hand(b, a, "sync")).toBe(true);
        expect((await a.link())!.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
        expect(await hand(a, b, "sync")).toBe(true);
        expect(b.meshView().meshId).toBe(a.meshView().meshId);
        expect((await b.link())!.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
    });

    test("a computer that left and pairs again joins as any computer would, and the group keeps its mesh", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const x = await freshStore();
        const z = await freshStore();
        await linkGenuinely(z, owner);
        await hand(z, x, "join");
        const group = z.meshView().meshId;
        await x.resetMesh();
        expect(x.meshView().meshId).not.toBe(group);
        expect(x.isLinked()).toBe(false);

        // pairing again, either way round: the group's linked mesh stands
        await expectTrustUnchanged(() => trustOf(z), () => hand(x, z, "join"));
        expect(await hand(z, x, "join")).toBe(true);
        expect(x.meshView().meshId).toBe(group);
        expect(x.isLinked()).toBe(true);
        expect(await hand(x, z, "sync")).toBe(false);
    });

    test("a paired computer hears that a passkey endorsed the mesh, even when it already has the record", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const a = await freshStore();
        const b = await freshStore();
        const device = await linkGenuinely(a, owner);
        await hand(a, b, "join");
        await a.rotateMesh();
        await hand(a, b, "sync");
        expect(b.needsEndorsement()).toBe(true);
        await linkGenuinely(a, owner, device);
        // the endorsing record reached b through Cloud first
        expect(await b.takeRecord(await saidThroughCloud(a, { record: a.handover()!.record, revokedGrants: [], grantsRefusedUntil: 0 }))).toBe(true);
        expect(b.needsEndorsement()).toBe(true);
        expect(await hand(a, b, "sync")).toBe(true);
        expect(b.needsEndorsement()).toBe(false);
    });

    test("an older record of the same mesh is refused, and a forged handover is refused", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const laptop = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const a = await freshStore();
        const device = await linkGenuinely(a, owner);
        const old = JSON.parse(JSON.stringify(a.handover()));
        await linkGenuinely(a, laptop, device);
        await expectTrustUnchanged(() => trustOf(a), () => a.takeMesh(untrusted(old), "sync"));

        const forged = JSON.parse(JSON.stringify(a.handover()));
        forged.record.record.controllers = [{ credentialId: fill(7), publicKeyCose: laptop.publicKeyCose }];
        const error = await expectTrustUnchanged(() => trustOf(a), () => a.takeMesh(untrusted(forged), "sync"));
        expect(error).toBeInstanceOf(CloudContractError);

        // a peer's word that a passkey endorsed the mesh is the touch itself, and it must check
        const touched = JSON.parse(JSON.stringify(a.handover()));
        touched.endorsement.nonce = fill(8);
        expect(await expectTrustUnchanged(() => trustOf(a), () => a.takeMesh(untrusted(touched), "sync"))).toBeInstanceOf(CloudContractError);
    });

    test("a computer taken out can't pass a mesh of its own off as the group's, as a rotation or as a stranger", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const evil = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const [a, b, gone] = [await freshStore(), await freshStore(), await freshStore()];
        await linkGenuinely(a, owner);
        await hand(a, b, "join");
        await hand(a, gone, "join");
        const group = a.meshView().meshId;
        // gone was removed and starts a linked mesh of its own, with its own passkey, far ahead
        await gone.resetMesh();
        await linkGenuinely(gone, evil);
        const own = JSON.parse(JSON.stringify(gone.handover()));

        // a rotation it never made: the lineage names the group's mesh, but the group's key never handed over to it
        const forged = await forgedRotation(own, [group], 50);
        const error = await expectTrustUnchanged(() => trustOf(b), () => b.takeMesh(untrusted(forged), "sync"));
        expect(error).toBeInstanceOf(CloudContractError);
        // a stranger's linked mesh, by sync: only a computer that was never linked gives way to one
        await expectTrustUnchanged(() => trustOf(b), () => b.takeMesh(untrusted(own), "sync"));
        expect(b.meshView().meshId).toBe(group);
        expect((await b.link())!.controllers.map((c) => c.credentialId)).toEqual([owner.credentialId]);
    });

    test("a computer taken out can rotate the old mesh far ahead, but the rest never move to it, and follow the owner's rotation", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const [a, b, gone] = [await freshStore(), await freshStore(), await freshStore()];
        const device = await linkGenuinely(a, owner);
        await hand(a, b, "join");
        await hand(a, gone, "join");
        await a.rotateMesh();
        const real = a.meshView().meshId;
        // gone still holds the old key: it rotates that, again and again, and b (which missed a's rotation) takes it
        for (let i = 0; i < 5; i++) await gone.rotateMesh();
        expect(gone.meshView().epoch).toBeGreaterThan(a.meshView().epoch);
        expect(await hand(gone, b, "sync")).toBe(true);

        // a meets b: no passkey endorsed either rotation, so a keeps its own
        await expectTrustUnchanged(() => trustOf(a), () => hand(b, a, "sync"));
        // the owner endorses a's: b follows it, and gone's never comes back
        await linkGenuinely(a, owner, device);
        expect(await hand(a, b, "sync")).toBe(true);
        expect(b.meshView().meshId).toBe(real);
        expect(b.needsEndorsement()).toBe(false);
        await expectTrustUnchanged(() => trustOf(b), () => hand(gone, b, "sync"));
        await expectTrustUnchanged(() => trustOf(a), () => hand(gone, a, "sync"));
    });

    test("a record through Cloud counts only if this mesh signed it, is newer, and takes away", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const laptop = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const a = await freshStore();
        const b = await freshStore();
        await hand(a, b, "join");
        const device = await linkGenuinely(a, owner);
        const old = a.handover()!;
        await linkGenuinely(a, laptop, device);
        const now = a.handover()!;

        // another mesh's record, even a linked one, isn't this mesh's
        const stranger = await freshStore();
        await linkGenuinely(stranger, owner);
        for (const signed of [stranger.handover()!.record, { ...now.record, record: { ...(now.record as { record: object }).record, epoch: 99 } }]) {
            await expectTrustUnchanged(() => trustOf(b), async () => b.takeRecord(await saidThroughCloud(a, { record: signed, revokedGrants: [], grantsRefusedUntil: 0 })));
        }
        // what a computer of another mesh says isn't this mesh's to take, however it reached here
        await expectTrustUnchanged(() => trustOf(b), async () => b.takeRecord(await saidThroughCloud(stranger, { record: stranger.handover()!.record, revokedGrants: [{ grantId: fill(12), until: Date.now() + 60_000 }] })));
        // revocations that don't read are refused with the record
        await expectTrustUnchanged(() => trustOf(b), async () => b.takeRecord(await saidThroughCloud(a, { record: now.record, revokedGrants: [{ grantId: "?", until: "later" }], grantsRefusedUntil: 0 })));

        expect(await b.takeRecord(await saidThroughCloud(a, { record: now.record, revokedGrants: [{ grantId: fill(12), until: Date.now() + 60_000 }], grantsRefusedUntil: 0 }))).toBe(true);
        expect(b.isRevoked(fill(12))).toBe(true);
        // the link it makes is left out: links travel over pairing
        expect(b.isLinked()).toBe(false);
        // the older record changes nothing
        await expectTrustUnchanged(() => trustOf(b), async () => b.takeRecord(await saidThroughCloud(a, { record: old.record, revokedGrants: [], grantsRefusedUntil: 0 })));
        expect(await b.takeRecord(await saidThroughCloud(a, { record: now.record, revokedGrants: [], grantsRefusedUntil: 0 }))).toBe(false);
    });

    test("a revoked grant spreads to paired computers and stays revoked", async () => {
        const dir = dataDir();
        const a = await freshStore();
        const b = await freshStore(dir);
        await hand(a, b, "join");
        a.revokeGrant(fill(12));
        await hand(a, b, "sync");
        expect(b.isRevoked(fill(12))).toBe(true);
        expect((await freshStore(dir)).isRevoked(fill(12))).toBe(true);
    });

    test("a revocation from a computer whose clock runs ahead still revokes, and settles", async () => {
        const now = Date.now();
        const a = await freshStore();
        const b = await freshStore();
        await hand(a, b, "join");
        setSystemTime(new Date(now + 5 * 60_000));
        a.revokeGrant(fill(12));
        setSystemTime(new Date(now));
        expect(await hand(a, b, "sync")).toBe(true);
        expect(b.isRevoked(fill(12))).toBe(true);
        // handing it back and forth changes nothing more
        expect(await hand(b, a, "sync")).toBe(false);
        setSystemTime(new Date(now + 60_000));
        expect(await hand(a, b, "sync")).toBe(false);
        // past the ahead computer's time it holds to that time
        setSystemTime(new Date(now + 6 * 60_000));
        expect(await hand(a, b, "sync")).toBe(true);
        expect(await hand(b, a, "sync")).toBe(false);
    });
});

describe("mesh facts through Cloud", () => {
    test("a peer's facts are taken once: Cloud replaying them, even after a restart, changes nothing", async () => {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const dirA = dataDir();
        const dirB = dataDir();
        const a = await freshStore(dirA);
        const b = await freshStore(dirB);
        const device = await linkGenuinely(a, owner);
        await hand(a, b, "join");
        const meshId = a.meshView().meshId;
        const kept: unknown[] = [];
        const facts = lyingCloud({
            [`PUT /v1/mesh/${meshId}/facts`]: (body) => {
                kept.push(body);
                return { ok: true };
            },
            [`GET /v1/mesh/${meshId}/facts`]: () => ({ envelopes: kept }),
        });
        clouds.push(facts);
        const toFacts = (url: string | URL | Request, init?: RequestInit) => fetch(String(url).replace(device.cloud.url, facts.url), init);
        const keyA = (await a.getIdentityKeyPair()).publicKeyBase64Url;
        const line = (value: string): SharedLine => ({ key: "computer/a", value, by: "a", count: 1, life: 1 });
        let linesA = [line("one")];
        const merged: SharedLine[][] = [];
        const syncFor = (dir: string, store: CloudTrustStore, own: () => SharedLine[]) =>
            new CloudMeshSync({
                dir: path.join(dir, "local"),
                trustStore: store,
                getLocalFacts: async () => own(),
                mergePeerFacts: async (lines) => {
                    if (store === b) merged.push([...lines]);
                    return true;
                },
                peerIdentityKey: async (id) => (id === a.computerId() ? keyA : null),
                fetchImpl: toFacts as typeof fetch,
            });

        await syncFor(dirA, a, () => linesA).pushNow();
        expect((await syncFor(dirB, b, () => []).pullNow()).applied).toBe(1);
        expect(merged).toEqual([[line("one")]]);

        // after a restart, Cloud hands the same envelope again
        const restarted = syncFor(dirB, b, () => []);
        expect(await restarted.pullNow()).toEqual({ applied: 0, rejected: 0, changed: false });
        expect(merged).toHaveLength(1);
        expect(JSON.parse(fs.readFileSync(path.join(dirB, "local", MESH_FACTS_FILE), "utf8")).peers[a.computerId()]).toBeGreaterThan(0);

        // a newer one is taken; an older one Cloud kept is still refused
        const oldEnvelope = kept[0];
        linesA = [line("two")];
        await syncFor(dirA, a, () => linesA).pushNow();
        kept.splice(0, kept.length, kept[1]!, oldEnvelope);
        expect((await restarted.pullNow()).applied).toBe(1);
        expect(merged.at(-1)).toEqual([line("two")]);

        // an envelope that doesn't open is left out
        const tampered = { ...(kept[0] as Record<string, unknown>), version: Date.now() + 1_000_000 };
        kept.splice(0, kept.length, tampered);
        expect((await restarted.pullNow()).rejected).toBe(1);
        expect(merged).toHaveLength(2);
        facts.lie(`GET /v1/mesh/${meshId}/facts`, lies.status(401));
        await expectTrustUnchanged(() => trustOf(b), () => restarted.pullNow());
    });
});

describe("trust through Cloud alone", () => {
    /** a and b share a linked mesh with two passkeys, and meet only through Cloud's facts store */
    async function overCloud() {
        const owner = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        const laptop = await VirtualPasskey.create("Ed25519", new URL(APP).hostname);
        const dirA = dataDir();
        const dirB = dataDir();
        const a = await freshStore(dirA);
        const b = await freshStore(dirB);
        const device = await linkGenuinely(a, owner);
        await linkGenuinely(a, laptop, device);
        await hand(a, b, "join");
        const meshId = a.meshView().meshId;
        // Cloud keeps one envelope per computer, and the rotations sealed to b
        const kept = new Map<string, unknown>();
        const rotations: unknown[] = [];
        const facts = lyingCloud({
            [`PUT /v1/mesh/${meshId}/facts`]: (body) => {
                kept.set((body as { computerId: string }).computerId, body);
                return { ok: true };
            },
            [`GET /v1/mesh/${meshId}/facts`]: () => ({ envelopes: [...kept.values()] }),
            [`GET /v1/computers/${b.computerId()}/rotations`]: () => ({ rotations }),
        });
        clouds.push(facts);
        const toFacts = (url: string | URL | Request, init?: RequestInit) => fetch(String(url).replace(device.cloud.url, facts.url), init);
        const keys = new Map([
            [a.computerId(), (await a.getIdentityKeyPair()).publicKeyBase64Url],
            [b.computerId(), (await b.getIdentityKeyPair()).publicKeyBase64Url],
        ]);
        // what b hears, in order: lines it takes, and each move of its trust
        const heardB: string[] = [];
        b.onChange(() => heardB.push("trust"));
        const sync = (dir: string, store: CloudTrustStore) =>
            new CloudMeshSync({
                dir: path.join(dir, "local"),
                trustStore: store,
                getLocalFacts: async () => [],
                mergePeerFacts: async (lines) => {
                    if (store === b) heardB.push(...lines.map((line) => line.key));
                    return false;
                },
                peerIdentityKey: async (id) => keys.get(id) ?? null,
                fetchImpl: toFacts as typeof fetch,
            });
        /** an envelope a's own keys seal on this mesh, as if a said it: only a computer that holds them could make one */
        const meshSecret = a.meshSecretBytes();
        const sayAsA = async (facts: unknown) =>
            sealMeshFacts({ meshId, computerId: a.computerId(), version: Date.now() + 1_000_000, now: Date.now(), meshSecret, identityKey: (await a.getIdentityKeyPair()).privateKey, facts });
        return { a, b, dirB, owner, laptop, device, kept, rotations, facts, meshId, heardB, cloudOrigin: device.cloud.url, syncA: sync(dirA, a), syncB: sync(dirB, b), sayAsA };
    }
    const controllersOf = async (store: CloudTrustStore) => (await store.link())?.controllers.map((c) => c.credentialId).sort() ?? null;

    test("a removed passkey, a revoked grant and an unlink reach a computer that meets the others only through Cloud", async () => {
        const { a, b, owner, laptop, cloudOrigin, syncA, syncB } = await overCloud();
        await a.removePasskey(laptop.credentialId);
        const grantId = fill(13);
        a.revokeGrant(grantId);
        await syncA.pushNow();
        expect(await syncB.pullNow()).toMatchObject({ applied: 1, rejected: 0, changed: true });
        expect(await controllersOf(b)).toEqual([owner.credentialId]);
        expect(b.meshView().epoch).toBe(a.meshView().epoch);
        expect(b.isRevoked(grantId)).toBe(true);

        // an unlink goes out once more, after this computer is no longer linked
        await a.unlink();
        await syncA.pushNow(cloudOrigin);
        expect(await syncB.pullNow()).toMatchObject({ applied: 1, changed: true });
        expect(b.isLinked()).toBe(false);
    });

    test("a flood of revocations from the old key holds grants back only until the rotation reaches the computer", async () => {
        const { a, b, dirB, owner, device, kept, rotations, syncB, sayAsA } = await overCloud();
        const gone = await freshStore();
        await hand(a, gone, "join");
        await a.rotateMesh();
        await linkGenuinely(a, owner, device);
        const start = Date.now();
        b.revokeGrant(fill(14));
        setSystemTime(new Date(start + 60_000));
        // the old mesh's keys, as the computer taken out still holds them: more revocations than b keeps, all outlasting b's own
        const flood = Array.from({ length: 1024 }, () => ({ grantId: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))), until: Date.now() + MCP_GRANT_MAX_MS }));
        kept.set(a.computerId(), await sayAsA({ lines: [], record: gone.handover()!.record, revokedGrants: flood, grantsRefusedUntil: 0 }));
        expect(await syncB.pullNow()).toMatchObject({ applied: 1, rejected: 0, changed: true });
        // on the old mesh, none goes unseen: past the limit every grant is refused
        expect(b.grantsRefusedUntil()).toBe(start + MCP_GRANT_MAX_MS);
        expect((await freshStore(dirB)).grantsRefusedUntil()).toBe(start + MCP_GRANT_MAX_MS);
        // a grant of the old mesh never holds on the new one, so neither do its revocations
        rotations.push(await a.sealRotation(b.sealPublicKey(), []));
        expect(await syncB.takeRotations()).toBe(true);
        expect(b.grantsRefusedUntil()).toBeNull();
        expect(b.handover()!.revokedGrants).toEqual([]);
        expect((await freshStore(dirB)).grantsRefusedUntil()).toBeNull();
        // and the new mesh's own still travel
        a.revokeGrant(fill(15));
        expect(await hand(a, b, "sync")).toBe(true);
        expect(b.isRevoked(fill(15))).toBe(true);
    });

    test("a computer that let revocations go hands on its refusal, so one that never heard them refuses as long", async () => {
        const a = await freshStore();
        const b = await freshStore();
        const c = await freshStore();
        await hand(a, b, "join");
        await hand(a, c, "join");
        const start = Date.now();
        try {
            // a hears more revocations than it keeps; b and c hear none of them
            const flood = (until: number) => Array.from({ length: 1024 }, () => ({ grantId: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))), until }));
            const own = untrusted(a.handover()!.record);
            expect(await a.takeRecord(await saidThroughCloud(a, { record: own, revokedGrants: flood(start + MCP_GRANT_MAX_MS), grantsRefusedUntil: 0 }))).toBe(true);
            setSystemTime(new Date(start + 60_000));
            expect(await a.takeRecord(await saidThroughCloud(a, { record: own, revokedGrants: flood(start + 60_000 + MCP_GRANT_MAX_MS), grantsRefusedUntil: 0 }))).toBe(true);
            const until = a.grantsRefusedUntil();
            expect(until).toBe(start + MCP_GRANT_MAX_MS);
            // over pairing and through Cloud alike
            expect(await hand(a, b, "sync")).toBe(true);
            expect(b.grantsRefusedUntil()).toBe(until);
            const facts = a.handover()!;
            expect(await c.takeRecord(await saidThroughCloud(a, { record: facts.record, revokedGrants: facts.revokedGrants, grantsRefusedUntil: facts.grantsRefusedUntil }))).toBe(true);
            expect(c.grantsRefusedUntil()).toBe(until);
            expect(await c.takeRecord(await saidThroughCloud(a, { record: facts.record, revokedGrants: facts.revokedGrants, grantsRefusedUntil: facts.grantsRefusedUntil }))).toBe(false);
            // a time that isn't one changes nothing, and none reaches past this clock's longest grant
            await expectTrustUnchanged(() => trustOf(c), async () => c.takeRecord(await saidThroughCloud(a, { record: facts.record, revokedGrants: [], grantsRefusedUntil: "forever" })));
            const before = Date.now();
            expect(await c.takeRecord(await saidThroughCloud(a, { record: facts.record, revokedGrants: [], grantsRefusedUntil: Number.MAX_SAFE_INTEGER }))).toBe(true);
            expect(c.grantsRefusedUntil()).toBeGreaterThanOrEqual(before + MCP_GRANT_MAX_MS);
            expect(c.grantsRefusedUntil()).toBeLessThanOrEqual(Date.now() + MCP_GRANT_MAX_MS);
        } finally {
            setSystemTime();
        }
    });

    test("what the old key removes stays on the old mesh; what a computer that missed the rotation removed itself comes along", async () => {
        const { a, b, owner, laptop, device, rotations, syncB } = await overCloud();
        const gone = await freshStore();
        await hand(a, gone, "join");
        await a.rotateMesh();
        await linkGenuinely(a, owner, device);
        // taken out, it still holds the old key: it removes the laptop's passkey there, and b, which missed the rotation, hears it
        await gone.removePasskey(laptop.credentialId);
        expect(await b.takeRecord(await saidThroughCloud(gone, { record: gone.handover()!.record, revokedGrants: [], grantsRefusedUntil: 0 }))).toBe(true);
        expect(await controllersOf(b)).toEqual([owner.credentialId]);
        // handed to the rotated mesh over pairing, it stays behind
        await expectTrustUnchanged(() => trustOf(a), () => hand(b, a, "sync"));
        // and when the rotation reaches b, b moves to the rotated mesh as it is
        rotations.push(await a.sealRotation(b.sealPublicKey(), []));
        expect(await syncB.takeRotations()).toBe(true);
        expect(await controllersOf(b)).toEqual([owner.credentialId, laptop.credentialId].sort());
        expect(b.handover()!.record).toEqual(a.handover()!.record);

        // a removal b made itself while it missed a rotation is the owner's: it holds on the rotated mesh, either way it travels
        for (const via of ["pairing", "cloud"] as const) {
            const { a, b, owner, laptop, device, rotations, syncB } = await overCloud();
            await a.rotateMesh();
            await linkGenuinely(a, owner, device);
            await b.removePasskey(laptop.credentialId);
            if (via === "pairing") await hand(b, a, "sync");
            else {
                rotations.push(await a.sealRotation(b.sealPublicKey(), []));
                expect(await syncB.takeRotations()).toBe(true);
                await hand(b, a, "sync");
            }
            expect(await controllersOf(a)).toEqual([owner.credentialId]);
            expect(await controllersOf(b)).toEqual([owner.credentialId]);
        }
    });

    test("Cloud can't hold back, replay or forge its way past a removal", async () => {
        const { a, b, laptop, kept, facts, meshId, syncA, syncB, sayAsA } = await overCloud();
        const before = a.handover()!;
        await syncA.pushNow();
        const old = kept.get(a.computerId());
        await syncB.pullNow();
        await a.removePasskey(laptop.credentialId);
        await syncA.pushNow();

        // held back: b keeps what it had until Cloud passes it on
        facts.lie(`GET /v1/mesh/${meshId}/facts`, lies.set("envelopes", []));
        await expectTrustUnchanged(() => trustOf(b), () => syncB.pullNow());
        await syncB.pullNow();
        expect(await controllersOf(b)).not.toContain(laptop.credentialId);

        // the envelope from before the removal, as it was and with a newer number
        for (const replayed of [old, { ...(old as Record<string, unknown>), version: Date.now() + 2_000_000 }]) {
            kept.set(a.computerId(), replayed);
            await expectTrustUnchanged(() => trustOf(b), () => syncB.pullNow());
        }

        // even a's own keys can't bring the passkey back with the record from before
        kept.set(a.computerId(), await sayAsA({ lines: [], record: before.record, revokedGrants: [], grantsRefusedUntil: 0 }));
        await expectTrustUnchanged(() => trustOf(b), () => syncB.pullNow());

        // nor hand b another mesh's record, or a record this mesh's key never signed
        const stranger = await freshStore();
        const forged = structuredClone(a.handover()!.record);
        forged.record.controllers.push({ ...forged.record.controllers[0]!, credentialId: laptop.credentialId });
        for (const record of [stranger.handover()!.record, forged]) {
            kept.set(a.computerId(), await sayAsA({ lines: [], record, revokedGrants: [], grantsRefusedUntil: 0 }));
            let rejected = 0;
            await expectTrustUnchanged(() => trustOf(b), async () => (rejected = (await syncB.pullNow()).rejected));
            expect(rejected).toBe(1);
        }
        expect(await controllersOf(b)).not.toContain(laptop.credentialId);
    });

    test("a computer taken out can't add a passkey through Cloud, nor move a computer that missed the rotation to a mesh of its own", async () => {
        const { a, b, owner, laptop, rotations, syncB } = await overCloud();
        const gone = await freshStore();
        await hand(a, gone, "join");
        await a.rotateMesh();
        // b missed the rotation; gone still holds the mesh key b is on, and links its own passkey with it
        const evil = await VirtualPasskey.create("ES256", new URL(APP).hostname);
        await linkGenuinely(gone, evil);
        expect(await controllersOf(gone)).toContain(evil.credentialId);
        await expectTrustUnchanged(() => trustOf(b), async () => b.takeRecord(await saidThroughCloud(gone, { record: gone.handover()!.record, revokedGrants: [], grantsRefusedUntil: 0 })));
        expect(await controllersOf(b)).not.toContain(evil.credentialId);

        // a mesh of its own, endorsed by its own passkey, sealed to b: b never trusted that passkey
        await gone.rotateMesh();
        await linkGenuinely(gone, evil);
        rotations.push(await gone.sealRotation(b.sealPublicKey(), []));
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
        expect(await controllersOf(b)).toEqual([owner.credentialId, laptop.credentialId].sort());
    });

    // Inventory: Security — a rotation's members are let in before its mesh settles, so only the mesh's own rotations are opened.
    test("a mesh of its own, endorsed by the owner's passkey, can't hand a computer members as a rotation", async () => {
        const { b, owner, rotations, heardB, syncB } = await overCloud();
        // a computer taken out and linked again by the owner, on a mesh of its own
        const stranger = await freshStore();
        await linkGenuinely(stranger, owner);
        await stranger.rotateMesh();
        await linkGenuinely(stranger, owner);
        const member = { key: "computer/stranger", value: { name: "Stranger" }, by: "stranger", count: 1, life: 1 };
        const sealed = await stranger.sealRotation(b.sealPublicKey(), [member]);
        expect(sealed).not.toBeNull();
        rotations.push(sealed);
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
        expect(heardB).not.toContain(member.key);
    });

    test("a rotation reaches a computer that meets the others only through Cloud, once a passkey endorses it", async () => {
        const { a, b, dirB, owner, device, rotations, facts, syncB } = await overCloud();
        const gone = await freshStore();
        await hand(a, gone, "join");
        const route = `GET /v1/computers/${b.computerId()}/rotations`;
        await a.rotateMesh();
        // nothing to seal until a passkey endorses the new mesh, on a or on the computer taken out
        expect(await a.sealRotation(b.sealPublicKey(), [])).toBeNull();
        await gone.rotateMesh();
        expect(await gone.sealRotation(b.sealPublicKey(), [])).toBeNull();

        await linkGenuinely(a, owner, device);
        const sealed = await a.sealRotation(b.sealPublicKey(), []);
        expect(sealed).not.toBeNull();

        // held back: b stays on the old mesh
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
        rotations.push(sealed);
        facts.lie(route, lies.set("rotations", []));
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());

        expect(await syncB.takeRotations()).toBe(true);
        expect(b.meshView().meshId).toBe(a.meshView().meshId);
        expect(b.meshSecretBytes()).toEqual(a.meshSecretBytes());
        expect(b.needsEndorsement()).toBe(false);
        // kept across a restart, with the same key to seal the next one to
        const restarted = await freshStore(dirB);
        expect(await trustOf(restarted)).toEqual(await trustOf(b));
        expect(restarted.sealPublicKey()).toBe(b.sealPublicKey());

        // replayed, as it was or after the mesh moved on again
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
        await a.rotateMesh();
        await linkGenuinely(a, owner, device);
        rotations.splice(0, rotations.length, await a.sealRotation(b.sealPublicKey(), []));
        expect(await syncB.takeRotations()).toBe(true);
        rotations.splice(0, rotations.length, sealed);
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
    });

    test("a computer handed the rotated mesh before a passkey endorsed it hears the endorsement through Cloud", async () => {
        const { a, b, owner, device, rotations, facts, syncB } = await overCloud();
        await a.rotateMesh();
        await hand(a, b, "sync");
        expect(b.needsEndorsement()).toBe(true);
        // from here a and b meet only through Cloud
        await linkGenuinely(a, owner, device);
        const sealed = await a.sealRotation(b.sealPublicKey(), []);
        expect(sealed).not.toBeNull();

        // one Cloud garbled changes nothing
        rotations.push(sealed);
        facts.lie(`GET /v1/computers/${b.computerId()}/rotations`, lies.set("rotations.0.ciphertext", (sealed as { iv: string }).iv));
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());

        // b's own tick looks for it: a computer waiting on an endorsement doesn't publish, but it still listens
        syncB.start();
        try {
            await waitFor("b to hear the endorsement", () => !b.needsEndorsement());
        } finally {
            syncB.stop();
        }
        expect(b.meshView().meshId).toBe(a.meshView().meshId);
        expect(await a.sealRotation(b.sealPublicKey(), [])).not.toBeNull();
        expect(await b.sealRotation(a.sealPublicKey(), [])).not.toBeNull();
        // heard once
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
    });

    test("a rotation through Cloud tells the computer it reaches who the unpair took out before it moves, so that one never lists it", async () => {
        const { a, b, owner, device, rotations, heardB, syncB } = await overCloud();
        const gone = await freshStore();
        await hand(a, gone, "join");
        await a.rotateMesh();
        await linkGenuinely(a, owner, device);
        const line = (key: string, out: boolean): SharedLine => ({ key, value: {}, by: "a", count: 2, life: 1, ...(out && { gone: true }) });
        const members = [line("computer/a", false), line("computer/b", false), line("computer/gone", true)];

        // a list that won't read isn't a list: the rotation is left out
        rotations.push(await a.sealRotation(b.sealPublicKey(), [{ key: "computer/gone" }]));
        await expectTrustUnchanged(() => trustOf(b), () => syncB.takeRotations());
        expect(heardB).toEqual([]);

        rotations.splice(0, rotations.length, await a.sealRotation(b.sealPublicKey(), members));
        expect(await syncB.takeRotations()).toBe(true);
        expect(b.meshView().meshId).toBe(a.meshView().meshId);
        // the lines come first: whatever follows the move already knows "gone" is out
        expect(heardB).toEqual(["computer/a", "computer/b", "computer/gone", "trust"]);
    });
});

describe("the mesh facts file", () => {
    test("one that won't read keeps Cloud off and is never written over", async () => {
        const dir = dataDir();
        const store = await freshStore(dir);
        const file = path.join(dir, "local", MESH_FACTS_FILE);
        fs.writeFileSync(file, "{\"own\": 3, \"pee");
        const bytes = fs.readFileSync(file);
        let fetched = 0;
        const sync = new CloudMeshSync({
            dir: path.join(dir, "local"),
            trustStore: store,
            getLocalFacts: async () => [],
            mergePeerFacts: async () => false,
            peerIdentityKey: async () => null,
            fetchImpl: (async () => {
                fetched++;
                return Response.json({});
            }) as unknown as typeof fetch,
        });
        expect(sync.unreadable?.code).toBe("trust_unreadable");
        sync.start();
        sync.stop();
        expect(await refusalOf(() => sync.pushNow(APP))).toBe("trust_unreadable");
        expect(() => sync.listedWith({ cloudOrigin: APP, meshId: store.meshView().meshId })).toThrow(TrustRefusal);
        expect(fetched).toBe(0);
        expect(fs.readFileSync(file)).toEqual(bytes);
    });
});
