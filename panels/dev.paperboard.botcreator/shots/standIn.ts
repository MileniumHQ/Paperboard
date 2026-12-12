// Bot Creator on a stage: its own service, with each bot's platform session
// answering from made-up data (shots/data.ts) instead of logging in. Its
// bots, commands and pages are the real ones; only what Discord, Telegram
// and Slack would say is made up.
// first: the calls are set before the service copies them
import "./calls";
import { secretsApi } from "@mileniumhq/paperapi";
import { ago, art, now } from "shotkit/standIn";
import { DiscordSession } from "../src/discordSession";
import { t } from "../src/lang";
import type { BotIdentity, BotSession, RecentMessage } from "../src/session";
import { SlackSession } from "../src/slack/session";
import { TelegramSession } from "../src/telegram/session";
import type { Client } from "discord.js";
import type { GuildChannel, GuildSummary, Health } from "../src/types";
import { BLOCK_BUILDERS_CHANNELS, BLOCK_BUILDERS_GENERAL, BLOCK_BUILDERS_ROLES, GUILDS } from "./data";

export { default } from "../src/service";

interface Live {
    connecting?: boolean;
    identity: BotIdentity;
    tag: string;
    /** when it went online */
    since: number;
    commandsUsed: number;
    places: GuildSummary[];
    details: Health["details"];
    recent: RecentMessage[];
}

let messageCount = 0;
const heard = (author: string, content: string, channelId = BLOCK_BUILDERS_GENERAL, guildId: string | null = GUILDS.blockBuilders.id): RecentMessage => {
    messageCount++;
    return { author, authorId: `1102938475610${200000 + messageCount}`, content, channelId, guildId, messageId: `1311${100000000000000 + messageCount}` };
};
const slackChannels = (names: string[], members: number[]) =>
    names.map((name, i): GuildSummary => ({ id: `C08${name.toUpperCase().slice(0, 4)}${i}`, name, icon: "", memberCount: members[i]!, channelCount: 0, roleCount: 0 }));

const LIVE: Record<string, Live> = {
    "b-arcade7f21c0": {
        identity: { id: "1187263390841217054", name: "Arcade", avatar: "https://cdn.discordapp.com/avatars/1187263390841217054/7c1f2a9e0b4d.png" },
        tag: "@Arcade#4127",
        since: ago("3d 7h 42m"),
        commandsUsed: 1284,
        places: [GUILDS.blockBuilders, GUILDS.tworpHq, GUILDS.gameNight],
        details: [
            { icon: "speed", label: t("session.latency"), value: "42 ms" },
            { icon: "dns", label: t("discord.session.servers"), value: "3" },
            { icon: "group", label: t("discord.session.usersSeen"), value: "187" },
            { icon: "pending", label: t("session.awaitingReply"), value: "0" },
        ],
        recent: [
            heard("KatPilot", "anyone up for trivia at 8?"),
            heard("CamMatcha", "count me in, last time was chaos"),
            heard("_aze0", "gg, that last round was close"),
            heard("AshSmirks", "who took the top spot this week?"),
            heard("pxlkt", "KatPilot, three weeks in a row now"),
            heard("Shade7Sides", "rematch tomorrow, same time"),
            heard("NineToFiver", "I want a rematch on the music round"),
        ],
    },
    "b-quill3a90e4": {
        identity: { id: "7412093385", name: "Quillbot", avatar: art("quill.png") },
        tag: "@quillquiz_bot",
        since: ago("1d 4h 9m"),
        commandsUsed: 362,
        places: [],
        details: [
            { icon: "speed", label: t("session.latency"), value: "88 ms" },
            { icon: "forum", label: t("telegram.session.chats"), value: "14" },
            { icon: "inbox", label: t("telegram.session.updates"), value: "1906" },
            { icon: "pending", label: t("telegram.session.unansweredPresses"), value: "0" },
        ],
        recent: [heard("CamMatcha", "/quiz", "-100204817", null), heard("KatPilot", "Paris!", "-100204817", null), heard("_aze0", "/score", "-100204817", null)],
    },
    "b-standup51d8b": {
        identity: { id: "A08KQ4T7Z2M", name: "Standup", avatar: "https://avatars.slack-edge.com/2026-10-14/7841209335_standup_512.png" },
        tag: "@standup",
        since: ago("6d 2h 15m"),
        commandsUsed: 527,
        places: slackChannels(["standup", "design", "launch", "random"], [12, 7, 9, 23]),
        details: [
            { icon: "workspaces", label: t("slack.session.workspace"), value: "Tworp Studio" },
            { icon: "tag", label: t("slack.session.channels"), value: "4" },
            { icon: "pending", label: t("session.awaitingReply"), value: "0" },
        ],
        recent: [heard("AshSmirks", "/standup", "C08STAN0", null), heard("pxlkt", "shipping the new cards today", "C08STAN0", null)],
    },
    "b-mailbag9c27e1": {
        connecting: true,
        identity: { id: "7593318260", name: "Mailbag", avatar: art("mailbag.png") },
        tag: "@mailbag_notes_bot",
        since: now(),
        commandsUsed: 0,
        places: [],
        details: [],
        recent: [],
    },
    "b-lunch4e81a6": {
        identity: { id: "A09B2R6L8QX", name: "Lunchbell", avatar: "https://avatars.slack-edge.com/2026-11-02/7930416822_lunchbell_512.png" },
        tag: "@lunchbell",
        since: ago("2d 3h"),
        commandsUsed: 96,
        places: slackChannels(["lunch", "random"], [18, 23]),
        details: [
            { icon: "workspaces", label: t("slack.session.workspace"), value: "Tworp Studio" },
            { icon: "tag", label: t("slack.session.channels"), value: "2" },
            { icon: "pending", label: t("session.awaitingReply"), value: "0" },
        ],
        recent: [],
    },
    "b-roll2d7a90": {
        identity: { id: "1214093857720193024", name: "Rollcall", avatar: "https://cdn.discordapp.com/avatars/1214093857720193024/9b2c4e1f70ad.png" },
        tag: "@Rollcall#2290",
        since: ago("5h 12m"),
        commandsUsed: 41,
        places: [GUILDS.tworpHq],
        details: [{ icon: "speed", label: t("session.latency"), value: "47 ms" }],
        recent: [],
    },
    "b-pantry61c3b8": {
        identity: { id: "7820449173", name: "Pantry", avatar: art("pantry.png") },
        tag: "@pantry_list_bot",
        since: ago("9h"),
        commandsUsed: 58,
        places: [],
        details: [{ icon: "speed", label: t("session.latency"), value: "91 ms" }],
        recent: [],
    },
    "b-shipit0f4e27": {
        identity: { id: "A09D7K3M1VZ", name: "Shipit", avatar: "https://avatars.slack-edge.com/2026-11-20/8012745519_shipit_512.png" },
        tag: "@shipit",
        since: ago("3d"),
        commandsUsed: 212,
        places: slackChannels(["launch", "releases", "standup"], [9, 14, 12]),
        details: [{ icon: "workspaces", label: t("slack.session.workspace"), value: "Tworp Studio" }],
        recent: [],
    },
};

// discord.js's numbers for the kinds of channel, which Blocks' choices read off the client
const CHANNEL_TYPES: Record<Exclude<GuildChannel["kind"], "other">, number> = { text: 0, voice: 2, category: 4, announcement: 5, stage: 13, forum: 15, media: 16 };
function channelType(kind: GuildChannel["kind"]): number {
    if (kind === "other") throw new Error("Bot Creator's stand-in has no Discord number for a channel of another kind; give it a known kind in shots/data.ts");
    return CHANNEL_TYPES[kind];
}

/**
 * What a Discord bot's client would have cached for its servers, which Blocks
 * lists channels, roles and servers from: Block Builders' channels and roles,
 * the other servers' names alone.
 */
function discordCache(places: GuildSummary[]): Client {
    const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item] as const));
    const guilds = places.map((place) => {
        const own = place.id === GUILDS.blockBuilders.id;
        const channels = (own ? BLOCK_BUILDERS_CHANNELS : []).map((c) => ({ id: c.id, name: c.name, type: channelType(c.kind), position: c.position, parentId: c.parentId, guildId: place.id }));
        const roles = (own ? BLOCK_BUILDERS_ROLES : []).map((r) => ({ id: r.id, name: r.name, color: r.color, position: r.position, managed: r.managed }));
        return { id: place.id, name: place.name, iconURL: () => place.icon, memberCount: place.memberCount, ownerId: place.ownerId, channels: { cache: byId(channels) }, roles: { cache: byId(roles) } };
    });
    return {
        guilds: { cache: byId(guilds) },
        channels: { cache: byId(guilds.flatMap((g) => [...g.channels.cache.values()])) },
        users: { cache: new Map() },
    } as unknown as Client;
}

// every platform's session, on the same made-up answers; a bot with none (Doodle is off) is left to the real session
type Session = BotSession & { id: string; host?: { changed(): void } };
for (const Class of [DiscordSession, TelegramSession, SlackSession]) {
    const session = Class.prototype as unknown as Session;
    const real = { info: session.info, health: session.health, widgetStatus: session.widgetStatus, start: session.start };
    const live = (s: Session): Live | undefined => LIVE[s.id];
    session.start = async function (this: Session, credential: string) {
        const bot = live(this);
        if (!bot) return real.start.call(this, credential);
        if (Class === DiscordSession) (this as unknown as DiscordSession).client = discordCache(bot.places);
        this.host?.changed();
    };
    session.stop = async () => {};
    session.connected = function (this: Session) {
        return Boolean(live(this)) && !live(this)!.connecting;
    };
    session.connecting = function (this: Session) {
        return Boolean(live(this)?.connecting);
    };
    session.status = function (this: Session) {
        return { connected: this.connected() };
    };
    session.identity = function (this: Session) {
        return live(this)?.identity ?? null;
    };
    session.places = function (this: Session) {
        return live(this)?.places ?? [];
    };
    session.syncError = () => null;
    session.syncCommands = async () => ({ registered: true, syncError: null });
    session.valueChanges = () => () => {};
    session.info = function (this: Session) {
        const bot = live(this);
        if (!bot) return real.info.call(this);
        return { name: bot.identity.name, avatar: bot.identity.avatar, tag: bot.tag, guildCount: bot.places.length, applicationId: bot.identity.id, connected: !bot.connecting, lastError: null, recentMessages: bot.recent };
    };
    session.health = function (this: Session) {
        const bot = live(this);
        if (!bot) return real.health.call(this);
        return { connected: !bot.connecting, lastError: null, uptimeMs: now() - bot.since, commandsReceived: bot.commandsUsed, details: bot.details };
    };
    session.widgetStatus = function (this: Session, configured, saved) {
        const bot = live(this);
        if (!bot) return real.widgetStatus.call(this, configured, saved);
        return { configured, connected: !bot.connecting, lastError: null, name: bot.identity.name, avatar: bot.identity.avatar, guildCount: bot.places.length };
    };
    session.send = async () => `1311${Math.floor(now())}`;
}

// every bot has a token, as far as the service can tell
const getSecret = secretsApi.get.bind(secretsApi);
secretsApi.get = async (name, panel) => (name.startsWith("bot-token.") ? { found: true, value: "stand-in" } : getSecret(name, panel));
