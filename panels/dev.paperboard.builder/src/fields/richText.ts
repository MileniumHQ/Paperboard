// Builder's rich text is PaperTokenInput's token text with its own names:
// a value shown in the text is a token. The page stores `{ value }`, the
// field edits `{ token }`; these turn one into the other. A token the page
// doesn't declare (pasted from another page) stays as the text it reads as.
import type { PaperTokenText } from "@mileniumhq/paperui";
import type { RichText } from "../lib/contract";

export function richTextToTokens(text: RichText): PaperTokenText {
    return text.map((segment) => ("text" in segment ? { text: segment.text } : { token: segment.value }));
}

/** The field's text as the page keeps it; a token not in `declared` becomes its own text, `{name}`. */
export function tokensToRichText(text: PaperTokenText, declared: ReadonlySet<string>): RichText {
    const rich: RichText = [];
    for (const segment of text) {
        if ("token" in segment && declared.has(segment.token)) {
            rich.push({ value: segment.token });
            continue;
        }
        const words = "token" in segment ? `{${segment.token}}` : segment.text;
        const last = rich.at(-1);
        if (last && "text" in last) rich[rich.length - 1] = { text: last.text + words };
        else rich.push({ text: words });
    }
    return rich;
}
