// Avatars and server icons for the panel's pages. Anyone in a server or
// workspace picks their own picture, so a page never loads one itself: the
// service fetches it from the platform's own picture host, and only from
// there, and hands the page the bytes. A Telegram bot's picture is already
// bytes: its address carries the bot's token, so the session fetches it.
import { createPictureFetch } from "@mileniumhq/paperapi/net";
import { discordCdnBase } from "./discord";
import { slackAvatarHosts } from "./slack/api";

/** the size Discord is asked for: the panel never draws a picture bigger */
const PICTURE_SIZE = "128";
// a redirect isn't followed, wherever it points; a few hundred avatars are kept
const pictures = createPictureFetch({ maxBytes: 1024 * 1024, timeoutMs: 10_000, maxRedirects: 0, keepChars: 8 * 1024 * 1024 });

/** The picture host `raw` is on, or why it isn't one Bot Creator shows pictures from. */
function pictureAddress(raw: unknown): { url: URL; from: string } {
    let url: URL;
    try {
        url = new URL(typeof raw === "string" ? raw : "");
    } catch {
        throw new Error(`"${String(raw)}" isn't a picture's address.`);
    }
    const cdn = new URL(`${discordCdnBase()}/`);
    if (url.origin === cdn.origin && url.pathname.startsWith(cdn.pathname)) {
        url.searchParams.set("size", PICTURE_SIZE);
        return { url, from: "Discord's CDN" };
    }
    if (slackAvatarHosts().includes(url.origin)) return { url, from: "Slack" };
    throw new Error(`Bot Creator only shows pictures from Discord and Slack, not ${url.origin}.`);
}

/** An avatar or server icon as a data: address, for a page to show. */
export async function botPicture(raw: unknown): Promise<string> {
    const { url, from } = pictureAddress(raw);
    return pictures(url, { from });
}
