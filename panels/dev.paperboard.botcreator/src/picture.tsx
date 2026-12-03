// An avatar or server icon on a page. People choose their own, so a page
// never loads one by its address: the service fetches it from the
// platform's picture host (pictures.ts) and the page shows the bytes it
// hands over. A Telegram bot's picture comes as bytes already.
import { createStore } from "solid-js/store";
import { PaperAvatar, type PaperAvatarSize } from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { botCreator } from "./client";
import { PLATFORM_ART } from "./components/platformArt";
import type { BotSummary } from "./bots";

// by address, for every view of the page: each is asked for once, and its
// picture stands until the page opens again. One that couldn't be fetched is
// asked for again once the service's connection is back
const [shown, setShown] = createStore<Record<string, { data?: string; problem?: string }>>({});
const asked = new Set<string>();

const failed = new Set<string>();
let hearBack: (() => void) | undefined;
function retry(): void {
    const urls = [...failed];
    failed.clear();
    for (const url of urls) {
        asked.delete(url);
        ask(url);
    }
}

function ask(url: string): void {
    if (asked.has(url)) return;
    asked.add(url);
    // before anything can fail: a connection already lost is not heard coming back
    hearBack ??= botCreator.onChanged(retry);
    botCreator.calls.getPicture({ url }).then(
        (data) => setShown(url, { data, problem: undefined }),
        (err) => {
            setShown(url, { problem: `The picture couldn't be shown: ${errorMessage(err)}` });
            failed.add(url);
        },
    );
}

/** The picture at `url`, as a data: address; none until the service hands it over, or when there is no address. */
export function picture(url: string | null | undefined): string | undefined {
    if (!url) return undefined;
    if (url.startsWith("data:image/")) return url;
    ask(url);
    return shown[url]?.data;
}

/** A card's icon for the picture at `url`: the picture, `glyph` while there is none, and a broken picture when it couldn't be fetched. */
export function pictureIcon(url: string | null | undefined, glyph: string): string {
    return picture(url) ?? (url && shown[url]?.problem ? "broken_image" : glyph);
}

/** A bot's own picture: its avatar, or its platform's mark while it has none. */
export function botImage(bot: Pick<BotSummary, "avatar" | "platform">): string {
    return picture(bot.avatar) ?? PLATFORM_ART[bot.platform].mark;
}

/** A bot's picture as an avatar. */
export function BotAvatar(props: { bot: Pick<BotSummary, "avatar" | "platform" | "name"> | undefined; size?: PaperAvatarSize }) {
    return <PaperAvatar src={props.bot ? botImage(props.bot) : undefined} fallbackIcon="smart_toy" size={props.size} alt={props.bot?.name} />;
}

/** The picture at `url` as an avatar, which says why when it couldn't be fetched. */
export function PictureAvatar(props: { url: string | null | undefined; fallbackIcon: string; size?: PaperAvatarSize; alt?: string }) {
    const problem = () => (props.url ? shown[props.url]?.problem : undefined);
    return (
        <PaperAvatar
            src={picture(props.url)}
            title={problem()}
            accent={problem() ? "danger" : undefined}
            fallbackIcon={props.fallbackIcon}
            size={props.size}
            alt={props.alt}
        />
    );
}
