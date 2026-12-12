// Node loads this file itself (a Vite config imports it), so it imports
// nothing; a published package gives Node its build in dist/.

/**
 * Lets a Vite build import lang/*.jsonc files (comments and all) the way Bun
 * does on its own: add it to the page's plugins.
 */
export function paperStrings() {
    return {
        name: "paperapi:jsonc",
        enforce: "pre" as const,
        transform(code: string, id: string) {
            if (!id.endsWith(".jsonc")) return undefined;
            return { code: `export default ${JSON.stringify(parseJsonc(code))};`, map: null };
        },
    };
}

/**
 * Reads JSON that may hold comments (`//` and `/* *\/`) and a comma before a
 * closing bracket, as lang/*.jsonc files do.
 */
export function parseJsonc(text: string): unknown {
    let out = "";
    // a comma waits until the next value shows it isn't the last in its bracket
    let comma = false;
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === "/" && text[i + 1] === "/") {
            while (i < text.length && text[i] !== "\n") i++;
            continue;
        }
        if (c === "/" && text[i + 1] === "*") {
            const end = text.indexOf("*/", i + 2);
            if (end < 0) throw new SyntaxError("A /* comment is never closed");
            i = end + 2;
            continue;
        }
        if (/\s/.test(c)) {
            out += c;
            i++;
            continue;
        }
        if (comma && c !== "}" && c !== "]") out += ",";
        comma = c === ",";
        if (c === '"') {
            const start = i++;
            while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
            out += text.slice(start, ++i);
        } else {
            if (!comma) out += c;
            i++;
        }
    }
    return JSON.parse(out);
}
