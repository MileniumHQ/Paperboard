// A Slack on loopback: the slice of its Web API and Socket Mode the panel's
// bots use, served by one Bun server. Slack's clients talk to it unmodified
// once their slackApiUrl points here (the panel's slack endpoint for the
// service); apps.connections.open hands out a WebSocket on the same server.
//
// Each app is an app-level token and a bot token Slack knows, with its bot
// user, workspace and the channels it's in. Every Web API call is recorded;
// the test sends Socket Mode envelopes and sees which were acknowledged.
import * as crypto from "node:crypto";

const ALLOWED = Symbol.for("paperboard.botcreator.test.ports");
const WAIT_MS = 20_000;

export interface FakeSlackApp {
    appId: string;
    appToken: string;
    botToken: string;
    botUserId: string;
    botId: string;
    name: string;
    team: string;
    teamId: string;
    /** the channels the bot is a member of */
    channels: { id: string; name: string }[];
}

export interface SlackCall {
    method: string;
    /** the token the call carried */
    token: string | null;
    body: Record<string, any>;
}

export interface FakeSlack {
    /** the Web API base, as the panel's slack endpoint names it: /api, without the slash Slack's clients add */
    api: string;
    calls: SlackCall[];
    /** what was posted to an interaction's response_url, by the interaction's id */
    responses: { id: string; body: any }[];
    /** a new app with its two tokens */
    addApp(options?: { name?: string; team?: string; channels?: { id: string; name: string }[] }): FakeSlackApp;
    /** sends a Socket Mode envelope on the app's live connection; its envelope id is given */
    send(app: FakeSlackApp, type: string, payload: Record<string, unknown>): string;
    /** resolves once the app acknowledged the envelope */
    acked(envelopeId: string): Promise<void>;
    /** resolves with the first call (made or still to come) that `match` accepts */
    call(match: (call: SlackCall) => boolean, what: string): Promise<SlackCall>;
    /** resolves once the app has a live Socket Mode connection */
    connected(app: FakeSlackApp): Promise<void>;
    /** the app's open Socket Mode connections now */
    sockets(app: FakeSlackApp): number;
    /** resolves once the app has no Socket Mode connection open */
    closed(app: FakeSlackApp): Promise<void>;
    /** closes the app's live connection as Slack would drop it */
    drop(app: FakeSlackApp): void;
    /** asks the app for a new connection, as Slack does every few hours; the client closes the old one */
    refresh(app: FakeSlackApp): void;
    /** resolves once the app has opened `count` connections in all, and only one is open */
    opened(app: FakeSlackApp, count: number): Promise<void>;
    /** a response_url for an interaction, on this server */
    responseUrl(id: string): string;
    stop(): void;
}

const parseJson = (value: string): unknown => {
    try {
        return JSON.parse(value);
    } catch {
        // quiet: text that only starts like JSON is text
        return value;
    }
};

const slackId = (prefix: string) => `${prefix}${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

export function startFakeSlack(): FakeSlack {
    const apps: FakeSlackApp[] = [];
    const calls: SlackCall[] = [];
    const responses: { id: string; body: any }[] = [];
    const acks = new Set<string>();
    const waiters = new Set<() => void>();
    const live = new Map<string, Set<Bun.ServerWebSocket<{ app: string }>>>();
    const openings = new Map<string, number>();
    let ts = 1_700_000_000;
    let port = 0;

    const wakeAll = () => {
        for (const wake of [...waiters]) wake();
    };
    const until = <T>(find: () => T | undefined, what: string, said: () => string): Promise<T> =>
        new Promise((resolve, reject) => {
            const wake = () => {
                const found = find();
                if (found === undefined) return;
                waiters.delete(wake);
                clearTimeout(timer);
                resolve(found);
            };
            const timer = setTimeout(() => {
                waiters.delete(wake);
                reject(new Error(`Timed out waiting for ${what}; ${said()}`));
            }, WAIT_MS);
            waiters.add(wake);
            wake();
        });

    async function readBody(req: Request): Promise<Record<string, any>> {
        const text = await req.text();
        if ((req.headers.get("content-type") ?? "").includes("application/json")) return text ? JSON.parse(text) : {};
        const body: Record<string, any> = {};
        for (const [key, value] of new URLSearchParams(text)) {
            // the client sends objects and lists as JSON in their field
            body[key] = /^[[{]/.test(value) ? parseJson(value) : value;
        }
        return body;
    }

    const ok = (result: Record<string, unknown>) => Response.json({ ok: true, ...result });
    const refuse = (error: string) => Response.json({ ok: false, error });
    const byBot = (token: string | null) => apps.find((a) => a.botToken === token);
    const nextTs = () => `${++ts}.000100`;

    function route(method: string, token: string | null, body: Record<string, any>): Response {
        if (method === "apps.connections.open") {
            const app = apps.find((a) => a.appToken === token);
            return app ? ok({ url: `ws://127.0.0.1:${port}/link?app=${app.appId}` }) : refuse("invalid_auth");
        }
        const app = byBot(token);
        if (!app) return refuse("invalid_auth");
        switch (method) {
            case "auth.test":
                return ok({ url: `https://${app.team.toLowerCase()}.slack.com/`, team: app.team, user: app.name.toLowerCase(), team_id: app.teamId, user_id: app.botUserId, bot_id: app.botId });
            case "bots.info":
                return body.bot === app.botId ? ok({ bot: { id: app.botId, app_id: app.appId, name: app.name, user_id: app.botUserId } }) : refuse("bot_not_found");
            case "users.info":
                return ok({
                    user: {
                        id: body.user,
                        name: body.user === app.botUserId ? app.name.toLowerCase() : "someone",
                        real_name: body.user === app.botUserId ? app.name : "Someone",
                        is_bot: body.user === app.botUserId,
                        profile: { display_name: body.user === app.botUserId ? app.name : "", image_72: `http://127.0.0.1:${port}/avatars/${body.user}_72.png` },
                    },
                });
            case "users.conversations":
                return ok({ channels: app.channels.map((c) => ({ id: c.id, name: c.name, is_member: true, is_channel: true })), response_metadata: { next_cursor: "" } });
            case "chat.postMessage":
                return ok({ channel: body.channel, ts: nextTs(), message: { text: body.text, user: app.botUserId } });
            case "views.open":
                return ok({ view: { id: slackId("V"), callback_id: body.view?.callback_id } });
        }
        // a method the fake doesn't serve fails the test, as a misspelled one would fail on Slack
        return refuse("unknown_method");
    }

    const server = Bun.serve<{ app: string }>({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req, srv) {
            const url = new URL(req.url);
            if (url.pathname === "/link") {
                const app = url.searchParams.get("app") ?? "";
                if (!apps.some((a) => a.appId === app)) return new Response("unknown app", { status: 404 });
                if (srv.upgrade(req, { data: { app } })) return undefined;
                return new Response("upgrade failed", { status: 400 });
            }
            const respond = /^\/respond\/(.+)$/.exec(url.pathname);
            if (respond) {
                responses.push({ id: respond[1]!, body: await req.json() });
                wakeAll();
                return Response.json({ ok: true });
            }
            const method = /^\/api\/([a-zA-Z.]+)$/.exec(url.pathname)?.[1];
            if (!method) return new Response("not found", { status: 404 });
            const auth = req.headers.get("authorization") ?? "";
            const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
            const body = await readBody(req);
            calls.push({ method, token, body });
            wakeAll();
            return route(method, token, body);
        },
        websocket: {
            open(ws) {
                const set = live.get(ws.data.app) ?? new Set();
                set.add(ws);
                live.set(ws.data.app, set);
                openings.set(ws.data.app, (openings.get(ws.data.app) ?? 0) + 1);
                ws.send(JSON.stringify({ type: "hello", num_connections: set.size, connection_info: { app_id: ws.data.app } }));
                wakeAll();
            },
            message(_ws, raw) {
                const packet = JSON.parse(String(raw));
                if (typeof packet?.envelope_id === "string") acks.add(packet.envelope_id);
                wakeAll();
            },
            close(ws) {
                live.get(ws.data.app)?.delete(ws);
                wakeAll();
            },
        },
    });
    port = server.port!;
    const allowed: Set<number> = (globalThis as any)[ALLOWED];
    if (!allowed) throw new Error("test/hermetic.ts is not preloaded");
    allowed.add(port);

    const socketOf = (app: FakeSlackApp) => {
        const socket = [...(live.get(app.appId) ?? [])].at(-1);
        if (!socket) throw new Error(`${app.name} has no live Socket Mode connection`);
        return socket;
    };

    return {
        api: `http://127.0.0.1:${port}/api`,
        calls,
        responses,
        addApp(options = {}) {
            const appId = slackId("A");
            const app: FakeSlackApp = {
                appId,
                appToken: `xapp-1-${appId}-${Date.now()}-${crypto.randomBytes(32).toString("hex")}`,
                botToken: `xoxb-${Date.now()}-${crypto.randomBytes(12).toString("hex")}`,
                botUserId: slackId("U"),
                botId: slackId("B"),
                name: options.name ?? "Slacker",
                team: options.team ?? "Paper Team",
                teamId: slackId("T"),
                channels: options.channels ?? [{ id: slackId("C"), name: "general" }],
            };
            apps.push(app);
            return app;
        },
        send(app, type, payload) {
            const envelopeId = crypto.randomUUID();
            socketOf(app).send(JSON.stringify({ envelope_id: envelopeId, type, payload, accepts_response_payload: false, retry_attempt: 0, retry_reason: "" }));
            return envelopeId;
        },
        acked: (envelopeId) => until(() => (acks.has(envelopeId) ? true : undefined), `envelope ${envelopeId} to be acknowledged`, () => `acknowledged: ${[...acks].join(", ")}`).then(() => undefined),
        call: (match, what) => until(() => calls.find(match), `Slack to receive ${what}`, () => `it received:\n${calls.map((c) => c.method).join("\n")}`),
        connected: (app) => until(() => ((live.get(app.appId)?.size ?? 0) > 0 ? true : undefined), `${app.name} to open Socket Mode`, () => "it has none").then(() => undefined),
        sockets: (app) => live.get(app.appId)?.size ?? 0,
        closed: (app) => until(() => ((live.get(app.appId)?.size ?? 0) === 0 ? true : undefined), `${app.name}'s Socket Mode to close`, () => `${live.get(app.appId)?.size} are open`).then(() => undefined),
        drop: (app) => socketOf(app).close(1011, "dropped"),
        refresh: (app) => socketOf(app).send(JSON.stringify({ type: "disconnect", reason: "refresh_requested", debug_info: { host: "fake" } })),
        opened: (app, count) =>
            until(
                () => ((openings.get(app.appId) ?? 0) >= count && live.get(app.appId)?.size === 1 ? true : undefined),
                `${app.name} to have opened ${count} connections`,
                () => `it opened ${openings.get(app.appId) ?? 0}, ${live.get(app.appId)?.size ?? 0} open now`,
            ).then(() => undefined),
        responseUrl: (id) => `http://127.0.0.1:${port}/respond/${id}`,
        stop() {
            allowed.delete(port);
            server.stop(true);
        },
    };
}
