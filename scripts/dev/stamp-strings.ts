#!/usr/bin/env bun
// bun run strings:stamp [package dir]...
// Records in each package's lang/stamps.jsonc what its strings are now, once
// they are translated, so the strings check (scripts/gate/check-strings.ts)
// can tell when English changes and a translation falls behind. With no
// package named, it stamps every package with a lang/en.jsonc.
//
// It refuses a string whose English changed while a translation stayed the
// same: that translation still says the old thing. When it is still right
// (a fixed typo in English), name the key with --keep <key>.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { STAMP_LANGUAGES, checkTranslation, fingerprint, keysOf, readLanguages, readStamps, valueAt, writeStamps } from "../gate/check-strings";

const ROOT = join(import.meta.dir, "..", "..");

function packages(): string[] {
    const dirs = ["apps/daemon", "apps/paperboard", "packages/paperapi", "packages/paperui", "packages/create-panel/template"];
    for (const name of readdirSync(join(ROOT, "panels"))) dirs.push(`panels/${name}`);
    return dirs.filter((dir) => existsSync(join(ROOT, dir, "lang", "en.jsonc")));
}

const args = process.argv.slice(2);
const keep = new Set<string>();
const dirs: string[] = [];
for (let i = 0; i < args.length; i++) {
    if (args[i] === "--keep") keep.add(args[++i] ?? "");
    else dirs.push(args[i]!);
}

let failed = false;
for (const dir of dirs.length ? dirs : packages()) {
    const langDir = join(ROOT, dir, "lang");
    const trees = readLanguages(langDir);
    const problems = STAMP_LANGUAGES.slice(1).flatMap((language, i) => checkTranslation(trees[0]!, trees[i + 1]!, language).map((m) => `${language}: ${m}`));
    const stamps = readStamps(langDir);
    const next = new Map<string, string[]>();
    for (const key of [...keysOf(trees[0]!)].sort()) {
        const now = trees.map((tree) => fingerprint(valueAt(tree, key)));
        const before = stamps.get(key);
        if (before && before[0] !== now[0] && !keep.has(key)) {
            const behind = STAMP_LANGUAGES.filter((_, i) => i > 0 && before[i] === now[i]);
            if (behind.length) problems.push(`"${key}" changed in English, but not in ${behind.join(", ")}: translate it, or pass --keep ${key} if it is still right`);
        }
        next.set(key, now);
    }
    if (problems.length) {
        failed = true;
        console.error(`${relative(ROOT, langDir)}: not stamped`);
        for (const problem of problems) console.error(`  ${problem}`);
        continue;
    }
    writeFileSync(join(langDir, "stamps.jsonc"), writeStamps(next));
    console.log(`${relative(ROOT, langDir)}/stamps.jsonc: ${next.size} strings`);
}
process.exit(failed ? 1 : 0);
