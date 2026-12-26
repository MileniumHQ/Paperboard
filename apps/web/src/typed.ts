// What the keys that a phone's keyboard lacks send, and typing with Ctrl or Alt held.
export type Named = "esc" | "tab" | "up" | "down" | "left" | "right" | "home" | "end" | "pageUp" | "pageDown";
export interface Held {
    ctrl: boolean;
    alt: boolean;
}
export const NOTHING: Held = { ctrl: false, alt: false };

const FINAL: Partial<Record<Named, string>> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };

/** What a key sends. `application`: a program asked for the cursor keys in their other form. */
export function bytesOfKey(key: Named, application: boolean, held = NOTHING): string {
    if (key === "esc") return "\x1b";
    if (key === "tab") return held.alt ? "\x1b\t" : "\t";
    const with_ = 1 + (held.alt ? 2 : 0) + (held.ctrl ? 4 : 0);
    if (!FINAL[key]) return `\x1b[${key === "pageUp" ? 5 : 6}${with_ > 1 ? `;${with_}` : ""}~`;
    return with_ > 1 ? `\x1b[1;${with_}${FINAL[key]}` : `\x1b${application ? "O" : "["}${FINAL[key]}`;
}

/** What's typed with Ctrl or Alt held, or nothing when they don't go with it: a paste, or a key that isn't a character. */
export function typedWith(text: string, held: Held): string | undefined {
    if ((!held.ctrl && !held.alt) || [...text].length !== 1 || text < " " || text === "\x7f") return;
    const control = text === " " ? "\0" : text === "?" ? "\x7f" : /^[@-_a-z]$/.test(text) ? String.fromCharCode(text.charCodeAt(0) & 0x1f) : text;
    return (held.alt ? "\x1b" : "") + (held.ctrl ? control : text);
}
