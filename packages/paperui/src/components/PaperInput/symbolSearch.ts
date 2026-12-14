// What the symbol picker searches and names: the loaded icon and emoji lists,
// each with its words lowercased once, so a search on every keystroke only
// compares strings.
import { currentLanguage, type Language } from "@mileniumhq/paperapi/strings";
import { t } from "../../lang";
import { loadEmoji, loadMaterialIcons, parseSymbol, type EmojiEntry, type EmojiGroupId, type MaterialIcon, type PaperSymbol } from "../../symbols";

/** One thing the picker offers: an icon or an emoji, with the words it is found by. */
export interface SymbolChoice {
    /** what it draws as: an icon's name, or the emoji itself */
    readonly symbol: PaperSymbol;
    /** what it is called, in sentence case */
    readonly name: string;
    /** its name, lowercased, underscores as spaces */
    readonly title: string;
    /** its other words, lowercased */
    readonly words: string;
    /** an emoji's five skin tones, lightest first, as symbols */
    readonly tones?: readonly PaperSymbol[];
}

export interface SymbolSection {
    /** an emoji group, all the icons, or what a search found */
    readonly id: EmojiGroupId | "icons" | "results";
    readonly choices: readonly SymbolChoice[];
}

const sentence = (text: string, language: string) => text.charAt(0).toLocaleUpperCase(language) + text.slice(1);

/** An icon's name as words: "laptop_mac" is "Laptop mac". */
export const iconName = (name: string) => sentence(name.replaceAll("_", " "), "en");

const iconChoice = (icon: MaterialIcon): SymbolChoice => ({
    symbol: icon.name,
    name: iconName(icon.name),
    title: icon.name.replaceAll("_", " "),
    words: icon.keywords,
});

const emojiChoice = (entry: EmojiEntry, language: Language): SymbolChoice => ({
    symbol: `emoji:${entry.emoji}`,
    name: sentence(entry.label, language),
    title: entry.label.toLocaleLowerCase(language),
    words: entry.keywords,
    tones: entry.tones?.map((tone) => `emoji:${tone}`),
});

/** Every icon as a choice, the most used first. */
export const loadIconChoices = (() => {
    let loading: Promise<readonly SymbolChoice[]> | undefined;
    return () => {
        // loadMaterialIcons keeps its list; this keeps the choices made from it
        loading ??= loadMaterialIcons().then((icons) => icons.map(iconChoice), (error: unknown) => {
            loading = undefined;
            throw error;
        });
        return loading;
    };
})();

export interface EmojiChoices {
    readonly sections: readonly SymbolSection[];
    /** each emoji, and each of its tones, to the choice it belongs to */
    readonly bySymbol: ReadonlyMap<PaperSymbol, SymbolChoice>;
}

const emojiLoads = new Map<Language, Promise<EmojiChoices>>();

/** Every emoji as a choice, by section, named in `language`. */
export function loadEmojiChoices(language: Language = currentLanguage()): Promise<EmojiChoices> {
    let loading = emojiLoads.get(language);
    if (!loading) {
        loading = loadEmoji(language).then((groups) => {
            const bySymbol = new Map<PaperSymbol, SymbolChoice>();
            const sections = groups.map((group) => ({
                id: group.id,
                choices: group.emoji.map((entry) => {
                    const choice = emojiChoice(entry, language);
                    bySymbol.set(choice.symbol, choice);
                    for (const tone of choice.tones ?? []) bySymbol.set(tone, choice);
                    return choice;
                }),
            }));
            return { sections, bySymbol };
        }, (error: unknown) => {
            emojiLoads.delete(language);
            throw error;
        });
        emojiLoads.set(language, loading);
    }
    return loading;
}

const loadIconMap = (() => {
    let loading: Promise<ReadonlyMap<PaperSymbol, SymbolChoice>> | undefined;
    return () => {
        loading ??= loadIconChoices().then(
            (choices) => new Map(choices.map((choice) => [choice.symbol, choice])),
            (error: unknown) => {
                loading = undefined;
                throw error;
            },
        );
        return loading;
    };
})();

/**
 * What a field shows for a symbol: a monogram at once; an icon's name once the
 * icon list has loaded (undefined if the name is not in the list); an emoji's
 * name once the emoji list has loaded (a generic label for unlisted emoji).
 */
export function symbolName(symbol: PaperSymbol, language: Language = currentLanguage()): string | Promise<string | undefined> {
    const parts = parseSymbol(symbol);
    if (parts.kind === "icon") {
        return loadIconMap().then((bySymbol) => bySymbol.get(symbol)?.name);
    }
    // its letters are already in the field's icon
    if (parts.kind === "monogram") return t("symbolInput.tabs.monogram");
    return loadEmojiChoices(language).then(({ bySymbol }) => bySymbol.get(symbol)?.name ?? t("symbolInput.tabs.emoji"));
}

/** A search's words: lowercase, underscores as spaces, one space between words. */
export const searchWords = (query: string, language: string = currentLanguage()) =>
    query.toLocaleLowerCase(language).replaceAll("_", " ").trim().split(/\s+/).filter(Boolean);

// how well a choice matches, best first; a choice none of them fits is left out
const Rank = { Exact: 0, NameStart: 1, NameWord: 2, NameAnywhere: 3, WordStart: 4, Anywhere: 5 } as const;
type Rank = (typeof Rank)[keyof typeof Rank];

function rankSingle(choice: SymbolChoice, word: string, spaceWord: string): Rank | undefined {
    const title = choice.title;
    if (title === word) return Rank.Exact;
    if (title.startsWith(word)) return Rank.NameStart;
    if (title.includes(spaceWord)) return Rank.NameWord;
    if (title.includes(word)) return Rank.NameAnywhere;
    const words = choice.words;
    if (words.startsWith(word) || words.includes(spaceWord)) return Rank.WordStart;
    return words.includes(word) ? Rank.Anywhere : undefined;
}

function rankMulti(choice: SymbolChoice, phrase: string, spacePhrase: string, words: readonly string[], spaceWords: readonly string[]): Rank | undefined {
    const title = choice.title;
    if (title === phrase) return Rank.Exact;
    if (title.startsWith(phrase)) return Rank.NameStart;
    if (title.includes(spacePhrase)) return Rank.NameWord;
    if (title.includes(phrase)) return Rank.NameAnywhere;
    // every word of the search starts a word of the name or the keywords
    let anywhere = false;
    const kw = choice.words;
    for (let i = 0; i < words.length; i++) {
        const word = words[i]!;
        const spaceWord = spaceWords[i]!;
        if (title.startsWith(word) || title.includes(spaceWord) || kw.startsWith(word) || kw.includes(spaceWord)) continue;
        if (!title.includes(word) && !kw.includes(word)) return undefined;
        anywhere = true;
    }
    return anywhere ? Rank.Anywhere : Rank.WordStart;
}

/**
 * The choices a search finds, the best matches first: the name itself, then
 * names that start with it, then a word of the name, then the keywords. Ties
 * keep the list's own order (the most used icons first).
 */
export function searchChoices(choices: readonly SymbolChoice[], query: string, language?: string): SymbolChoice[] {
    const words = searchWords(query, language);
    if (!words.length) return [...choices];
    const ranked: SymbolChoice[][] = [[], [], [], [], [], []];
    if (words.length === 1) {
        const word = words[0]!;
        const spaceWord = ` ${word}`;
        for (let i = 0; i < choices.length; i++) {
            const choice = choices[i]!;
            const at = rankSingle(choice, word, spaceWord);
            if (at !== undefined) ranked[at]!.push(choice);
        }
    } else {
        const phrase = words.join(" ");
        const spacePhrase = ` ${phrase}`;
        const spaceWords = words.map((word) => ` ${word}`);
        for (let i = 0; i < choices.length; i++) {
            const choice = choices[i]!;
            const at = rankMulti(choice, phrase, spacePhrase, words, spaceWords);
            if (at !== undefined) ranked[at]!.push(choice);
        }
    }
    return ranked.flat();
}
