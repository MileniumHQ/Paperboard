import { resolve } from "node:path";

const paperuiRoot = resolve(import.meta.dirname, "../../packages/paperui");

// PaperUI's published entry is client-compiled, so both site builds resolve
// the library from source. The server and client must compile the same source
// so the CSS-module hashes and markup agree for hydration.
export const paperuiAlias = [
    {
        find: /^@mileniumhq\/paperui\/style\.css$/,
        replacement: resolve(paperuiRoot, "src/styles/styles.css"),
    },
    {
        // the brand page reads its colors from the palette source (?raw rides along)
        find: /^@mileniumhq\/paperui\/colors\.css(?=\?|$)/,
        replacement: resolve(paperuiRoot, "src/styles/colors.css"),
    },
    {
        find: /^@mileniumhq\/paperui\/marketing\/elements$/,
        replacement: resolve(paperuiRoot, "src/marketing/elements/index.ts"),
    },
    {
        find: /^@mileniumhq\/paperui\/marketing$/,
        replacement: resolve(paperuiRoot, "src/marketing/index.ts"),
    },
    {
        find: /^@mileniumhq\/paperui$/,
        replacement: resolve(paperuiRoot, "src/index.ts"),
    },
];
