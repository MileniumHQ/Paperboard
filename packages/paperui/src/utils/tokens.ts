/** Token overrides: names as getVarCss takes them (`uigap`, `paper-uigap` or `--paper-uigap`). */
export type PaperTokens = Record<string, string | number>;

/** Token overrides as inline custom properties: `{ uigap: "16px" }` gives `{ "--paper-uigap": "16px" }`.
 *  A number is written as it is, so lengths need their unit. */
export function tokenStyle(tokens: PaperTokens | undefined): Record<string, string> {
    const style: Record<string, string> = {};
    if (!tokens) return style;
    for (const [name, value] of Object.entries(tokens)) {
        const property = name.startsWith("--") ? name : name.startsWith("paper-") ? `--${name}` : `--paper-${name}`;
        style[property] = String(value);
    }
    return style;
}
