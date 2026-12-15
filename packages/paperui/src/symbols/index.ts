// Symbols, and the lists a symbol picker offers: every Material icon the
// bundled font draws and every emoji the systems' emoji fonts draw. The lists
// are megabyte-sized together, so they load on first use, not with the page.
// scripts/make-symbol-data.py writes them; its header says why the emoji stop
// where they do.
import { currentLanguage, type Language } from "@mileniumhq/paperapi/strings";

export {
    formatSymbol,
    isEmoji,
    isIconName,
    isMonogram,
    isSymbol,
    MONOGRAM_LENGTH,
    parseSymbol,
    type PaperSymbol,
    type PaperSymbolParts,
} from "@mileniumhq/paperapi/symbol";

/** The emoji sections, in Unicode's order. */
export type EmojiGroupId =
    | "smileys-emotion"
    | "people-body"
    | "animals-nature"
    | "food-drink"
    | "travel-places"
    | "activities"
    | "objects"
    | "symbols"
    | "flags";

export interface EmojiEntry {
    readonly emoji: string;
    /** Its name in the language asked for ("waving hand"). */
    readonly label: string;
    /** Lowercase words to search, in the same language, apart from the label's. */
    readonly keywords: string;
    /** The same emoji in the five skin tones, lightest first, when it has them. */
    readonly tones?: readonly string[];
}

export interface EmojiGroup {
    readonly id: EmojiGroupId;
    readonly emoji: readonly EmojiEntry[];
}

/** Google Fonts' icon categories. */
export type MaterialIconCategory =
    | "actions"
    | "activities"
    | "android"
    | "audio-video"
    | "business"
    | "communicate"
    | "hardware"
    | "home"
    | "household"
    | "images"
    | "maps"
    | "privacy"
    | "social"
    | "text"
    | "transit"
    | "travel"
    | "ui-actions";

export interface MaterialIcon {
    /** The name PaperIcon draws it by ("laptop_mac"). */
    readonly name: string;
    /** Lowercase English words to search, apart from the name's. */
    readonly keywords: string;
    readonly categories: readonly MaterialIconCategory[];
}

type EmojiRow = [emoji: string, label: string, keywords: string, tones?: string[]];
type IconRow = [name: string, keywords: string, categories: MaterialIconCategory[]];

// read as text and parsed here: JSON.parse is quicker than the same data as
// script, and the compiler never reads a megabyte of literal
const EMOJI_FILES: Record<Language, () => Promise<{ default: string }>> = {
    en: () => import("./data/emoji.en.json?raw"),
    "es-419": () => import("./data/emoji.es-419.json?raw"),
    "fr-CA": () => import("./data/emoji.fr-CA.json?raw"),
};

/** Load once, share the load, and try again after a failed one. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
    let loading: Promise<T> | undefined;
    return () => {
        loading ??= load().catch((error: unknown) => {
            loading = undefined;
            throw error;
        });
        return loading;
    };
}

const emojiLoads = new Map<Language, () => Promise<readonly EmojiGroup[]>>();

/** Every emoji, by section, named in `language` (Paperboard's language unless said). */
export function loadEmoji(language: Language = currentLanguage()): Promise<readonly EmojiGroup[]> {
    let load = emojiLoads.get(language);
    if (!load) {
        load = once(async () => {
            const groups = JSON.parse((await EMOJI_FILES[language]()).default) as { id: EmojiGroupId; emoji: EmojiRow[] }[];
            return groups.map((group) => ({
                id: group.id,
                emoji: group.emoji.map(([emoji, label, keywords, tones]) => (tones ? { emoji, label, keywords, tones } : { emoji, label, keywords })),
            }));
        });
        emojiLoads.set(language, load);
    }
    return load();
}

/** Every Material icon PaperIcon draws, the most used first, as Google Fonts orders them. */
export const loadMaterialIcons: () => Promise<readonly MaterialIcon[]> = once(async () => {
    const rows = JSON.parse((await import("./data/icons.json?raw")).default) as IconRow[];
    return rows.map(([name, keywords, categories]) => ({ name, keywords, categories }));
});
