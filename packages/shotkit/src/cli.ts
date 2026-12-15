#!/usr/bin/env bun
// bun run shot <scene|group|all>…   screenshots of scenes, in any language and theme
// bun run shot --list               every scene there is
// bun run stage <group>             a group's stage that stays up, to look around in a browser
//
// See packages/shotkit/README.md.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { LANGUAGES } from "@mileniumhq/paperapi/strings";
import { openCamera } from "./camera";
import { DEFAULT_NOW, DEFAULT_TIME_ZONE, NOW_ENV } from "./clock";
import { findScenes, pickScenes, type FoundScene } from "./scenes";
import { startStage } from "./stage";

const USAGE = `Usage:
  bun run shot <scene|group|all>… [options]   take screenshots
  bun run shot --list                         list the scenes
  bun run stage <group>                       start a group's stage (its prepare() run) and keep it up

Options:
  --locale <l,…>     languages, BCP 47 (default en)
  --theme <t>        light, dark or both (default both)
  --out <dir>        where the PNGs go (default a folder in the temp dir)
  --size <WxH>       the window in CSS pixels (default the scene's, else 1440x900)
  --scale <n>        device pixels per CSS pixel (default the scene's, else 1)
  --store            write the store screenshots among the scenes over the panel's store/<n>-<theme>.png
                     (store/<language>/<n>-<theme>.png in another language)
  --verbose          print what Paperboard prints`;

// English's store screenshots are the manifest's, store/<n>-<theme>.png, and
// each other language's are the same names in store/<language>/
const STORE_LANGUAGES: string[] = Object.keys(LANGUAGES);
const storeFolder = (locale: string): string[] => (locale === "en" ? [] : [locale]);

function fail(message: string): never {
    console.error(`shotkit: ${message}`);
    process.exit(1);
}

const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        list: { type: "boolean" },
        locale: { type: "string", default: "en" },
        theme: { type: "string", default: "both" },
        out: { type: "string" },
        size: { type: "string" },
        scale: { type: "string" },
        store: { type: "boolean" },
        verbose: { type: "boolean" },
        help: { type: "boolean", short: "h" },
    },
});
const [command, ...rest] = positionals;
if (flags.help || !command) {
    console.log(USAGE);
    process.exit(0);
}

const locales = flags.locale!.split(",").map((l) => l.trim()).filter(Boolean);
const themes = flags.theme === "both" ? (["light", "dark"] as const) : flags.theme === "light" || flags.theme === "dark" ? ([flags.theme] as const) : fail(`--theme is light, dark or both, not "${flags.theme}"`);
const now = process.env[NOW_ENV] ? Number(process.env[NOW_ENV]) : DEFAULT_NOW;
const size = flags.size ? /^(\d+)x(\d+)$/.exec(flags.size) ?? fail(`--size is WxH, like 1440x900, not "${flags.size}"`) : null;
const scale = flags.scale ? Number(flags.scale) : undefined;
if (scale !== undefined && !(scale > 0)) fail(`--scale is a number above 0, not "${flags.scale}"`);

async function shoot(patterns: string[]): Promise<void> {
    const all = await findScenes();
    if (flags.list) {
        for (const found of all) console.log(`${found.name.padEnd(32)} ${found.scene.about}`);
        return;
    }
    if (patterns.length === 0) fail("say which scenes: a name, a group, or all (`bun run shot --list` lists them)");
    // with --store, a group or all means its store screenshots; a scene named alone must be one
    const picked = pickScenes(all, patterns);
    const isStore = (found: FoundScene) => found.scene.store !== undefined && found.panelDir !== null;
    const scenes = flags.store ? picked.filter((found) => isStore(found) || patterns.includes(found.name)) : picked;
    if (flags.store) {
        const notStore = scenes.filter((found) => !isStore(found));
        if (notStore.length > 0) fail(`--store takes only store screenshots; these aren't: ${notStore.map((s) => s.name).join(", ")}`);
        if (scenes.length === 0) fail(`no store screenshots in ${patterns.join(" ")}`);
        const unwritten = locales.filter((locale) => !STORE_LANGUAGES.includes(locale));
        if (unwritten.length > 0) fail(`store screenshots are in ${STORE_LANGUAGES.join(", ")}, not ${unwritten.join(", ")}`);
        if (size || scale) fail("store screenshots are taken at the scene's own size");
        // the store shows the manifest's alt under each screenshot, so it must say what the scene shows
        for (const found of scenes) {
            const manifest = JSON.parse(fs.readFileSync(path.join(found.panelDir!, "manifest.json"), "utf8"));
            const alt = manifest.store?.screenshots?.[found.scene.store! - 1]?.alt;
            if (alt === undefined) fail(`${found.name} is store screenshot ${found.scene.store}, but the manifest has no store.screenshots[${found.scene.store! - 1}]`);
            if (alt !== found.scene.about) fail(`${found.name}: the manifest's alt "${alt}" doesn't match the scene's about "${found.scene.about}"`);
        }
    }
    const out = flags.out ? path.resolve(flags.out) : fs.mkdtempSync(path.join(os.tmpdir(), "shots-"));
    const taken: string[] = [];
    // each panel's scenes on a stage of their own, so what one prepare()
    // writes (Home, the home folder) is never another's; and each language
    // on its own, since a stage signs in one browser
    const staged = scenes.map(withSceneData);
    const groups = [...new Set(staged.map((s) => s.shots))];
    for (const locale of locales) {
        for (const shots of groups) {
            const group = staged.filter((s) => s.shots === shots);
            console.error(`shotkit: starting a stage for ${group[0]!.group} (${locale})…`);
            const stage = await startStage({ now, locale, shots, onOutput: flags.verbose ? (line) => console.error(`  ${line}`) : undefined });
            try {
                const camera = await openCamera(stage, { locale, now, timeZone: DEFAULT_TIME_ZONE });
                try {
                    for (const found of group) {
                        for (const theme of themes) {
                            const file = flags.store ? path.join(found.panelDir!, "store", ...storeFolder(locale), `${found.scene.store}-${theme}.png`) : path.join(out, locale, `${found.group}-${found.sceneName}-${theme}.png`);
                            console.error(`shotkit: ${found.name} (${locale}, ${theme})`);
                            const png = await camera.take(found, theme, { width: size ? Number(size[1]) : undefined, height: size ? Number(size[2]) : undefined, scale }).catch((err: Error & { screenshot?: Buffer }) => {
                                let shown = "";
                                if (err.screenshot) {
                                    const failed = path.join(out, locale, `${found.group}-${found.sceneName}-${theme}-failed.png`);
                                    fs.mkdirSync(path.dirname(failed), { recursive: true });
                                    fs.writeFileSync(failed, err.screenshot);
                                    shown = `\nWhat it showed: ${failed}`;
                                }
                                throw new Error(`${found.name} (${locale}, ${theme}): ${err.message}${shown}`);
                            });
                            fs.mkdirSync(path.dirname(file), { recursive: true });
                            fs.writeFileSync(file, png);
                            taken.push(file);
                            console.log(file);
                        }
                    }
                } finally {
                    await camera.close();
                }
            } finally {
                await stage.stop();
            }
        }
    }
    console.error(`shotkit: ${taken.length} screenshot${taken.length === 1 ? "" : "s"}${flags.store ? "" : ` in ${out}`}`);
}

// The camera groups by Shots identity. Give a scene with its own seed a
// separate stage so its changes never reach the rest of the group.
function withSceneData(found: FoundScene): FoundScene {
    const { shots, scene } = found;
    if (!scene.prepare) return found;
    return {
        ...found,
        shots: {
            ...shots,
            async prepare(stage) {
                await shots.prepare?.(stage);
                await scene.prepare?.(stage);
            },
        },
    };
}

async function stay(patterns: string[]): Promise<void> {
    if (patterns.length !== 1) fail("say whose stage: a panel's group (`bun run stage terminal`) or app");
    const picked = pickScenes(await findScenes(), patterns);
    const first = picked[0]!;
    const shots = patterns[0] === first.name ? withSceneData(first).shots : first.shots;
    if (picked.some((found) => found.shots !== first.shots)) fail("a stage is one group's: name one");
    if (locales.length !== 1) fail("a stage is in one language: --locale names one");
    const stage = await startStage({ now, locale: locales[0]!, shots, onOutput: flags.verbose ? (line) => console.error(`  ${line}`) : undefined });
    console.log(`Stage up in ${stage.dataDir}`);
    console.log(`Sign in (works once): ${stage.signInUrl}`);
    console.log("In its console, window.paperboardDev opens panels, Settings and the Library. Ctrl+C stops it.");
    const stop = () => {
        stage.stop().then(() => process.exit(0), (err) => fail(String(err)));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await new Promise(() => {});
}

try {
    if (command === "shot") await shoot(rest);
    else if (command === "stage") await stay(rest);
    else fail(`unknown command "${command}"\n${USAGE}`);
} catch (err) {
    fail(err instanceof Error ? err.message : String(err));
}
