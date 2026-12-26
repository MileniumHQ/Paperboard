// Paperboard Cloud and a browser that comes through it, for the tests of `cloud`. The browser's side,
// the approval page and every check are the code that Cloud's own site has. It's told what to do, and
// which lies to tell, one JSON line at a time.
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import {
    approveDevice, passkeyAssert, readApprovalFragment, readListings, relyingPartyOf, type RememberedPass, startSession, untrusted, verifyEndorsement,
    type Member, type Session, Verified, type VerifiedComputer,
} from "../../../packages/paperapi/src/cloud/trust";
import { base64UrlEncode, sha256 } from "../../../packages/paperapi/src/cloud";
import { accountState } from "../../../target/v0.5/apps/paperboard/src/shared/cloudAnswer";
import { installPasskeys, VirtualPasskey } from "../../../packages/paperapi/test/lyingCloud";

type Json = Record<string, any>;
interface Computer {
    listing: Json;
    socket?: { send: (text: string) => unknown; close: () => void };
}

const randomId = () => base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (text: string) => base64UrlEncode(await sha256(new TextEncoder().encode(text)));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const computers = new Map<string, Computer>();
const approvals = new Map<string, Json>();
const envelopes = new Map<string, Json>();
const endorsements: Json[] = [];
const requests: string[] = [];
/** what's answered to a route in place of the truth */
const lies = new Map<string, { status: number; body: unknown }>();
/** who waits for what a computer says to a browser, or to an app */
const browsers = new Map<string, (message: Json) => void>();
const apps = new Map<string, (payload: unknown) => void>();
const session = { id: "session-1", token: randomId() };

/** the account, as it's read and changed */
const DAY = 86_400_000;
const started = Date.now();
const account: Json = {
    account: { id: "account-1", email: "someone@example.com", emailVerified: true, createdAt: started - 90 * DAY },
    sessions: [
        { id: session.id, kind: "desktop", name: "This one", current: true },
        { id: "session-2", kind: "browser", name: "Chrome on a laptop", current: false },
        { id: "session-3", kind: "mobile", name: "Phone", current: false },
    ].map((own) => ({ ...own, passkeyId: null, createdAt: started - 9 * DAY, lastSeenAt: started - 3 * 3_600_000, expiresAt: started + 30 * DAY })),
    canManagePasskeys: false, canChangeEmail: false,
    subscription: {
        planId: null, status: "none", revision: 1, currentPeriodEnd: null, cancelAtPeriodEnd: false, pendingPlanId: null, billingIssue: null,
        hasPaymentMethod: false, paymentSummary: null,
    },
    billingHistory: [], endorsements: [], unlocks: [], mcpGrants: [],
    plans: [
        { id: "starter", priceCents: 300, domainLimit: 1, storageGb: 0, features: ["remote_access", "mesh_sync", "mcp_access"] },
        { id: "plus", priceCents: 800, domainLimit: 3, storageGb: 100, features: ["remote_access", "mesh_sync", "mcp_access", "http_tunnels_3", "backup_storage_100gb"] },
        { id: "pro", priceCents: 2000, domainLimit: 10, storageGb: 500, features: ["remote_access", "mesh_sync", "mcp_access", "http_tunnels_10", "full_tunnels", "backup_storage_500gb", "higher_bandwidth"] },
    ].map((plan) => ({ ...plan, currency: "USD", interval: "month" })),
};

/** All of it, once it's what v0.5 takes from Cloud. */
function state(): Json {
    const own = [passkey, stranger].map(({ credentialId, publicKeyCose }, place) => ({
        id: credentialId, name: place ? "Security key" : "Phone", algorithm: !place && process.argv[2] === "Ed25519" ? -8 : -7, publicKeyCose, createdAt: started - 80 * DAY,
        lastUsedAt: place ? null : started - 2 * DAY, transports: place ? ["usb"] : ["internal"], backedUp: !place,
    }));
    const listed = [...computers.values()].map(({ listing, socket }) => ({
        id: listing.computerId, computerId: listing.computerId, name: listing.name, os: listing.os, arch: listing.arch, daemonVersion: listing.daemonVersion,
        online: !!socket, lastSeenAt: started - DAY, linkedAt: started - DAY, identityPublicKey: listing.identityPublicKey, controllerCount: 1,
        linkId: listing.linkId, meshId: listing.meshId, certs: [],
    }));
    const all = { ...account, session: account.sessions[0], passkeys: own, computers: listed };
    accountState(untrusted(clone(all)) as never);
    return all;
}

/** What someone changes in it, as Cloud's own site would show it then. */
function change(route: string, body: Json | null): Response {
    const plan = account.subscription;
    const paid = (kind: string, more: Json = {}) => account.billingHistory.push({ id: `event-${account.billingHistory.length}`, kind, createdAt: Date.now(), ...more });
    if (route.startsWith("POST /v1/billing/") && body?.revision !== undefined && body.revision !== plan.revision) return refused(409, "stale_revision");
    const device = /^(PATCH|DELETE) \/v1\/account\/sessions\/(.+)$/.exec(route);
    if (route === "GET /v1/account") return json(state());
    if (route === "POST /v1/billing/payment-portal") return json({ url: `${origin}/billing/payment-method` });
    if (route === "POST /v1/billing/quote") {
        const price = (id: string | null) => account.plans.find((own: Json) => own.id === id)?.priceCents ?? 0;
        const [recurringCents, now] = [price(body!.planId), price(plan.planId)];
        return json({ targetPlanId: body!.planId, currentPlanId: plan.planId, revision: plan.revision, immediateChargeCents: Math.max(0, Math.round((recurringCents - now) / 2)), recurringCents, currency: "USD", effectiveAt: recurringCents < now ? "period_end" : "now", reEnablesRenewal: false });
    }
    if (route === "POST /v1/billing/subscribe") {
        // a first plan is theirs once someone was on the page to pay on
        if (!plan.planId && !body!.paid) return json({ state: state(), pay: `${origin}/billing/payment-method?plan=${body!.planId}` });
        paid(plan.planId ? "plan_changed" : "subscribed", { planId: body!.planId, ...(plan.planId && { previousPlanId: plan.planId }) });
        const amountCents = account.plans.find((own: Json) => own.id === body!.planId).priceCents;
        paid("payment_succeeded", { amountCents, currency: "USD", receiptUrl: `${origin}/billing/receipts/r_${plan.revision}` });
        const paymentSummary = { brand: "Visa", last4: "4242" };
        Object.assign(plan, { planId: body!.planId, status: "active", currentPeriodEnd: started + 30 * DAY, cancelAtPeriodEnd: false, hasPaymentMethod: true, paymentSummary });
    } else if (route === "POST /v1/billing/cancel" || route === "POST /v1/billing/resume") {
        plan.cancelAtPeriodEnd = route.endsWith("cancel");
        paid(plan.cancelAtPeriodEnd ? "renewal_cancelled" : "renewal_resumed");
    } else if (device) {
        const own = account.sessions.find((one: Json) => one.id === device[2]);
        if (!own) return refused(404, "not_found");
        if (device[1] === "PATCH") own.name = body!.name;
        else account.sessions.splice(account.sessions.indexOf(own), 1);
        return json({ state: state() });
    } else return refused(404, "not_found");
    plan.revision++;
    return json({ state: state() });
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refused = (status: number, error: string) => json({ error, message: "no" }, status);

async function computerOf(request: Request): Promise<Computer | undefined> {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const wanted = await hash(token);
    return [...computers.values()].find((computer) => computer.listing.daemonTokenHash === wanted);
}

async function answer(request: Request, path: string): Promise<Response> {
    const route = `${request.method} ${path}`;
    const body = ["POST", "PUT", "PATCH"].includes(request.method) ? ((await request.json().catch(() => null)) as Json) : null;
    if (route === "POST /v1/auth/device/start") {
        const approvalId = randomId();
        approvals.set(approvalId, { ...body, approvalId, pollToken: randomId(), nonce: randomId(), status: "pending" });
        return json({ approvalId, pollToken: approvals.get(approvalId)!.pollToken, expiresAt: Date.now() + 600_000 });
    }
    if (route === "GET /v1/auth/device/poll") {
        const approval = approvals.get(new URL(request.url).searchParams.get("approvalId")!)!;
        if (request.headers.get("x-poll-token") !== approval.pollToken) return refused(403, "invalid_poll_token");
        if (approval.status !== "approved") return json({ status: approval.status });
        return json({ status: "approved", sessionToken: session.token, sessionId: session.id, expiresAt: Date.now() + 86_400_000, linkAnswer: approval.answer });
    }
    if (path.startsWith("/v1/account") || path.startsWith("/v1/billing/") || path === "/v1/auth/logout" || path === "/v1/computers/link") {
        if (request.headers.get("authorization") !== `Bearer ${session.token}`) return refused(401, "unauthenticated");
        if (path === "/v1/auth/logout") return json({ ok: true });
        if (path !== "/v1/computers/link") return change(route, body);
        const { endorsement, ...listing } = body!;
        await verifyEndorsement({ endorsement: untrusted(endorsement), publicKeyCose: passkey.publicKeyCose, rp });
        endorsements.push(endorsement);
        computers.set(listing.computerId, { listing: { ...listing, certs: [] } });
        return json({ computerId: listing.computerId, linkId: listing.linkId, meshId: listing.meshId });
    }
    const computer = await computerOf(request);
    if (!computer) return refused(401, "invalid_daemon_token");
    if (/^POST \/v1\/meshes\/[^/]+\/computers$/.test(route)) {
        for (const { cert, ...listing } of body!.computers) {
            const known = computers.get(listing.computerId);
            const certs = [...(known?.listing.certs ?? []).filter((own: Json) => own.issuer !== cert?.issuer), ...(cert ? [cert] : [])];
            computers.set(listing.computerId, { ...known, listing: { ...listing, certs } });
        }
        for (const id of body!.removed) computers.delete(id);
        return json({ computers: [], refused: [] });
    }
    if (/^PUT \/v1\/mesh\/[^/]+\/facts$/.test(route)) {
        const known = envelopes.get(body!.computerId);
        if (known && known.version >= body!.version) return refused(409, "stale_version");
        envelopes.set(body!.computerId, body!);
        return json({ ok: true, version: body!.version });
    }
    if (/^GET \/v1\/mesh\/[^/]+\/facts$/.test(route)) return json({ envelopes: [...envelopes.values()] });
    if (route === `DELETE /v1/computers/${computer.listing.computerId}`) {
        computers.delete(computer.listing.computerId);
        computer.socket?.close();
        return json({ ok: true });
    }
    return refused(404, "not_found");
}

const server = Bun.serve<{ id: string }>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
        const path = new URL(request.url).pathname;
        requests.push(`${request.method} ${path}`);
        const lie = [...lies].find(([route]) => new RegExp(route).test(`${request.method} ${path}`));
        if (lie) return json(lie[1].body, lie[1].status);
        if (path === "/billing/payment-method") {
            const planId = new URL(request.url).searchParams.get("plan");
            return planId ? change("POST /v1/billing/subscribe", { planId, paid: true }) : json({});
        }
        const relay = /^\/v1\/relay\/daemon\/(.+)$/.exec(path);
        if (!relay) return answer(request, path);
        const computer = await computerOf(request);
        if (computer?.listing.computerId !== relay[1]) return refused(401, "invalid_daemon_token");
        if (server.upgrade(request, { data: { id: relay[1]! } })) return undefined;
        return refused(400, "invalid_request");
    },
    websocket: {
        open(socket) {
            const computer = computers.get(socket.data.id);
            if (computer) computer.socket = socket;
        },
        message(_socket, text) {
            const { clientId, ...message } = JSON.parse(String(text)) as Json;
            if (message.kind === "mcp_response") apps.get(message.id)?.(message.payload);
            else if (clientId) browsers.get(clientId)?.(message);
            else heard.push(message);
        },
        close(socket) {
            const computer = computers.get(socket.data.id);
            if (computer?.socket === socket) delete computer.socket;
        },
    },
});

const origin = `http://localhost:${server.port}`;
const rp = relyingPartyOf(origin);
const passkey = await VirtualPasskey.create(process.argv[2] === "Ed25519" ? "Ed25519" : "ES256", rp.rpId);
const stranger = await VirtualPasskey.create("ES256", rp.rpId);
const passkeys = [passkey, stranger].map(({ credentialId, publicKeyCose }) => ({ credentialId, publicKeyCose }));
const heard: Json[] = [];
let kept: RememberedPass | null = null;
/** the computers that this browser came to trust */
let known: readonly Member[] = [];

async function relayTo(id: string): Promise<(message: Json) => void> {
    for (let tries = 0; !computers.get(id)?.socket; tries++) {
        if (tries > 1000) throw new Error("the computer isn't there");
        await Bun.sleep(10);
    }
    return (message) => computers.get(id)?.socket?.send(JSON.stringify(message));
}

/** A browser opens a computer, and has what's said both ways on a port of its own. */
async function open({ computer, how, late, twice, wrong }: Json): Promise<Json> {
    const say = await relayTo(computer);
    const clientId = randomId();
    const said: Json[] = [];
    let wake = () => {};
    browsers.set(clientId, (message) => (said.push(message), wake()));
    const next = async () => {
        while (said.length === 0) await new Promise<void>((resolve) => (wake = resolve));
        const message = said.shift()!;
        if (message.type === "session:refused") throw new Error(message.code);
        return message;
    };
    const { hello, pending } = await startSession(computer);
    say({ ...hello, clientId });
    const daemonHello = await next();
    const listed = { ...clone(computers.get(computer)!.listing) };
    const { computerId, meshId, identityPublicKey, name, os, arch, certs } = listed;
    const [listing] = await readListings(untrusted([{ computerId, meshId, identityPublicKey, name, os, arch, certs, online: true }]));
    let toBrowser: (bytes: Uint8Array) => void = () => {};
    let frames = 0;
    const undo = installPasskeys([wrong ? stranger : passkey], origin);
    // it's asked for any passkey, as one that Cloud chose would be
    if (wrong) daemonHello.controllerIds = [stranger.credentialId];
    const unlock = how === "pass" ? { pass: kept! } : { touch: { passkeys: untrusted(passkeys), endorsements: untrusted(endorsements), unlocks: untrusted([]), rp } };
    let opened: { session: Session; computer: VerifiedComputer; remember: () => RememberedPass | null };
    try {
        opened = await pending.finish({
            daemonHello: untrusted(daemonHello), listing: listing!, known, unlock, now: Date.now(),
            dispatch: (body) => toBrowser(body as Uint8Array),
            transmit: (message) => {
                if (late && message.type === "session:auth") setTimeout(() => say({ ...message, clientId }), late);
                else say({ ...message, clientId });
                // Cloud says something again
                if (twice && message.type === "session:frame" && ++frames === twice) say({ ...message, clientId });
            },
        });
    } finally {
        undo();
    }
    const { session, computer: verified, remember } = opened;
    known = Verified.expect(verified, "computer").members;
    await session.receive(untrusted(await next()), Date.now());
    if (how !== "pass") kept = remember();
    const server = createServer((socket) => {
        toBrowser = (bytes) => socket.write(bytes);
        for (const bytes of waiting) toBrowser(bytes);
        socket.on("data", (bytes) => void session.send(new Uint8Array(bytes)));
        socket.on("close", () => say({ type: "relay:client_left", clientId }));
        void (async () => {
            for (;;) await session.receive(untrusted(await next()), Date.now());
        })().catch(() => socket.destroy());
    });
    const waiting: Uint8Array[] = [];
    toBrowser = (bytes) => waiting.push(bytes);
    const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
    return { port, clientId };
}

const does: Record<string, (told: Json) => unknown> = {
    origin: () => origin,
    session: () => session,
    /** the page that asks for the touch */
    approve: async ({ address, deny }) => {
        const page = new URL(address);
        const approval = approvals.get(page.searchParams.get("approvalId")!)!;
        if (deny) return void (approval.status = "denied");
        const { approvalId, nonce, secretHash, membersDigest: digest } = approval as { approvalId: string; nonce: string; secretHash: string; membersDigest: string };
        const secret = await readApprovalFragment(page.hash);
        const undo = installPasskeys([passkey], origin);
        try {
            const { assertion, link } = await approveDevice({ approval: secret, approvalId, info: { approvalId, nonce, secretHash, membersDigest: digest }, passkeys: untrusted(passkeys), rp });
            Object.assign(approval, { status: "approved", answer: { approvalId, nonce, ...link, assertion } });
        } finally {
            undo();
        }
        return secret.userCode;
    },
    /** what Cloud passes on as the answer isn't what the page said */
    swap: ({ field, value }) => {
        for (const approval of approvals.values()) if (approval.answer) approval.answer[field] = value ?? stranger[field as "credentialId"];
    },
    computers: () => [...computers.values()].map(({ listing, socket }) => ({ ...listing, online: !!socket })),
    open,
    /** Cloud says this to a computer, and passes on what it says back */
    say: async ({ computer, message }) => void (await relayTo(computer))(message),
    heard: () => heard.splice(0),
    drop: ({ computer }) => computers.get(computer)?.socket?.close(),
    lie: ({ route, status, body }) => void lies.set(route, { status, body }),
    honest: () => lies.clear(),
    requests: () => requests.splice(0),
    envelopes: () => [...envelopes.values()],
    leave: ({ envelope }) => void envelopes.set(randomId(), envelope),
    grant: async ({ computer, scopes, until, wrong }) => {
        const own = wrong ? stranger : passkey;
        const grant = { grantId: randomId(), computerId: computer, clientName: "An AI", scopes, expiresAt: until ?? Date.now() + 3_600_000 };
        const undo = installPasskeys([own], origin);
        try {
            const assertion = await passkeyAssert({ kind: "mcp_grant", grant }, { rpId: rp.rpId, allow: [own.credentialId] });
            return { grant, credentialId: own.credentialId, assertion };
        } finally {
            undo();
        }
    },
    mcp: async ({ computer, grant, payload }) => {
        const say = await relayTo(computer);
        const id = randomId();
        const answered = new Promise((resolve) => apps.set(id, resolve));
        say({ kind: "mcp_request", id, grant, payload });
        return answered;
    },
};

for await (const line of createInterface({ input: process.stdin })) {
    const told = JSON.parse(line);
    void (async () => {
        let said;
        try {
            said = { ok: (await does[told.do]!(told)) ?? null };
        } catch (error) {
            said = { error: error instanceof Error ? error.message : String(error) };
        }
        process.stdout.write(`${JSON.stringify(said)}\n`);
    })();
}
process.exit();
