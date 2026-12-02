// Telegram's types in Blocks (a Chat, a User, a Message, a button press),
// the panel's like Discord's, with the ids they are typed as. A field is
// looked up by whichever connected Telegram bot can see the value.
import type { BlockTypeDefinition } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi";
import type { TelegramSession } from "./session";

/** A message, by its id and its chat: Telegram numbers messages per chat. */
export interface TelegramMessageRef {
    id: string;
    chat: string;
}

// ─── ids ────────────────────────────────────────────────────────────────────

const NUMERIC_ID = /^-?\d{1,20}$/;
// a public channel or supergroup can be named by its @username instead
const CHAT_USERNAME = /^@[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** A chat id from text: its number (a group's is negative), or @username for a public one. */
export function chatId(value: unknown): string {
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (NUMERIC_ID.test(text) || CHAT_USERNAME.test(text)) return text;
    throw new Error(`"${text}" isn't a Telegram chat ID`);
}

export function userId(value: unknown): number {
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (!/^\d{1,20}$/.test(text)) throw new Error(`"${text}" isn't a Telegram user ID`);
    return Number(text);
}

export function messageId(value: unknown): number {
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (!/^\d{1,12}$/.test(text)) throw new Error(`"${text}" isn't a Telegram message ID`);
    return Number(text);
}

export function messageRef(value: TelegramMessageRef): { id: number; chat: string } {
    if (!value || typeof value !== "object") throw new Error("That isn't a Telegram message");
    return { id: messageId(value.id), chat: chatId(value.chat) };
}

export const ref = (message: { message_id: number; chat: { id: number } }): TelegramMessageRef => ({ id: String(message.message_id), chat: String(message.chat.id) });

/** A link to a message, where Telegram has one: in a public chat by its username, in a private supergroup or channel by its id. */
export function messageLink(chat: { id: number | string; username?: string; type: string }, id: number | string): string | null {
    if (chat.username) return `https://t.me/${chat.username}/${id}`;
    const n = String(chat.id);
    if ((chat.type === "supergroup" || chat.type === "channel") && n.startsWith("-100")) return `https://t.me/c/${n.slice(4)}/${id}`;
    return null;
}

/** A person's name as Telegram shows it. */
export function fullName(person: { first_name?: string; last_name?: string; title?: string }): string {
    return person.title ?? [person.first_name, person.last_name].filter(Boolean).join(" ");
}

// ─── finding things ─────────────────────────────────────────────────────────

/** Asks each connected Telegram bot in turn until one can see the value. */
async function locate<T>(sessions: () => TelegramSession[], what: string, look: (session: TelegramSession) => Promise<T>): Promise<T> {
    const live = sessions();
    if (!live.length) throw new Error(`No Telegram bot is connected to look up ${what}`);
    const problems: string[] = [];
    for (const session of live) {
        try {
            return await look(session);
        } catch (err) {
            problems.push(errorMessage(err));
        }
    }
    throw new Error(`None of the connected Telegram bots can see ${what}: ${[...new Set(problems)].join("; ")}`);
}

// ─── types ──────────────────────────────────────────────────────────────────

/** Telegram's types, registered with the panel's: every Telegram bot's blocks use them. */
export function telegramBlockTypes(sessions: () => TelegramSession[]): BlockTypeDefinition[] {
    const chat = (value: unknown) => {
        const id = chatId(value);
        return locate(sessions, `chat ${id}`, (s) => s.getChat(id));
    };
    const user = (value: unknown) => {
        const id = userId(value);
        return locate(sessions, `user ${id}`, (s) => s.getChat(String(id)));
    };
    return [
        {
            id: "telegram-chat",
            name: "Chat",
            icon: "forum",
            description: "A Telegram chat (private, group, supergroup or channel), by its ID",
            base: "text",
            // Telegram can't list a bot's chats: these are the ones it heard from since it started
            choices: ({ project }) => {
                const live = sessions().filter((s) => project === undefined || s.id === project);
                const seen = new Map(live.flatMap((s) => s.knownChats()).map((c) => [c.id, c] as const));
                return [...seen.values()].map((c) => ({ label: c.name, value: c.id }));
            },
            fields: {
                name: { type: "text", name: "Name", description: "A group's title, or the person's name in a private chat", resolve: async (v: string) => fullName(await chat(v)) },
                kind: { type: "text", name: "Kind", description: "private, group, supergroup or channel", resolve: async (v: string) => (await chat(v)).type },
                username: { type: "text", name: "Username", description: "None when it has none", optional: true, resolve: async (v: string) => (await chat(v)).username ?? null },
                description: { type: "text", name: "Description", description: "None when it has none", optional: true, resolve: async (v: string) => (await chat(v)).description || null },
                "member-count": {
                    type: "number",
                    name: "Member Count",
                    resolve: (v: string) => {
                        const id = chatId(v);
                        return locate(sessions, `chat ${id}`, (s) => s.memberCount(id));
                    },
                },
                link: {
                    type: "url",
                    name: "Link",
                    description: "None for a chat without a public username",
                    optional: true,
                    resolve: async (v: string) => {
                        const found = await chat(v);
                        return found.username ? `https://t.me/${found.username}` : null;
                    },
                },
            },
        },
        {
            id: "telegram-user",
            name: "User",
            icon: "person",
            description: "A Telegram user, by their ID. The bot can look up only people who have talked to it",
            base: "text",
            fields: {
                name: { type: "text", name: "Name", resolve: async (v: string) => fullName(await user(v)) },
                username: { type: "text", name: "Username", description: "None when they have none", optional: true, resolve: async (v: string) => (await user(v)).username ?? null },
                link: { type: "url", name: "Link", description: "Opens their profile in Telegram", resolve: (v: string) => `tg://user?id=${userId(v)}` },
            },
        },
        {
            id: "telegram-message",
            name: "Message",
            icon: "chat",
            description: "A Telegram message, by its ID and its chat. Telegram doesn't let a bot read a message again, so only these can be read",
            base: "object",
            fields: {
                id: { type: "text", name: "ID" },
                chat: { type: "telegram-chat", name: "Chat" },
                link: {
                    type: "url",
                    name: "Link",
                    description: "Only supergroups and channels have message links",
                    optional: true,
                    resolve: async (v: TelegramMessageRef) => {
                        const at = messageRef(v);
                        return messageLink(await chat(at.chat), at.id);
                    },
                },
            },
        },
        { id: "telegram-press", name: "Button Press", icon: "touch_app", description: "A press on one of the bot's buttons, waiting for its answer", base: "text" },
        { id: "telegram-button", name: "Button", icon: "smart_button", description: "A button, or a row of them, under a Telegram message", base: "object" },
    ];
}
