import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// What a learn page's world still (src/site/learn/world/stills.ts) is drawn
// from, as a short hash: every source of the worlds and their renderer, the
// scripts that draw the stills, and the still's name. render-worlds.mjs
// records it beside each picture and prerender-site.mjs fails while they
// differ, so no change to a world or its drawing ships with an older still.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORLD = join(root, "src", "site", "learn", "world");
const SOURCES = [
    ...readdirSync(WORLD)
        .sort()
        .map((name) => join(WORLD, name)),
    join(root, "scripts", "render-worlds.mjs"),
    join(root, "scripts", "renders", "worlds.ts"),
];

/** The fingerprint of the still named `name`. */
export function worldFingerprint(name) {
    const hash = createHash("sha256");
    for (const file of SOURCES) {
        // paths and line endings as committed, whatever the system or checkout makes of them
        const path = relative(root, file).split(sep).join("/");
        hash.update(`${path}\n${readFileSync(file, "utf8").replaceAll("\r\n", "\n")}\n`);
    }
    hash.update(name);
    return hash.digest("hex").slice(0, 12);
}
