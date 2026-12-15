// Builder's rich text is PaperTokenInput's token text with its own names:
// a value shown in the text is a token. The page stores `{ value }`, the
// field edits `{ token }`; these turn one into the other.
import type { PaperTokenText } from "@mileniumhq/paperui";
import type { RichText } from "../lib/contract";

export function richTextToTokens(text: RichText): PaperTokenText {
    return text.map((segment) => ("text" in segment ? { text: segment.text } : { token: segment.value }));
}

export function tokensToRichText(text: PaperTokenText): RichText {
    return text.map((segment) => ("text" in segment ? { text: segment.text } : { value: segment.token }));
}
