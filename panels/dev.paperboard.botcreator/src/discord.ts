// Which Discord the bots talk to, and discord.js, loaded the first time
// something needs it. The library and what it brings with it are most of
// this service's memory, and a service with no bot running never touches
// Discord, so nothing here imports it up front: types come from
// `import type`, values from loadDiscord() or discord().
import { t } from "./lang";
import type { REST } from "discord.js";
import { endpointsApi } from "@mileniumhq/paperapi";
import { PANEL_ID } from "./bots";

type Discord = typeof import("discord.js");

let loading: Promise<Discord> | undefined;
let loaded: Discord | undefined;

/** discord.js, imported once. A failed import rejects here, and the next call tries again. */
export function loadDiscord(): Promise<Discord> {
    loading ??= import("discord.js").then(
        (lib) => (loaded = lib),
        (err) => {
            loading = undefined;
            throw err;
        },
    );
    return loading;
}

/**
 * discord.js for code that cannot wait and already holds something of a
 * bot's: a session loads the library before its client exists, so by then it
 * is here. Anything that can run with no bot started awaits loadDiscord().
 */
export function discord(): Discord {
    if (!loaded) throw new Error("discord.js is not loaded yet: no bot has been started");
    return loaded;
}

const DISCORD_ORIGIN = "https://discord.com";
const DISCORD_CDN = "https://cdn.discordapp.com";

/** Where a bot's client sends its requests, and where it says pictures are. */
export interface DiscordRest {
    api: string;
    cdn: string;
}

/**
 * The Discord API a bot's client talks to, from the panel's "discord"
 * endpoint, and where its pictures are: Discord's CDN beside Discord's own
 * API, else /cdn on the same host as the API (a test's Discord on loopback
 * keeps them there). The gateway address comes from that API. Asked each
 * time a client is made, so a change counts from the next one.
 */
export async function discordRest(): Promise<DiscordRest> {
    const api = await endpointsApi.get("discord", PANEL_ID);
    const origin = new URL(api).origin;
    return { api, cdn: origin === DISCORD_ORIGIN ? DISCORD_CDN : `${origin}/cdn` };
}

/** A REST client for `token` alone, with no gateway login and no sweep timers to outlive its requests. */
export async function tokenRest(token: string): Promise<REST> {
    const { REST } = await loadDiscord();
    const { api, cdn } = await discordRest();
    return new REST({ api, cdn, hashSweepInterval: 0, handlerSweepInterval: 0 }).setToken(token);
}

/**
 * The Discord user a bot token logs in as, asked over REST with no gateway
 * login, so a bot that is running keeps running while a new token is
 * checked; throws what Discord refused.
 */
export async function tokenUser(token: string): Promise<string> {
    const { Routes } = await loadDiscord();
    const user = (await (await tokenRest(token)).get(Routes.user())) as { id?: unknown };
    if (typeof user?.id !== "string") throw new Error(t("discord.errors.noBotForToken"));
    return user.id;
}
