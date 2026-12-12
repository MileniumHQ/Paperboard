// Slack's types in Blocks (a Channel, a User, a Message, an interaction),
// the panel's like Discord's, with the ids they are typed as. A field is
// looked up by whichever connected Slack bot can see the value.
import { t } from "../lang";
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
    if (!CHANNEL.test(id)) throw new Error(t("slack.errors.isntASlackChannelId", { text }));
    return id;
}

/** A user id from text: the id, or a mention of them (<@U0123>). */
export function slackUserId(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : "";
    const id = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/.exec(text)?.[1] ?? text;
    if (!USER.test(id)) throw new Error(t("slack.errors.isntASlackUserId", { text }));
    return id;
}

export function messageRef(value: SlackMessageRef): SlackMessageRef {
    if (!value || typeof value !== "object") throw new Error(t("slack.errors.thatIsntASlackMessage"));
    const id = typeof value.id === "string" ? value.id.trim() : "";
    if (!TS.test(id)) throw new Error(t("slack.errors.isntASlackMessageId", { id }));
    return { id, channel: channelId(value.channel) };
}

// ─── finding things ─────────────────────────────────────────────────────────

/** Asks each connected Slack bot in turn until one can see the value. */
async function locate<T>(sessions: () => SlackSession[], what: string, look: (session: SlackSession) => Promise<T>): Promise<T> {
    const live = sessions();
    if (!live.length) throw new Error(t("slack.errors.noSlackBotIsConnected", { what }));
    const problems: string[] = [];
    for (const session of live) {
        try {
            return await look(session);
        } catch (err) {
            problems.push(errorMessage(err));
        }
    }
    throw new Error(t("slack.errors.noneOfTheConnectedSlack", { what, problems: [...new Set(problems)].join("; ") }));
}

// ─── types ──────────────────────────────────────────────────────────────────

/** Slack's types, registered with the panel's: every Slack bot's blocks use them. */
export function slackBlockTypes(sessions: () => SlackSession[]): BlockTypeDefinition[] {
    const channel = (value: unknown) => {
        const id = channelId(value);
        return locate(sessions, t("slack.shared.lookups.channel", { id }), (s) => s.channelInfo(id));
    };
    const user = (value: unknown) => {
        const id = slackUserId(value);
        return locate(sessions, t("slack.shared.lookups.user", { id }), (s) => s.userInfo(id));
    };
    const message = (value: SlackMessageRef) => {
        const at = messageRef(value);
        return locate(sessions, t("slack.shared.lookups.message", { id: at.id }), (s) => s.message(at));
    };
    return [
        {
            id: "slack-channel",
            name: t("slack.types.slackChannel.name"),
            icon: "tag",
            description: t("slack.types.slackChannel.description"),
            base: "text",
            // the channels the block's bot is in, or any Slack bot's
            choices: ({ project }) => {
                const live = sessions().filter((s) => project === undefined || s.id === project);
                const named = new Map(live.flatMap((s) => s.places()).map((c) => [c.id, c.name ?? c.id] as const));
                return [...named].map(([id, name]) => ({ label: `#${name}`, value: id }));
            },
            fields: {
                name: { type: "text", name: t("names.name"), description: t("slack.types.slackChannel.fields.name.description"), optional: true, resolve: async (v: string) => (await channel(v)).name ?? null },
                topic: { type: "text", name: t("names.topic"), description: t("descriptions.noneWhenItHasNone"), optional: true, resolve: async (v: string) => (await channel(v)).topic?.value || null },
                purpose: { type: "text", name: t("slack.types.slackChannel.fields.purpose.name"), description: t("descriptions.noneWhenItHasNone"), optional: true, resolve: async (v: string) => (await channel(v)).purpose?.value || null },
                "member-count": {
                    type: "number",
                    name: t("names.memberCount"),
                    resolve: async (v: string) => {
                        const found = await channel(v);
                        if (found.num_members === undefined) throw new Error(t("slack.errors.slackDoesntCountTheMembers", { id: String(found.id) }));
                        return found.num_members;
                    },
                },
                private: { type: "boolean", name: t("slack.types.slackChannel.fields.private.name"), resolve: async (v: string) => Boolean((await channel(v)).is_private) },
                mention: { type: "text", name: t("names.mention"), resolve: (v: string) => `<#${channelId(v)}>` },
            },
        },
        {
            id: "slack-user",
            name: t("slack.types.slackUser.name"),
            icon: "person",
            description: t("slack.types.slackUser.description"),
            base: "text",
            fields: {
                name: { type: "text", name: t("names.username"), resolve: async (v: string) => (await user(v)).name ?? "" },
                "display-name": {
                    type: "text",
                    name: t("names.displayName"),
                    description: t("slack.types.slackUser.fields.displayName.description"),
                    resolve: async (v: string) => {
                        const found = await user(v);
                        return found.profile?.display_name || found.real_name || found.name || "";
                    },
                },
                "is-bot": { type: "boolean", name: t("names.isABot"), resolve: async (v: string) => Boolean((await user(v)).is_bot) },
                avatar: { type: "url", name: t("names.avatar"), description: t("slack.types.slackUser.fields.avatar.description"), optional: true, resolve: async (v: string) => (await user(v)).profile?.image_72 || null },
                mention: { type: "text", name: t("names.mention"), resolve: (v: string) => `<@${slackUserId(v)}>` },
            },
        },
        {
            id: "slack-message",
            name: t("slack.types.slackMessage.name"),
            icon: "chat",
            description: t("slack.types.slackMessage.description"),
            base: "object",
            fields: {
                id: { type: "text", name: t("names.iD") },
                channel: { type: "slack-channel", name: t("names.channel") },
                text: { type: "text", name: t("names.text"), resolve: async (v: SlackMessageRef) => (await message(v)).text ?? "" },
                author: {
                    type: "slack-user",
                    name: t("names.author"),
                    description: t("slack.types.slackMessage.fields.author.description"),
                    optional: true,
                    resolve: async (v: SlackMessageRef) => (await message(v)).user ?? null,
                },
                link: {
                    type: "url",
                    name: t("names.link"),
                    resolve: (v: SlackMessageRef) => {
                        const at = messageRef(v);
                        return locate(sessions, t("slack.shared.lookups.message", { id: at.id }), (s) => s.permalink(at));
                    },
                },
            },
        },
        {
            id: "slack-interaction",
            name: t("slack.types.slackInteraction.name"),
            icon: "reply",
            description: t("slack.types.slackInteraction.description"),
            base: "text",
        },
        { id: "slack-button", name: t("slack.types.slackButton.name"), icon: "smart_button", description: t("slack.types.slackButton.description"), base: "object" },
        { id: "slack-text-field", name: t("slack.types.slackTextField.name"), icon: "text_fields", description: t("slack.types.slackTextField.description"), base: "object" },
    ];
}
