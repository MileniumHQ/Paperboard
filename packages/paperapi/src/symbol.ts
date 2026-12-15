// A symbol someone picked to stand for a thing: a Material icon, an emoji,
// or a monogram of a few letters. It is kept as one string so it fits
// anywhere a name is kept (a setting, a field, an icon prop):
//   "laptop_mac"      a Material symbol, by its name
//   "emoji:🦊"        one emoji, drawn by the system's emoji font
//   "monogram:PB"     up to three letters or digits
// A bare name is an icon so every icon name kept before symbols existed
// (a computer's icon among them) reads as one unchanged.

/** A symbol kept as a string: an icon's name, `emoji:` and an emoji, or `monogram:` and its letters. */
export type PaperSymbol = string;

export type PaperSymbolParts =
    | { kind: "icon"; name: string }
    | { kind: "emoji"; emoji: string }
    | { kind: "monogram"; text: string };

/** The most letters a monogram holds. */
export const MONOGRAM_LENGTH = 3;

const EMOJI_PREFIX = "emoji:";
const MONOGRAM_PREFIX = "monogram:";
// Material symbol names are lowercase words joined by underscores ("10k", "laptop_mac")
const ICON_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
// a letter or digit with its accents, in any script
const LETTER = /^[\p{L}\p{N}]\p{M}*$/u;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function split(text: string): string[] {
    return Array.from(graphemes.segment(text), (part) => part.segment);
}

/** Whether `text` is one emoji (one character as people see it, skin tones and joined sequences included). */
export function isEmoji(text: string): boolean {
    const parts = split(text);
    return parts.length === 1 && PICTOGRAPHIC.test(parts[0]!);
}

/** Whether `text` is a monogram: one to {@link MONOGRAM_LENGTH} letters or digits, in any script. */
export function isMonogram(text: string): boolean {
    const parts = split(text);
    return parts.length >= 1 && parts.length <= MONOGRAM_LENGTH && parts.every((part) => LETTER.test(part));
}

/** Whether `name` has the shape of a Material symbol name. It may still name no symbol the font has. */
export function isIconName(name: string): boolean {
    return ICON_NAME.test(name);
}

function partsOf(value: string): PaperSymbolParts | null {
    if (value.startsWith(EMOJI_PREFIX)) {
        const emoji = value.slice(EMOJI_PREFIX.length);
        return isEmoji(emoji) ? { kind: "emoji", emoji } : null;
    }
    if (value.startsWith(MONOGRAM_PREFIX)) {
        const text = value.slice(MONOGRAM_PREFIX.length);
        return isMonogram(text) ? { kind: "monogram", text } : null;
    }
    return isIconName(value) ? { kind: "icon", name: value } : null;
}

/** Whether `value` is a well-formed symbol. Use it on a symbol read from outside (a file, a peer). */
export function isSymbol(value: unknown): value is PaperSymbol {
    return typeof value === "string" && partsOf(value) !== null;
}

/** What a symbol is. Throws on a malformed one: check one from outside with {@link isSymbol} first. */
export function parseSymbol(value: PaperSymbol): PaperSymbolParts {
    const parts = partsOf(value);
    if (!parts) throw new Error(`Not a symbol: ${JSON.stringify(value)}`);
    return parts;
}

/** The string a symbol is kept as. Throws when its emoji, monogram or name is malformed. */
export function formatSymbol(parts: PaperSymbolParts): PaperSymbol {
    switch (parts.kind) {
        case "icon":
            if (isIconName(parts.name)) return parts.name;
            break;
        case "emoji":
            if (isEmoji(parts.emoji)) return EMOJI_PREFIX + parts.emoji;
            break;
        case "monogram":
            if (isMonogram(parts.text)) return MONOGRAM_PREFIX + parts.text;
            break;
    }
    throw new Error(`Not a symbol: ${JSON.stringify(parts)}`);
}
