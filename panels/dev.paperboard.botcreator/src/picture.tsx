// An avatar or server icon on a page. People choose their own, so a page
// never loads one by its address: the service on the bot's own computer
// fetches it from the platform's picture host (pictures.ts) and the page
// shows the bytes it hands over. A Telegram bot's picture comes as bytes already.
import { Show } from "solid-js";
import { createStore } from "solid-js/store";
import { PaperAvatar, type PaperAvatarSize } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { botCreator, botOn } from "./client";
import { PLATFORM_LOGO } from "./components/platformArt";
import type { BotSummary } from "./bots";

// by computer and address, for every view of the page: each is asked for
// once, and its picture stands until the page opens again. One that couldn't
// be fetched is asked for again once that computer's service is back, or
// once the computer is paired again after it left (forgetPictures)
const [shown, setShown] = createStore<Record<string, { data?: string; problem?: string }>>({});
const asked = new Set<string>();
const keyOf = (url: string, computer: string) => `${computer}\n${url}`;

// a bot's pictures are fetched by its own computer, whose Bot Creator runs
// the bot: this one may have none running; "" is this one's
const sources = new Map<string, ReturnType<typeof botOn>>();
const sourceOn = (computer: string) => {
    let source = sources.get(computer);
    if (!source) sources.set(computer, (source = computer ? botOn(computer) : botCreator));
    return source;
};

const failed = new Map<string, Set<string>>();
const hearing = new Map<string, () => void>();
function retry(computer: string): void {
    const urls = [...(failed.get(computer) ?? [])];
    failed.delete(computer);
    for (const url of urls) {
        asked.delete(keyOf(url, computer));
        ask(url, computer);
    }
}

/** A computer left: what was asked of it, and the listener on its closed connection, go with it. */
export function forgetPictures(computer: string): void {
    hearing.get(computer)?.();
    hearing.delete(computer);
    failed.delete(computer);
    const prefix = keyOf("", computer);
    for (const key of asked) if (key.startsWith(prefix)) asked.delete(key);
}

function ask(url: string, computer: string): void {
    const key = keyOf(url, computer);
    if (asked.has(key)) return;
    asked.add(key);
    const source = sourceOn(computer);
    // before anything can fail: a connection already lost is not heard coming back
    if (!hearing.has(computer)) hearing.set(computer, source.onChanged(() => retry(computer)));
    source.calls.getPicture({ url }).then(
        (data) => setShown(key, { data, problem: undefined }),
        (err) => {
            setShown(key, { problem: `The picture couldn't be shown: ${errorMessage(err)}` });
            failed.set(computer, (failed.get(computer) ?? new Set()).add(url));
        },
    );
}

const problemOf = (url: string, computer: string | undefined) => shown[keyOf(url, computer ?? "")]?.problem;

/** The picture at `url`, fetched by `computer` (this one when none), as a data: address; none until it is handed over, or when there is no address. */
export function picture(url: string | null | undefined, computer?: string): string | undefined {
    if (!url) return undefined;
    if (url.startsWith("data:image/")) return url;
    ask(url, computer ?? "");
    return shown[keyOf(url, computer ?? "")]?.data;
}

/** A card's icon for the picture at `url`: the picture, `glyph` while there is none, and a broken picture when it couldn't be fetched. */
export function pictureIcon(url: string | null | undefined, glyph: string, computer?: string): string {
    return picture(url, computer) ?? (url && problemOf(url, computer) ? "broken_image" : glyph);
}

/** a bot, and the computer it runs on (none: this one, as in the widget) */
type PicturedBot = Pick<BotSummary, "avatar" | "platform"> & { computer?: string };

/** A bot's card icon: its avatar (a broken picture when it couldn't be fetched), or its platform's logo when it has none. */
export function botImage(bot: PicturedBot): string {
    return bot.avatar ? pictureIcon(bot.avatar, "smart_toy", bot.computer) : PLATFORM_LOGO[bot.platform];
}

/** A bot's picture as an avatar: its own, which says why when it couldn't be fetched, or its platform's logo when it has none. */
export function BotAvatar(props: { bot: (PicturedBot & Pick<BotSummary, "name">) | undefined; size?: PaperAvatarSize; class?: string; alt?: string }) {
    return (
        <Show
            when={props.bot?.avatar}
            fallback={<PaperAvatar class={props.class} src={props.bot ? PLATFORM_LOGO[props.bot.platform] : undefined} fallbackIcon="smart_toy" size={props.size} alt={props.alt ?? props.bot?.name} />}
        >
            {(url) => <PictureAvatar class={props.class} url={url()} computer={props.bot?.computer} fallbackIcon="smart_toy" size={props.size} alt={props.alt ?? props.bot?.name} />}
        </Show>
    );
}

/** The picture at `url`, fetched by `computer` (this one when none), as an avatar, which says why when it couldn't be fetched. */
export function PictureAvatar(props: { url: string | null | undefined; computer?: string; fallbackIcon: string; size?: PaperAvatarSize; alt?: string; class?: string }) {
    const problem = () => (props.url ? problemOf(props.url, props.computer) : undefined);
    return (
        <PaperAvatar
            class={props.class}
            src={picture(props.url, props.computer)}
            title={problem()}
            accent={problem() ? "danger" : undefined}
            fallbackIcon={props.fallbackIcon}
            size={props.size}
            alt={props.alt}
        />
    );
}
