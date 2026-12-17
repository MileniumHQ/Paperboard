// Paired daemons linking to Paperboard Cloud together, through the local
// /cloud/* routes the desktop uses, against a Cloud that may lie. The trust
// rules themselves are in cloudTrust.test.ts; the relay and MCP in relay*.test.ts.
import "testkit/setup";
import { startCrane, type CraneProcess } from "testkit/crane";
import { dataDir } from "testkit/fs";
import { pairCranes } from "testkit/pairing";
import { expectTrustUnchanged, installPasskeys, lies, lyingCloud, VirtualPasskey, type CloudRoute } from "testkit/lyingCloud";
import { waitFor, TEST_TIMEOUT_MS } from "testkit/wait";
import { describe, expect, test } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { approveDevice, type McpGrant, passkeyAssert, readApprovalFragment, relyingPartyOf, untrusted } from "@mileniumhq/paperapi/cloud/trust";
import type { ServerWebSocket } from "bun";
import { base64UrlEncode } from "@mileniumhq/paperapi/cloud";
import { CLOUD_TRUST_FILE } from "../src/cloud/trustStore";
import { readTlsCert } from "../src/security/tlsIdentity";

// paired computers hand the link on as it changes, not on their minute-long rounds
const AT_ONCE = { timeoutMs: 15_000 };
const fill = (byte: number) => base64UrlEncode(new Uint8Array(32).fill(byte));

interface Status {
    linked: boolean;
    computerId: string;
    meshId: string | null;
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

type Listed = { computers: Array<{ computerId: string; meshId: string; cert?: { issuer: string } }>; removed: string[] };

/**
 * A Cloud that keeps what each computer lists under each mesh id and the
 * facts each leaves there, takes listings off as computers leave, and carries
 * the approval page's answer back to the desktop.
 */
function meshCloud() {
    /** the computers that took their listing off, in order */
    const left: string[] = [];
    const listings = new Map<string, Listed[]>();
    // the latest sealed facts of each computer, by mesh id
    const facts = new Map<string, Map<string, unknown>>();
    const factsOf = (meshId: string) => facts.get(meshId) ?? facts.set(meshId, new Map()).get(meshId)!;
    let answer: unknown = null;
    const byPattern: Array<[RegExp, (match: RegExpExecArray) => CloudRoute]> = [
        [/^DELETE \/v1\/computers\/([^/]+)$/, (m) => () => {
            left.push(decodeURIComponent(m[1]!));
            return { ok: true };
        }],
        [/^POST \/v1\/meshes\/([^/]+)\/computers$/, (m) => (body) => {
            const meshId = decodeURIComponent(m[1]!);
            listings.set(meshId, [...(listings.get(meshId) ?? []), body as Listed]);
            return { computers: {}, refused: [] };
        }],
        [/^PUT \/v1\/mesh\/([^/]+)\/facts$/, (m) => (body) => {
            factsOf(decodeURIComponent(m[1]!)).set((body as { computerId: string }).computerId, body);
            return { ok: true };
        }],
        [/^GET \/v1\/mesh\/([^/]+)\/facts$/, (m) => () => ({ envelopes: [...factsOf(decodeURIComponent(m[1]!)).values()] })],
        [/^GET \/v1\/auth\/device\/poll$/, () => () => ({ status: "approved", sessionToken: fill(9), sessionId: "s1", linkAnswer: answer })],
    ];
    const routes = new Proxy<Record<string, CloudRoute>>({}, {
        get(_, route: string) {
            for (const [pattern, handler] of byPattern) {
                const match = pattern.exec(route);
                if (match) return handler(match);
            }
            return undefined;
        },
    });
    const cloud = lyingCloud(routes);
    return {
        cloud,
        listings,
        left,
        /** the desktop's sign-in: the daemon starts, the owner touches on the page, the daemon finishes */
        /** links through `cloudOrigin`, which the relay then connects to */
        async link(crane: CraneProcess, passkey: VirtualPasskey, accountId = "home", cloudOrigin = cloud.url) {
            const app = cloud.url;
            const start = await cloudRoute<{ fragment: string; secretHash: string; membersDigest: string }>(crane, "link/start", { cloudOrigin, appOrigin: app });
            const approvalId = fill(4);
            const nonce = fill(5);
            const undo = installPasskeys([passkey], app);
            try {
                const part = await approveDevice({
                    approval: await readApprovalFragment(start.body.fragment),
                    approvalId,
                    info: { approvalId, nonce, secretHash: start.body.secretHash, membersDigest: start.body.membersDigest },
                    passkeys: untrusted([{ credentialId: passkey.credentialId, publicKeyCose: passkey.publicKeyCose }]),
                    rp: relyingPartyOf(app),
                });
                answer = { approvalId, nonce, credentialId: part.link!.credentialId, publicKeyCose: part.link!.publicKeyCose, assertion: part.assertion, proof: part.link!.proof };
            } finally {
                undo();
            }
            const poll = (await (await fetch(`${cloud.url}/v1/auth/device/poll`, { redirect: "error" })).json()) as { linkAnswer?: unknown };
            return cloudRoute<{ meshId: string; listing: { computerId: string; meshId: string } }>(crane, "link/finish", { answer: poll.linkAnswer, accountId });
        },
    };
}

/**
 * Cloud's front door: relay sockets end here, every other request goes on to
 * `cloudUrl`. While `registered` is false it refuses relays, as Cloud does
 * before the desktop lists the computer under the owner's account.
 */
function relayFront(cloudUrl: string) {
    const sockets = new Map<string, ServerWebSocket<{ computerId: string }>>();
    const heard: Array<{ computerId: string; frame: Record<string, unknown> }> = [];
    const state = { registered: true, refused: 0 };
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req, srv) {
            const url = new URL(req.url);
            const relay = /^\/v1\/relay\/daemon\/([^/]+)$/.exec(url.pathname);
            if (relay) {
                if (!state.registered) {
                    state.refused++;
                    return Response.json({ error: "invalid_daemon_token" }, { status: 401 });
                }
                if (srv.upgrade(req, { data: { computerId: decodeURIComponent(relay[1]!) } })) return undefined;
                return new Response("expected a WebSocket", { status: 400 });
            }
            const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
            return fetch(`${cloudUrl}${url.pathname}${url.search}`, { method: req.method, headers: req.headers, body, redirect: "manual" });
        },
        websocket: {
            data: {} as { computerId: string },
            open: (ws) => void sockets.set(ws.data.computerId, ws),
            message: (ws, raw) => void heard.push({ computerId: ws.data.computerId, frame: JSON.parse(String(raw)) as Record<string, unknown> }),
            close: (ws) => {
                if (sockets.get(ws.data.computerId) === ws) sockets.delete(ws.data.computerId);
            },
        },
    });
    return {
        url: `http://127.0.0.1:${server.port}`,
        state,
        sockets,
        heard,
        close: () => server.stop(true),
    };
}

/** one MCP tools/call over the host credential's own /mcp */
async function ownerMcp(crane: CraneProcess, name: string, args: Record<string, unknown>) {
    const res = await fetch(`${crane.httpUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${crane.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return ((await res.json()) as { result: { content: Array<{ text: string }>; isError: boolean } }).result;
}

describe("Linking paired computers", () => {
    test("one link links every paired computer; Cloud's refusals change nothing; removing a computer and unlinking reach them all", async () => {
        const fake = meshCloud();
        const front = relayFront(fake.cloud.url);
        const cranes: CraneProcess[] = [];
        try {
            for (let i = 0; i < 3; i++) cranes.push(await startCrane({ dataDir: dataDir(), host: "0.0.0.0" }));
            const [a, b, c] = cranes as [CraneProcess, CraneProcess, CraneProcess];
            await pairCranes(a, b);
            await pairCranes(a, c);
            const owner = await VirtualPasskey.create("ES256", new URL(fake.cloud.url).hostname);

            const finished = await fake.link(b, owner, "home", front.url);
            expect(finished.status).toBe(200);
            const meshId = finished.body.meshId;
            expect(finished.body.listing.computerId).toBe((await statusOf(b)).computerId);
            await waitFor("every paired computer to be linked", async () => {
                const all = await Promise.all(cranes.map(statusOf));
                return all.every((s) => s.linked && s.meshId === meshId && s.controllers[0]?.credentialId === owner.credentialId);
            }, AT_ONCE);
            const ids = await Promise.all(cranes.map(async (crane) => (await statusOf(crane)).computerId));
            await waitFor("Cloud to list all three", () => fake.listings.get(meshId)?.some((l) => l.computers.length === 3), AT_ONCE);
            const full = fake.listings.get(meshId)!.find((l) => l.computers.length === 3)!;
            expect(full.computers.map((x) => x.computerId).sort()).toEqual([...ids].sort());
            // each computer lists the others with its own certificate for them
            expect(full.computers.filter((x) => x.cert).length).toBe(2);

            // Cloud refusing the listing isn't an unlink
            fake.cloud.lie(`POST /v1/meshes/${meshId}/computers`, lies.status(401, { error: "invalid_daemon_token" }), 4);
            expect(await expectTrustUnchanged(() => statusOf(a), async () => {
                const rpc = await a.rpc();
                await rpc.ok("peer:rename", { name: "Desk" });
                await rpc.close();
                await waitFor("the refused listing", () => fake.cloud.requests.filter((r) => r.route.endsWith("/computers")).length > 1, AT_ONCE);
            })).toBeNull();

            // removing c: the two that stay keep the link as it was; c, taken out, is unlinked and takes its listing off Cloud
            const rpc = await a.rpc();
            await rpc.ok("peer:remove", { cert: readTlsCert(path.join(c.dataDir, "local"))! });
            await rpc.close();
            await waitFor("a and b to stay linked, and c to leave", async () => {
                const [sa, sb, sc] = await Promise.all(cranes.map(statusOf));
                return sa!.linked && sb!.linked && sa!.meshId === meshId && sb!.meshId === meshId && !sc!.linked;
            }, AT_ONCE);
            await waitFor("c to leave Cloud", () => fake.left.includes(ids[2]!), AT_ONCE);
            await waitFor("Cloud to take c off", () => fake.listings.get(meshId)!.some((l) => l.removed.includes(ids[2]!)), AT_ONCE);

            // unlinking on either unlinks both, and each takes only its own listing off
            const before = fake.cloud.requests.length;
            const unlinked = await cloudRoute<{ ok: boolean; cloud: { ok: boolean } }>(b, "unlink", {});
            expect(unlinked.body).toEqual({ ok: true, cloud: { ok: true } });
            await waitFor("both to unlink and leave Cloud", async () => (await Promise.all([a, b].map(statusOf))).every((s) => !s.linked) && fake.left.includes(ids[0]!), AT_ONCE);
            expect(fake.left.filter((id) => id !== ids[2]).sort()).toEqual([ids[0]!, ids[1]!].sort());
            // the unlink is left for computers that meet only through Cloud, before b's listing comes off
            const after = fake.cloud.requests.slice(before);
            const pushed = after.findIndex((r) => r.route === `PUT /v1/mesh/${meshId}/facts` && (r.body as { computerId?: string }).computerId === ids[1]);
            expect(pushed).toBeGreaterThanOrEqual(0);
            expect(pushed).toBeLessThan(after.findIndex((r) => r.route === `DELETE /v1/computers/${ids[1]}`));
        } finally {
            for (const crane of cranes) await crane.stop();
            await front.close();
            await fake.cloud.close();
        }
    }, TEST_TIMEOUT_MS * 2);

    test("a computer that was off when a passkey was removed hears it through Cloud alone", async () => {
        const fake = meshCloud();
        const front = relayFront(fake.cloud.url);
        const cranes: CraneProcess[] = [];
        try {
            for (let i = 0; i < 2; i++) cranes.push(await startCrane({ dataDir: dataDir(), host: "0.0.0.0" }));
            const [a, b] = cranes as [CraneProcess, CraneProcess];
            await pairCranes(a, b);
            const app = new URL(fake.cloud.url).hostname;
            const owner = await VirtualPasskey.create("ES256", app);
            const laptop = await VirtualPasskey.create("Ed25519", app);
            await fake.link(a, owner, "home", front.url);
            await fake.link(a, laptop, "home", front.url);
            await waitFor("both to trust both passkeys", async () => (await Promise.all(cranes.map(statusOf))).every((s) => s.controllers.length === 2), AT_ONCE);
            const meshId = (await statusOf(a)).meshId!;
            const idB = (await statusOf(b)).computerId;
            await waitFor("Cloud to list b", () => fake.listings.get(meshId)?.some((l) => l.computers.some((x) => x.computerId === idB)), AT_ONCE);

            // b is off while the laptop's passkey is removed on a; then a is off, and b meets it only through Cloud
            await b.stop();
            const idA = (await statusOf(a)).computerId;
            const before = fake.cloud.requests.length;
            expect(await cloudRoute(a, "passkeys/remove", { credentialId: laptop.credentialId })).toEqual({ status: 200, body: { ok: true } });
            await waitFor("a to leave the removal with Cloud", () => fake.cloud.requests.slice(before).some((r) => r.route === `PUT /v1/mesh/${meshId}/facts` && (r.body as { computerId?: string }).computerId === idA), AT_ONCE);
            await a.stop();
            const back = await startCrane({ dataDir: b.dataDir, host: "0.0.0.0" });
            cranes.push(back);
            await waitFor("b to hear the removal", async () => {
                const s = await statusOf(back);
                return s.linked && s.controllers.length === 1 && s.controllers[0]!.credentialId === owner.credentialId;
            }, AT_ONCE);
        } finally {
            for (const crane of cranes) await crane.stop();
            await front.close();
            await fake.cloud.close();
        }
    }, TEST_TIMEOUT_MS * 2);

    test("a Cloud MCP grant for one computer runs after linking, and never reaches a paired one", async () => {
        const fake = meshCloud();
        const front = relayFront(fake.cloud.url);
        const cranes: CraneProcess[] = [];
        try {
            for (let i = 0; i < 2; i++) cranes.push(await startCrane({ dataDir: dataDir(), host: "0.0.0.0" }));
            const [a, b] = cranes as [CraneProcess, CraneProcess];
            await pairCranes(a, b);

            // the owner's own MCP on a reaches b, by the id a lists it under
            const overview = (await ownerMcp(a, "search_blocks", {})).content[0]!.text;
            const bId = /\(id ([^,)]+)\)/.exec(overview.slice(overview.indexOf("Computers:")))?.[1];
            expect(bId).toBeTruthy();
            expect((await ownerMcp(a, "search_blocks", { computer: bId })).isError).toBe(false);

            const owner = await VirtualPasskey.create("ES256", new URL(fake.cloud.url).hostname);
            const finished = await fake.link(a, owner, "home", front.url);
            expect(finished.status).toBe(200);
            const { computerId } = await statusOf(a);
            const socket = await waitFor("a's relay to connect after linking", () => front.sockets.get(computerId), AT_ONCE);

            const grant: McpGrant = { grantId: fill(7), computerId, clientName: "Agent", scopes: ["discover"], expiresAt: Date.now() + 10 * 60_000 };
            const undo = installPasskeys([owner], fake.cloud.url);
            let assertion;
            try {
                assertion = await passkeyAssert({ kind: "mcp_grant", grant }, { rpId: relyingPartyOf(fake.cloud.url).rpId, allow: [owner.credentialId] });
            } finally {
                undo();
            }
            const call = async (id: string, args: Record<string, unknown>) => {
                socket.send(JSON.stringify({
                    kind: "mcp_request",
                    id,
                    grant: { grant, credentialId: owner.credentialId, assertion },
                    payload: { jsonrpc: "2.0", id, method: "tools/call", params: { name: "search_blocks", arguments: args } },
                }));
                const answer = await waitFor(`the MCP answer to ${id}`, () => front.heard.find((h) => h.frame.kind === "mcp_response" && h.frame.id === id), AT_ONCE);
                return (answer.frame.payload as { result: { content: Array<{ text: string }>; isError: boolean } }).result;
            };

            // the grant's session lists and reaches only a
            const here = await call(fill(10), {});
            expect(here.isError).toBe(false);
            expect(here.content[0]!.text).not.toContain(bId!);
            const there = await call(fill(11), { computer: bId });
            expect(there.isError).toBe(true);
            expect(there.content[0]!.text).toContain(`There's no computer "${bId}"`);
        } finally {
            for (const crane of cranes) await crane.stop();
            await front.close();
            await fake.cloud.close();
        }
    }, TEST_TIMEOUT_MS * 2);

    test("the computers are listed only once Cloud takes this computer's relay", async () => {
        const fake = meshCloud();
        const front = relayFront(fake.cloud.url);
        front.state.registered = false;
        const crane = await startCrane({ dataDir: dataDir(), host: "0.0.0.0" });
        try {
            const owner = await VirtualPasskey.create("ES256", new URL(fake.cloud.url).hostname);
            expect(await fake.link(crane, owner, "home", front.url)).toMatchObject({ status: 200 });
            const { computerId } = await statusOf(crane);
            const meshId = (await statusOf(crane)).meshId!;
            await waitFor("Cloud to refuse the relay twice", () => front.state.refused >= 2, AT_ONCE);
            expect(fake.cloud.requests.filter((r) => r.route.endsWith("/computers"))).toEqual([]);

            // the desktop lists the computer: the relay connects, and the computers are listed
            front.state.registered = true;
            await waitFor("Cloud to list them", () => fake.listings.get(meshId)?.some((l) => l.computers.some((c) => c.computerId === computerId)), AT_ONCE);
        } finally {
            await crane.stop();
            await front.close();
            await fake.cloud.close();
        }
    }, TEST_TIMEOUT_MS);

    test("a trust file that won't read keeps Cloud off: every route answers why, and the file stays as it was", async () => {
        const dir = dataDir();
        const file = path.join(dir, "local", CLOUD_TRUST_FILE);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "{\"version\": 3, \"identi");
        const crane = await startCrane({ dataDir: dir });
        try {
            for (const [route, body] of [["status"], ["link/start", { cloudOrigin: "https://cloud.paperboard.test", appOrigin: "https://app.paperboard.test" }], ["grants/revoke", { grantId: fill(12) }]] as const) {
                expect(await cloudRoute(crane, route, body)).toEqual({ status: 400, body: { error: "trust_unreadable", message: expect.stringContaining(CLOUD_TRUST_FILE) } });
            }
        } finally {
            await crane.stop();
        }
        expect(fs.readFileSync(file, "utf8")).toBe("{\"version\": 3, \"identi");
    }, TEST_TIMEOUT_MS);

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
