// A Telegram Bot API on loopback: the slice of it the panel's bots use,
// served by one Bun server. grammY talks to it unmodified once its apiRoot
// points here (the panel's telegram endpoint for the service).
//
// Each bot is a token Telegram knows, with its id, username and profile
// photo. Every call is recorded, so a test asserts what reached Telegram;
// the test drives the bot's updates, which a long poll waiting for them
// gets at once, and can make another program "poll" the same token (409).
import * as crypto from "node:crypto";

const ALLOWED = Symbol.for("paperboard.botcreator.test.ports");
const WAIT_MS = 20_000;
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==", "base64");

export interface FakeTelegramBot {
    token: string;
    id: number;
    username: string;
    /** how getUpdates answers: as Telegram, or 409 as when another program polls the same token */
    polling: "ok" | "conflict";
    /** has a profile photo */
    photo: boolean;
}

export interface TelegramCall {
    method: string;
    /** the bot whose token made the call; null for a token Telegram doesn't know */
    bot: number | null;
    body: any;
}

export interface FakeTelegram {
    /** the Bot API root for grammY (apiRoot) */
    api: string;
    calls: TelegramCall[];
    /** a token Telegram accepts, for a new bot */
    addBot(options?: { username?: string; photo?: boolean }): FakeTelegramBot;
    /** queues an update for the bot; a poll waiting for one gets it at once. Its update_id is given */
    push(bot: FakeTelegramBot, update: Record<string, unknown>): number;
    /** resolves with the first call (made or still to come) that `match` accepts */
    call(match: (call: TelegramCall) => boolean, what: string): Promise<TelegramCall>;
    /** polls waiting on the bot now */
    waitingPolls(bot: FakeTelegramBot): number;
    /** resolves once `count` polls are waiting on the bot */
    polls(bot: FakeTelegramBot, count: number): Promise<void>;
    stop(): void;
}

interface Poller {
    bot: FakeTelegramBot;
    /** ends the poll: with its updates, or refused as another poll took over */
    wake: (conflict?: boolean) => void;
}

export function startFakeTelegram(): FakeTelegram {
    const bots = new Map<string, FakeTelegramBot>();
    const queues = new Map<number, { update_id: number }[]>();
    const nextId = new Map<number, number>();
    const pollers = new Set<Poller>();
    const calls: TelegramCall[] = [];
    const callWaiters = new Set<() => void>();
    const pollWaiters = new Set<() => void>();
    const pollsChanged = () => {
        for (const wake of [...pollWaiters]) wake();
    };
    let messageId = 100;

    const ok = (result: unknown) => Response.json({ ok: true, result });
    const refuse = (code: number, description: string) => Response.json({ ok: false, error_code: code, description }, { status: code });
    const userOf = (bot: FakeTelegramBot) => ({ id: bot.id, is_bot: true, first_name: bot.username, username: bot.username });

    async function readBody(req: Request): Promise<any> {
        const text = await req.text();
        return text ? JSON.parse(text) : {};
    }

    async function getUpdates(bot: FakeTelegramBot, body: any, signal: AbortSignal): Promise<Response> {
        if (bot.polling === "conflict") return refuse(409, "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running");
        // a second poll for one token ends the one waiting, as Telegram does
        for (const waiting of [...pollers]) if (waiting.bot.id === bot.id) waiting.wake(true);
        const queue = queues.get(bot.id) ?? [];
        const offset = Number(body.offset ?? 0);
        // asking past an update confirms it: Telegram forgets it; a negative
        // offset keeps that many of the newest, forgetting the rest
        if (offset > 0) queues.set(bot.id, queue.filter((u) => u.update_id >= offset));
        else if (offset < 0) queues.set(bot.id, queue.slice(offset));
        const take = () => (queues.get(bot.id) ?? []).slice(0, Number(body.limit ?? 100));
        const now = take();
        const timeout = Number(body.timeout ?? 0);
        if (now.length || timeout <= 0) return ok(now);
        let ended = false;
        await new Promise<void>((resolve) => {
            const poller: Poller = { bot, wake: (conflict) => done(conflict) };
            const timer = setTimeout(() => done(), timeout * 1000);
            const done = (conflict = false) => {
                ended ||= conflict;
                clearTimeout(timer);
                pollers.delete(poller);
                signal.removeEventListener("abort", onAbort);
                pollsChanged();
                resolve();
            };
            pollers.add(poller);
            pollsChanged();
            const onAbort = () => done();
            signal.addEventListener("abort", onAbort, { once: true });
        });
        if (ended) return refuse(409, "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running");
        return ok(take());
    }

    function sentMessage(bot: FakeTelegramBot, body: any, extra: Record<string, unknown> = {}) {
        const chat = Number(body.chat_id);
        return {
            message_id: ++messageId,
            date: Math.floor(Date.now() / 1000),
            chat: chat < 0 ? { id: chat, type: "supergroup", title: "Group" } : { id: chat, type: "private", first_name: "Someone" },
            from: userOf(bot),
            ...(typeof body.text === "string" ? { text: body.text } : {}),
            ...extra,
        };
    }

    async function route(req: Request, bot: FakeTelegramBot, method: string, body: any): Promise<Response> {
        switch (method) {
            case "getMe":
                return ok({ ...userOf(bot), can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false });
            case "getUpdates":
                return getUpdates(bot, body, req.signal);
            case "deleteWebhook":
            case "setMyCommands":
            case "deleteMyCommands":
            case "answerCallbackQuery":
            case "sendChatAction":
                return ok(true);
            case "sendMessage":
                return ok(sentMessage(bot, body));
            case "sendPoll":
                return ok(sentMessage(bot, body, { poll: { id: crypto.randomUUID(), question: body.question, options: body.options, type: body.type ?? "regular" } }));
            case "getUserProfilePhotos":
                return ok(bot.photo ? { total_count: 1, photos: [[{ file_id: "photo-small", file_unique_id: "s", width: 160, height: 160 }, { file_id: "photo-big", file_unique_id: "b", width: 640, height: 640 }]] } : { total_count: 0, photos: [] });
            case "getFile":
                return ok({ file_id: body.file_id, file_unique_id: "u", file_path: `photos/${body.file_id}.png` });
        }
        return refuse(404, "Not Found: method not found");
    }

    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        // a long poll waits up to its timeout, longer than Bun's default
        idleTimeout: 0,
        async fetch(req) {
            const url = new URL(req.url);
            const file = /^\/file\/bot([^/]+)\/(.+)$/.exec(url.pathname);
            if (file) {
                if (!bots.has(decodeURIComponent(file[1]!))) return new Response("Unauthorized", { status: 401 });
                return new Response(PIXEL, { headers: { "content-type": "image/png" } });
            }
            const match = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(url.pathname);
            if (!match) return refuse(404, "Not Found");
            const bot = bots.get(decodeURIComponent(match[1]!)) ?? null;
            const body = await readBody(req);
            calls.push({ method: match[2]!, bot: bot?.id ?? null, body });
            for (const wake of [...callWaiters]) wake();
            if (!bot) return refuse(401, "Unauthorized");
            return route(req, bot, match[2]!, body);
        },
    });
    const port = server.port!;
    const allowed: Set<number> = (globalThis as any)[ALLOWED];
    if (!allowed) throw new Error("test/hermetic.ts is not preloaded");
    allowed.add(port);

    return {
        api: `http://127.0.0.1:${port}`,
        calls,
        addBot(options = {}) {
            const id = 7_000_000_000 + Math.floor(Math.random() * 999_999_999);
            const bot: FakeTelegramBot = {
                token: `${id}:${crypto.randomBytes(26).toString("base64url")}`,
                id,
                username: options.username ?? `bot${id}_bot`,
                polling: "ok",
                photo: options.photo ?? false,
            };
            bots.set(bot.token, bot);
            return bot;
        },
        push(bot, update) {
            const id = (nextId.get(bot.id) ?? 1000) + 1;
            nextId.set(bot.id, id);
            const queue = queues.get(bot.id) ?? [];
            queue.push({ ...update, update_id: id });
            queues.set(bot.id, queue);
            for (const poller of [...pollers]) if (poller.bot === bot) poller.wake();
            return id;
        },
        call: (match, what) =>
            new Promise((resolve, reject) => {
                const wake = () => {
                    const found = calls.find(match);
                    if (!found) return;
                    callWaiters.delete(wake);
                    clearTimeout(timer);
                    resolve(found);
                };
                const timer = setTimeout(() => {
                    callWaiters.delete(wake);
                    reject(new Error(`Timed out waiting for Telegram to receive ${what}; it received:\n${calls.map((c) => c.method).join("\n")}`));
                }, WAIT_MS);
                callWaiters.add(wake);
                wake();
            }),
        waitingPolls: (bot) => [...pollers].filter((p) => p.bot === bot).length,
        polls: (bot, count) =>
            new Promise((resolve, reject) => {
                const waiting = () => [...pollers].filter((p) => p.bot === bot).length;
                const wake = () => {
                    if (waiting() !== count) return;
                    pollWaiters.delete(wake);
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(() => {
                    pollWaiters.delete(wake);
                    reject(new Error(`Timed out waiting for ${count} polls from ${bot.username}; ${waiting()} are waiting`));
                }, WAIT_MS);
                pollWaiters.add(wake);
                wake();
            }),
        stop() {
            allowed.delete(port);
            server.stop(true);
        },
    };
}

let people = 500_000_000;
/** Someone on Telegram, as an update names them. */
export function telegramUser(name = "Someone") {
    return { id: ++people, is_bot: false, first_name: name, username: name.toLowerCase().replace(/\s+/g, "_") };
}

let sent = 1;
/** A message someone sent the bot in a private chat, as Telegram's update carries it. */
export function telegramMessage(from: ReturnType<typeof telegramUser>, text: string) {
    const entities = /^\/\w+/.exec(text) ? [{ type: "bot_command", offset: 0, length: /^\/\S+/.exec(text)![0].length }] : undefined;
    return {
        message: {
            message_id: ++sent,
            date: Math.floor(Date.now() / 1000),
            chat: { id: from.id, type: "private", first_name: from.first_name, username: from.username },
            from,
            text,
            ...(entities ? { entities } : {}),
        },
    };
}

/** A press on a button of a message the bot sent. */
export function telegramPress(bot: FakeTelegramBot, from: ReturnType<typeof telegramUser>, data: string) {
    return {
        callback_query: {
            id: crypto.randomBytes(8).toString("hex"),
            from,
            chat_instance: "1",
            data,
            message: { message_id: ++sent, date: Math.floor(Date.now() / 1000), chat: { id: from.id, type: "private", first_name: from.first_name }, from: { id: bot.id, is_bot: true, first_name: bot.username, username: bot.username }, text: "Pick one" },
        },
    };
}
