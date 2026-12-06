import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { STILLS } from "../src/site/learn/world/stills.ts";
import { worldFingerprint } from "./world-fingerprint.mjs";

// Draws the learn pages' worlds as stills (public/renders/world-*.png) with
// their own live renderer (src/site/learn/world/), for pages that can't draw
// them: no scripts, no WebGL. Each is recorded in renders.json with the
// fingerprint of what it was drawn from (world-fingerprint.mjs); the build
// fails while one differs.
// Run with bun after changing a world, its models or the renderer:
//   bun run worlds

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// pixels to a block: the chapters' and wide stills fill the largest
// responsive copy (RENDER_WIDTHS, 1600), Ash's portrait three times its 16px
const BLOCKS = { "world-wide": 64, "world-ash": 57.6 };
const CHAPTER_BLOCK = 115;

const bundle = await Bun.build({ entrypoints: [join(root, "scripts/renders/worlds.ts")], format: "iife", target: "browser" });
if (!bundle.success) throw new Error(`render: the worlds' script failed to build: ${bundle.logs.join("\n")}`);
const script = await bundle.outputs[0].text();

// SwiftShader, as scripts/render-models.mjs: the same pixels on every machine
const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: ["--force-color-profile=srgb", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
try {
    const manifest = join(root, "src", "site", "landing", "renders.json");
    const sizes = JSON.parse(await readFile(manifest, "utf8"));
    const page = await browser.newPage();
    const failures = [];
    page.on("pageerror", (error) => failures.push(error.message));
    await page.setContent("<!doctype html><body></body>");
    await page.addScriptTag({ content: script });
    for (const still of STILLS) {
        const block = BLOCKS[still.name] ?? CHAPTER_BLOCK;
        const data = await page.evaluate(([name, size]) => window.renderWorld(name, size), [still.name, block]);
        if (failures.length) throw new Error(`render: ${still.name} failed: ${failures.join("; ")}`);
        const { data: png, info } = await sharp(Buffer.from(data.split(",")[1], "base64"))
            .png({ compressionLevel: 9 })
            .toBuffer({ resolveWithObject: true });
        await writeFile(join(root, "public", "renders", `${still.name}.png`), png);
        sizes[still.name] = { width: info.width, height: info.height, world: worldFingerprint(still.name) };
        console.log(`rendered ${still.name} (${info.width} x ${info.height})`);
    }
    await writeFile(manifest, `${JSON.stringify(sizes, null, 4)}\n`);
} finally {
    await browser.close();
}
