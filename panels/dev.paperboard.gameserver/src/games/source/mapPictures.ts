import { errorMessage } from "@mileniumhq/paperapi";
import { endpoint } from "../../lib/endpoints";
import { apiFetch } from "../../lib/userAgent";
import { servedPicture } from "../../service/pictures";
import type { SourceMapPictures, SourceMapPictureSource } from "./index";
import { t } from "../../lang";

// A Source dedicated server ships no map pictures (its texture archives name
// them, but the files aren't downloaded). A game's spec can name a wiki page
// that lists its maps with a picture each, in the MediaWiki table layout the
// Official Team Fortress Wiki uses: a row holds the map's file name in <code>
// and a thumbnail <img>. The service reads that page at runtime, fetches each
// picture from the wiki's own site when a page shows its map, and hands the
// page the picture itself (service/pictures.ts), never the wiki's address.
// Nothing of the wiki's is stored on disk.

/** How long a page's answer is kept: the wiki changes when a game adds maps, not by the hour. */
const KEEP_MS = 24 * 60 * 60 * 1000;
/** How long a failure is remembered, so a screen that asks again isn't another request to a wiki that just refused. */
const FAILURE_MS = 60 * 1000;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 8 * 1024 * 1024;

const MAP_NAME = /^[a-z0-9_]+$/i;

const NAMED_ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
const decode = (text: string) =>
    text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec?: string, hex?: string, name?: string) => {
        if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
        return String.fromCodePoint(dec ? Number(dec) : parseInt(hex!, 16));
    });
/** The words of a table cell: its tags dropped, its entities read, its whitespace gathered. */
const cellText = (cell: string) => decode(cell.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();

/** What a wiki's list page shows of its maps, by file name in lower case. */
export interface ParsedMapList {
    /** each map's picture */
    pictures: Record<string, string>;
    /** each map's real name ("2Fort" for ctf_2fort); a map the page names by its file name has none */
    titles: Record<string, string>;
}

/**
 * The picture and the real name of each map a wiki list page shows, by file name: the largest
 * rendering the page itself offers in the row's image (its srcset, which for
 * the Official Team Fortress Wiki tops out at 300 pixels). The wiki keeps a
 * thumbnail only at the widths some page has shown (640 pixels exists for
 * three maps in four, 600 for nearly all), so a width asked for beyond what
 * the page offers is a 404 for some maps; the page's own are always there.
 * Pictures must live on the page's own site. The name is the cell beside the
 * picture's, where the wiki links the map's own page. Throws when the page
 * lists no map picture, which is what a changed layout looks like.
 */
export function parseMapPictures(html: string, page: string): ParsedMapList {
    const origin = new URL(page).origin;
    const pictures: Record<string, string> = {};
    const titles: Record<string, string> = {};
    for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
        const cells = row[1]!;
        const codes = [...cells.matchAll(/<code>\s*([^<]*?)\s*<\/code>/g)].map((m) => m[1]!);
        const image = /<img\b[^>]*?\ssrc="([^"]+)"(?:[^>]*?\ssrcset="([^"]*)")?/.exec(cells);
        // a row holding one file name and a picture is a map; heading and prefix rows are not
        if (codes.length !== 1 || !image || !MAP_NAME.test(codes[0]!)) continue;
        const url = largestPicture(decode(image[1]!), image[2] === undefined ? "" : decode(image[2]), page);
        if (url.origin !== origin) throw new Error(t("games.source.mapPictures.foreignPicture", { page, code: codes[0]!, origin: url.origin }));
        const file = codes[0]!.toLowerCase();
        pictures[file] ??= url.href;
        const title = nameBesidePicture(cells);
        // a page that names a map by its file name has told us nothing the file name doesn't
        if (title && title.toLowerCase() !== file) titles[file] ??= title;
    }
    if (Object.keys(pictures).length === 0) throw new Error(t("games.source.mapPictures.noPictures", { page }));
    return { pictures, titles };
}

/** The text of the table cell after the one holding the picture. */
function nameBesidePicture(row: string): string {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]!);
    const at = cells.findIndex((cell) => /<img\b/.test(cell));
    const next = at >= 0 ? cells[at + 1] : undefined;
    return next === undefined || /<code>/.test(next) ? "" : cellText(next);
}

/** The src, or the srcset candidate with the highest density or width. */
function largestPicture(src: string, srcset: string, page: string): URL {
    let best = { size: 1, url: src };
    for (const candidate of srcset.split(",")) {
        const [url, descriptor = "1x"] = candidate.trim().split(/\s+/);
        const size = /^(\d+(?:\.\d+)?)[xw]$/.exec(descriptor);
        if (url && size && Number(size[1]) > best.size) best = { size: Number(size[1]), url };
    }
    return new URL(best.url, page);
}

type Kept = { at: number; value: ParsedMapList } | { at: number; error: Error };
const kept = new Map<string, Kept>();
const inFlight = new Map<string, Promise<ParsedMapList>>();

async function load(source: SourceMapPictureSource, page: string): Promise<ParsedMapList> {
    let response: Response;
    try {
        response = await apiFetch(page, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "text/html" } });
    } catch (err) {
        // fetch says only "fetch failed"; what failed is its cause
        const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
        throw new Error(t("games.source.mapPictures.unreachable", { source: source.name, error: errorMessage(err) + cause }));
    }
    if (!response.ok) throw new Error(t("games.source.mapPictures.httpStatus", { source: source.name, status: String(response.status) }));
    if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Error(t("games.source.mapPictures.listTooLarge", { source: source.name }));
    const html = await response.text();
    if (html.length > MAX_BYTES) throw new Error(t("games.source.mapPictures.listTooLarge", { source: source.name }));
    try {
        return parseMapPictures(html, page);
    } catch (err) {
        throw new Error(t("games.source.mapPictures.readFailed", { source: source.name, error: errorMessage(err) }));
    }
}

/** The wiki's list page, where its endpoint is now. */
const pageOf = async (source: SourceMapPictureSource) => `${await endpoint(source.endpoint)}${source.path}`;

/** A game's wiki list at `page`: from memory when fetched in the last day, else from its wiki, asked once at a time. */
async function mapList(source: SourceMapPictureSource, page: string): Promise<ParsedMapList> {
    const now = Date.now();
    const have = kept.get(page);
    if (have && now - have.at < ("error" in have ? FAILURE_MS : KEEP_MS)) {
        if ("error" in have) throw have.error;
        return have.value;
    }
    let pending = inFlight.get(page);
    if (!pending) {
        pending = load(source, page)
            .then((value) => { kept.set(page, { at: Date.now(), value }); return value; })
            .catch((error: Error) => { kept.set(page, { at: Date.now(), error }); throw error; })
            .finally(() => inFlight.delete(page));
        inFlight.set(page, pending);
    }
    return pending;
}

/** Who a game's map pictures are from, and the maps' real names. */
export async function mapPictures(source: SourceMapPictureSource): Promise<SourceMapPictures> {
    const page = await pageOf(source);
    return { source: { name: source.name, url: page }, titles: (await mapList(source, page)).titles };
}

/** A map's picture from the game's wiki as a data: address, or null when the wiki shows none for it. */
export async function wikiMapPicture(source: SourceMapPictureSource, map: string): Promise<string | null> {
    const page = await pageOf(source);
    const { pictures } = await mapList(source, page);
    const file = map.toLowerCase();
    return Object.hasOwn(pictures, file) ? servedPicture(pictures[file], [new URL(page).host], source.name) : null;
}
