// Telegram's types in Blocks (a Chat, a User, a Message, a button press),
// the panel's like Discord's, with the ids they are typed as. A field is
// looked up by whichever connected Telegram bot can see the value.
import { t } from "../lang";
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
    throw new Error(t("telegram.errors.isntATelegramChatId", { text }));
}

export function userId(value: unknown): number {
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (!/^\d{1,20}$/.test(text)) throw new Error(t("telegram.errors.isntATelegramUserId", { text }));
    return Number(text);
}

export function messageId(value: unknown): number {
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (!/^\d{1,12}$/.test(text)) throw new Error(t("telegram.errors.isntATelegramMessageId", { text }));
    return Number(text);
}

export function messageRef(value: TelegramMessageRef): { id: number; chat: string } {
    if (!value || typeof value !== "object") throw new Error(t("telegram.errors.thatIsntATelegramMessage"));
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
    if (!live.length) throw new Error(t("telegram.errors.noTelegramBotIsConnected", { what }));
    const problems: string[] = [];
    for (const session of live) {
        try {
            return await look(session);
        } catch (err) {
            problems.push(errorMessage(err));
        }
    }
    throw new Error(t("telegram.errors.noneOfTheConnectedTelegram", { what, problems: [...new Set(problems)].join("; ") }));
}

// ─── types ──────────────────────────────────────────────────────────────────

/** Telegram's types, registered with the panel's: every Telegram bot's blocks use them. */
export function telegramBlockTypes(sessions: () => TelegramSession[]): BlockTypeDefinition[] {
    const chat = (value: unknown) => {
        const id = chatId(value);
        return locate(sessions, t("telegram.shared.lookups.chat", { id: String(id) }), (s) => s.getChat(id));
    };
    const user = (value: unknown) => {
        const id = userId(value);
        return locate(sessions, t("telegram.shared.lookups.user", { id: String(id) }), (s) => s.getChat(String(id)));
    };
    return [
        {
            id: "telegram-chat",
            name: t("telegram.types.telegramChat.name"),
            icon: "forum",
            description: t("telegram.types.telegramChat.description"),
            base: "text",
            // Telegram can't list a bot's chats: these are the ones it heard from since it started
            choices: ({ project }) => {
                const live = sessions().filter((s) => project === undefined || s.id === project);
                const seen = new Map(live.flatMap((s) => s.knownChats()).map((c) => [c.id, c] as const));
                return [...seen.values()].map((c) => ({ label: c.name, value: c.id }));
            },
            fields: {
                name: { type: "text", name: t("names.name"), description: t("telegram.types.telegramChat.fields.name.description"), resolve: async (v: string) => fullName(await chat(v)) },
                kind: { type: "text", name: t("names.kind"), description: t("telegram.types.telegramChat.fields.kind.description"), resolve: async (v: string) => (await chat(v)).type },
                username: { type: "text", name: t("names.username"), description: t("descriptions.noneWhenItHasNone"), optional: true, resolve: async (v: string) => (await chat(v)).username ?? null },
                description: { type: "text", name: t("names.description"), description: t("descriptions.noneWhenItHasNone"), optional: true, resolve: async (v: string) => (await chat(v)).description || null },
                "member-count": {
                    type: "number",
                    name: t("names.memberCount"),
                    resolve: (v: string) => {
                        const id = chatId(v);
                        return locate(sessions, t("telegram.shared.lookups.chat", { id: String(id) }), (s) => s.memberCount(id));
                    },
                },
                link: {
                    type: "url",
                    name: t("names.link"),
                    description: t("telegram.types.telegramChat.fields.link.description"),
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
            name: t("telegram.types.telegramUser.name"),
            icon: "person",
            description: t("telegram.types.telegramUser.description"),
            base: "text",
            fields: {
                name: { type: "text", name: t("names.name"), resolve: async (v: string) => fullName(await user(v)) },
                username: { type: "text", name: t("names.username"), description: t("descriptions.noneWhenTheyHaveNone"), optional: true, resolve: async (v: string) => (await user(v)).username ?? null },
                link: { type: "url", name: t("names.link"), description: t("telegram.types.telegramUser.fields.link.description"), resolve: (v: string) => `tg://user?id=${userId(v)}` },
            },
        },
        {
            id: "telegram-message",
            name: t("telegram.types.telegramMessage.name"),
            icon: "chat",
            description: t("telegram.types.telegramMessage.description"),
            base: "object",
            fields: {
                id: { type: "text", name: t("names.iD") },
                chat: { type: "telegram-chat", name: t("names.chat") },
                link: {
                    type: "url",
                    name: t("names.link"),
                    description: t("telegram.types.telegramMessage.fields.link.description"),
                    optional: true,
                    resolve: async (v: TelegramMessageRef) => {
                        const at = messageRef(v);
                        return messageLink(await chat(at.chat), at.id);
                    },
                },
            },
        },
        { id: "telegram-press", name: t("telegram.types.telegramPress.name"), icon: "touch_app", description: t("telegram.types.telegramPress.description"), base: "text" },
        { id: "telegram-button", name: t("telegram.types.telegramButton.name"), icon: "smart_button", description: t("telegram.types.telegramButton.description"), base: "object" },
    ];
}
