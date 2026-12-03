// Slack's types in Blocks (a Channel, a User, a Message, an interaction),
// the panel's like Discord's, with the ids they are typed as. A field is
// looked up by whichever connected Slack bot can see the value.
import type { BlockTypeDefinition } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi";
import type { SlackSession } from "./session";

/** A message, by its timestamp (Slack's id for it) and its channel. */
export interface SlackMessageRef {
    id: string;
    channel: string;
}

// ─── ids ────────────────────────────────────────────────────────────────────

const CHANNEL = /^[CGD][A-Z0-9]{6,}$/;
const USER = /^[UWB][A-Z0-9]{6,}$/;
const TS = /^\d{9,11}\.\d{1,6}$/;

/** A channel id from text: the id, or a link to it as Slack writes one (<#C0123|general>). */
export function channelId(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : "";
    const id = /^<#([A-Z0-9]+)(?:\|[^>]*)?>$/.exec(text)?.[1] ?? text;
    if (!CHANNEL.test(id)) throw new Error(`"${text}" isn't a Slack channel ID`);
    return id;
}

/** A user id from text: the id, or a mention of them (<@U0123>). */
export function slackUserId(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : "";
    const id = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/.exec(text)?.[1] ?? text;
    if (!USER.test(id)) throw new Error(`"${text}" isn't a Slack user ID`);
    return id;
}

export function messageRef(value: SlackMessageRef): SlackMessageRef {
    if (!value || typeof value !== "object") throw new Error("That isn't a Slack message");
    const id = typeof value.id === "string" ? value.id.trim() : "";
    if (!TS.test(id)) throw new Error(`"${id}" isn't a Slack message ID`);
    return { id, channel: channelId(value.channel) };
}

// ─── finding things ─────────────────────────────────────────────────────────

/** Asks each connected Slack bot in turn until one can see the value. */
async function locate<T>(sessions: () => SlackSession[], what: string, look: (session: SlackSession) => Promise<T>): Promise<T> {
    const live = sessions();
    if (!live.length) throw new Error(`No Slack bot is connected to look up ${what}`);
    const problems: string[] = [];
    for (const session of live) {
        try {
            return await look(session);
        } catch (err) {
            problems.push(errorMessage(err));
        }
    }
    throw new Error(`None of the connected Slack bots can see ${what}: ${[...new Set(problems)].join("; ")}`);
}

// ─── types ──────────────────────────────────────────────────────────────────

/** Slack's types, registered with the panel's: every Slack bot's blocks use them. */
export function slackBlockTypes(sessions: () => SlackSession[]): BlockTypeDefinition[] {
    const channel = (value: unknown) => {
        const id = channelId(value);
        return locate(sessions, `channel ${id}`, (s) => s.channelInfo(id));
    };
    const user = (value: unknown) => {
        const id = slackUserId(value);
        return locate(sessions, `user ${id}`, (s) => s.userInfo(id));
    };
    const message = (value: SlackMessageRef) => {
        const at = messageRef(value);
        return locate(sessions, `message ${at.id}`, (s) => s.message(at));
    };
    return [
        {
            id: "slack-channel",
            name: "Channel",
            icon: "tag",
            description: "A Slack channel or direct message, by its ID",
            base: "text",
            // the channels the block's bot is in, or any Slack bot's
            choices: ({ project }) => {
                const live = sessions().filter((s) => project === undefined || s.id === project);
                const named = new Map(live.flatMap((s) => s.places()).map((c) => [c.id, c.name ?? c.id] as const));
                return [...named].map(([id, name]) => ({ label: `#${name}`, value: id }));
            },
            fields: {
                name: { type: "text", name: "Name", description: "None for a direct message", optional: true, resolve: async (v: string) => (await channel(v)).name ?? null },
                topic: { type: "text", name: "Topic", description: "None when it has none", optional: true, resolve: async (v: string) => (await channel(v)).topic?.value || null },
                purpose: { type: "text", name: "Purpose", description: "None when it has none", optional: true, resolve: async (v: string) => (await channel(v)).purpose?.value || null },
                "member-count": {
                    type: "number",
                    name: "Member Count",
                    resolve: async (v: string) => {
                        const found = await channel(v);
                        if (found.num_members === undefined) throw new Error(`Slack doesn't count the members of ${found.id}`);
                        return found.num_members;
                    },
                },
                private: { type: "boolean", name: "Is Private", resolve: async (v: string) => Boolean((await channel(v)).is_private) },
                mention: { type: "text", name: "Mention", resolve: (v: string) => `<#${channelId(v)}>` },
            },
        },
        {
            id: "slack-user",
            name: "User",
            icon: "person",
            description: "A Slack user, by their ID",
            base: "text",
            fields: {
                name: { type: "text", name: "Username", resolve: async (v: string) => (await user(v)).name ?? "" },
                "display-name": {
                    type: "text",
                    name: "Display Name",
                    description: "Their display name, or their full name when they set none",
                    resolve: async (v: string) => {
                        const found = await user(v);
                        return found.profile?.display_name || found.real_name || found.name || "";
                    },
                },
                "is-bot": { type: "boolean", name: "Is a Bot", resolve: async (v: string) => Boolean((await user(v)).is_bot) },
                avatar: { type: "url", name: "Avatar", description: "None when Slack has none", optional: true, resolve: async (v: string) => (await user(v)).profile?.image_72 || null },
                mention: { type: "text", name: "Mention", resolve: (v: string) => `<@${slackUserId(v)}>` },
            },
        },
        {
            id: "slack-message",
            name: "Message",
            icon: "chat",
            description: "A Slack message, by its timestamp ID and its channel",
            base: "object",
            fields: {
                id: { type: "text", name: "ID" },
                channel: { type: "slack-channel", name: "Channel" },
                text: { type: "text", name: "Text", resolve: async (v: SlackMessageRef) => (await message(v)).text ?? "" },
                author: {
                    type: "slack-user",
                    name: "Author",
                    description: "None for a message an app posted without a user",
                    optional: true,
                    resolve: async (v: SlackMessageRef) => (await message(v)).user ?? null,
                },
                link: {
                    type: "url",
                    name: "Link",
                    resolve: (v: SlackMessageRef) => {
                        const at = messageRef(v);
                        return locate(sessions, `message ${at.id}`, (s) => s.permalink(at));
                    },
                },
            },
        },
        {
            id: "slack-interaction",
            name: "Interaction",
            icon: "reply",
            description: "A command, button, shortcut or modal waiting for the bot's answer",
            base: "text",
        },
        { id: "slack-button", name: "Button", icon: "smart_button", description: "A button under a Slack message", base: "object" },
        { id: "slack-text-field", name: "Text Field", icon: "text_fields", description: "A question in a Slack modal", base: "object" },
    ];
}
