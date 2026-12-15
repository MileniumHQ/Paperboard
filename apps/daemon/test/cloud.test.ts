// Paired daemons linking to Paperboard Cloud as one mesh, through the local
// /cloud/* routes the desktop uses, against a Cloud that may lie. The trust
// rules themselves are in cloudTrust.test.ts; the relay and MCP in relay*.test.ts.
import "testkit/setup";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { pairCranes } from "testkit/pairing";
import { expectTrustUnchanged, installPasskeys, lies, lyingCloud, VirtualPasskey, type CloudRoute } from "testkit/lyingCloud";
import { waitFor, TEST_TIMEOUT_MS } from "testkit/wait";
import { describe, expect, test } from "bun:test";
import * as path from "path";
import { approveDevice, readApprovalFragment, relyingPartyOf, untrusted } from "@mileniumhq/paperapi/cloud/trust";
import { base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import { readTlsCert } from "../src/security/tlsIdentity";

// paired computers hand the mesh on as it changes, not on their minute-long rounds
const AT_ONCE = { timeoutMs: 15_000 };
const fill = (byte: number) => base64UrlEncode(new Uint8Array(32).fill(byte));

interface Status {
    linked: boolean;
    computerId: string;
    meshId: string;
    epoch: number;
    needsEndorsement: boolean;
    link: { cloudOrigin: string; appOrigin: string; accountId: string } | null;
    controllers: { credentialId: string }[];
}

async function cloudRoute<T = Record<string, unknown>>(crane: CraneProcess, route: string, body?: object): Promise<{ status: number; body: T }> {
    const res = await fetch(`${crane.httpUrl}/cloud/${route}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${crane.token}`, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
}
const statusOf = async (crane: CraneProcess) => (await cloudRoute<Status>(crane, "status")).body;

/** a Cloud that keeps what each mesh lists, and carries the approval page's answer back to the desktop */
function meshCloud() {
    const routes: Record<string, CloudRoute> = {};
    const cloud = lyingCloud(routes);
    const listings = new Map<string, Array<{ computers: Array<{ computerId: string; meshId: string }>; removed: string[] }>>();
    const deleted: string[] = [];
    let answer: unknown = null;
    return {
        cloud,
        listings,
        deleted,
        /** where this mesh's listings and unlink land */
        serve(meshId: string) {
            routes[`POST /v1/meshes/${meshId}/computers`] ??= (body) => {
                listings.set(meshId, [...(listings.get(meshId) ?? []), body as never]);
                return { computers: {} };
            };
            routes[`DELETE /v1/meshes/${meshId}`] ??= () => {
                deleted.push(meshId);
                return { ok: true };
            };
        },
        /** the desktop's sign-in: the daemon starts, the owner touches on the page, the daemon finishes */
        async link(crane: CraneProcess, passkey: VirtualPasskey, accountId = "home") {
            const app = cloud.url;
            const start = await cloudRoute<{ fragment: string; secretHash: string; meshId: string }>(crane, "link/start", { cloudOrigin: cloud.url, appOrigin: app });
            this.serve(start.body.meshId);
            const approvalId = fill(4);
            const nonce = fill(5);
            const undo = installPasskeys([passkey], app);
            try {
                const part = await approveDevice({
                    approval: await readApprovalFragment(start.body.fragment),
                    approvalId,
                    info: { approvalId, nonce, secretHash: start.body.secretHash, meshId: start.body.meshId },
                    passkeys: untrusted([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]),
                    rp: relyingPartyOf(app),
                });
                answer = { approvalId, nonce, credentialId: part.link!.credentialId, publicKeyCose: part.link!.publicKeyCose, assertion: part.assertion, proof: part.link!.proof };
            } finally {
                undo();
            }
            routes["GET /v1/auth/device/poll"] ??= () => ({ status: "approved", sessionToken: fill(9), sessionId: "s1", linkAnswer: answer });
            const poll = (await (await fetch(`${cloud.url}/v1/auth/device/poll`, { redirect: "error" })).json()) as { linkAnswer?: unknown };
            return cloudRoute<{ meshId: string; listing: { computerId: string; meshId: string } }>(crane, "link/finish", { answer: poll.linkAnswer, accountId });
        },
    };
}

describe("Linking paired computers", () => {
    test("one link links every paired computer; Cloud's refusals change nothing; unlinking and removing a computer reach them all", async () => {
        const fake = meshCloud();
        const cranes: CraneProcess[] = [];
        try {
            for (let i = 0; i < 3; i++) cranes.push(await startCrane({ dataDir: dataDir(), host: "0.0.0.0" }));
            const [a, b, c] = cranes as [CraneProcess, CraneProcess, CraneProcess];
            await pairCranes(a, b);
            await pairCranes(a, c);
            await waitFor("the three to share one mesh", async () => new Set(await Promise.all(cranes.map(async (crane) => (await statusOf(crane)).meshId))).size === 1, AT_ONCE);
            const owner = await VirtualPasskey.create("ES256", new URL(fake.cloud.url).hostname);

            const finished = await fake.link(b, owner);
            expect(finished.status).toBe(200);
            const meshId = finished.body.meshId;
            expect(finished.body.listing.computerId).toBe((await statusOf(b)).computerId);
            await waitFor("every paired computer to be linked", async () => {
                const all = await Promise.all(cranes.map(statusOf));
                return all.every((s) => s.linked && s.meshId === meshId && s.controllers[0]?.credentialId === owner.credentialId);
            }, AT_ONCE);
            const ids = await Promise.all(cranes.map(async (crane) => (await statusOf(crane)).computerId));
            await waitFor("Cloud to list all three", () => fake.listings.get(meshId)?.some((l) => l.computers.length === 3), AT_ONCE);
            expect(fake.listings.get(meshId)!.at(-1)!.computers.map((c) => c.computerId).sort()).toEqual([...ids].sort());

            // Cloud refusing the listing isn't an unlink
            fake.cloud.lie(`POST /v1/meshes/${meshId}/computers`, lies.status(401, { error: "invalid_daemon_token" }), 4);
            await expectTrustUnchanged(() => statusOf(a), async () => {
                const rpc = await a.rpc();
                await rpc.ok("peer:rename", { name: "Desk" });
                await rpc.close();
                await waitFor("the refused listing", () => fake.cloud.requests.filter((r) => r.route.endsWith("/computers")).length > 1, AT_ONCE);
            });

            // removing c: the two that stay rotate to a new mesh, still linked; c starts a lone, unlinked one
            const rpc = await a.rpc();
            await rpc.ok("peer:remove", { cert: readTlsCert(path.join(c.dataDir, "local"))! });
            await rpc.close();
            await waitFor("a and b to rotate together, and c to leave", async () => {
                const [sa, sb, sc] = await Promise.all(cranes.map(statusOf));
                return sa!.meshId !== meshId && sa!.meshId === sb!.meshId && sa!.linked && sb!.linked && sa!.needsEndorsement && sc!.meshId !== meshId && sc!.meshId !== sa!.meshId && !sc!.linked;
            }, AT_ONCE);

            // linking again endorses the rotated mesh; unlinking on either unlinks both, and asks Cloud to drop it
            const relinked = await fake.link(a, owner);
            expect(relinked.status).toBe(200);
            await waitFor("b to take the endorsed mesh", async () => !(await statusOf(b)).needsEndorsement, AT_ONCE);
            const unlinked = await cloudRoute<{ ok: boolean; cloud: { ok: boolean } }>(b, "unlink", {});
            expect(unlinked.body).toEqual({ ok: true, cloud: { ok: true } });
            expect(fake.deleted).toEqual([relinked.body.meshId]);
            await waitFor("both to unlink", async () => (await Promise.all([a, b].map(statusOf))).every((s) => !s.linked), AT_ONCE);
        } finally {
            for (const crane of cranes) await crane.stop();
            await fake.cloud.close();
        }
    }, TEST_TIMEOUT_MS * 2);

    test("the local routes take only the host credential and refuse a link nobody started", async () => {
        const crane = await startCrane({ dataDir: dataDir() });
        try {
            const denied = await fetch(`${crane.httpUrl}/cloud/status`, { headers: { Authorization: "Bearer guess" } });
            expect(denied.status).toBe(401);
            const refused = await cloudRoute(crane, "link/finish", { answer: {}, accountId: "home" });
            expect(refused).toEqual({ status: 400, body: { error: "link_not_started", message: expect.any(String) } });
            expect((await cloudRoute(crane, "passkeys/remove", { credentialId: fill(1) })).body.error).toBe("not_linked");
        } finally {
            await crane.stop();
        }
    }, TEST_TIMEOUT_MS);
});
