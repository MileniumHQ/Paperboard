import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

// A learn page's intro (StoryPanel.intro) prints a panel's glyph alone, the
// symbol of its icon without the tiles behind it. Every branding icon keeps
// its glyph in its own `layer-3` group (branding/icons/README.md); this
// writes that group, cropped to the glyph's own bounds, to
// src/site/learn/glyphs/<name>.svg, which the page inlines. Run it after a
// listed icon changes:
//   bun run glyphs
// The build fails while a written glyph no longer matches its icon.

export const GLYPHS = ["game-server"];

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const icons = resolve(site, "..", "..", "branding", "icons");
export const glyphsDir = join(site, "src", "site", "learn", "glyphs");

// rendered this many times over to find the bounds, to a quarter unit
const SCALE = 4;

/** The glyph of the branding icon `name`, as a standalone SVG cropped to it. */
export async function glyphFor(name) {
    const icon = await readFile(join(icons, `${name}.svg`), "utf8");
    const layer = icon.match(/<g id="layer-3">[\s\S]*?\n {2}<\/g>/)?.[0];
    if (!layer) throw new Error(`glyphs: branding/icons/${name}.svg has no layer-3 group`);
    const defs = icon.match(/<defs>[\s\S]*?<\/defs>/)?.[0] ?? "";
    const canvas = icon.match(/viewBox="0 0 (\d+) (\d+)"/);
    if (!canvas) throw new Error(`glyphs: branding/icons/${name}.svg has no 0-based viewBox`);
    const [width, height] = [Number(canvas[1]), Number(canvas[2])];
    const alone = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * SCALE}" height="${height * SCALE}" viewBox="0 0 ${width} ${height}">${defs}${layer}</svg>`;
    const { info } = await sharp(Buffer.from(alone))
        .ensureAlpha()
        .trim({ background: "#00000000", threshold: 0 })
        .toBuffer({ resolveWithObject: true });
    const box = [-info.trimOffsetLeft, -info.trimOffsetTop, info.width, info.height].map((value) => value / SCALE);
    if (box[2] <= 0 || box[3] <= 0) throw new Error(`glyphs: branding/icons/${name}.svg draws nothing in layer-3`);
    // without the group's id: MarketingGlyph draws the shapes twice, and a page can show several glyphs
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${box[2]}" height="${box[3]}" viewBox="${box.join(" ")}" fill="none">
  ${defs ? `${defs}\n  ` : ""}${layer.replace('<g id="layer-3">', "<g>")}
</svg>
`;
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
    for (const name of GLYPHS) {
        await writeFile(join(glyphsDir, `${name}.svg`), await glyphFor(name));
        console.log(`glyphs: branding/icons/${name}.svg -> src/site/learn/glyphs/${name}.svg`);
    }
}
