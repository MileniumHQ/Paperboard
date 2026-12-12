// A stage shows the panels as they are in the checkout, so it builds what
// changed since its last build first: the shared libraries the panels are
// built against, then each panel whose source is newer than its dist (every
// panel once a library was rebuilt). The app itself runs from source.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { REPO_DIR } from "./repo";

const LIBRARIES = ["packages/paperapi", "packages/paperui"].map((dir) => path.join(REPO_DIR, dir));
const SOURCES = ["src", "package.json", "vite.config.ts", "index.html"];

function newest(file: string): number {
    if (!fs.existsSync(file)) return 0;
    const stat = fs.statSync(file);
    if (!stat.isDirectory()) return stat.mtimeMs;
    let latest = stat.mtimeMs;
    for (const entry of fs.readdirSync(file)) latest = Math.max(latest, newest(path.join(file, entry)));
    return latest;
}

function stale(dir: string): boolean {
    const built = newest(path.join(dir, "dist"));
    return built === 0 || SOURCES.some((source) => newest(path.join(dir, source)) > built);
}

function build(dir: string): void {
    console.error(`shotkit: building ${path.relative(REPO_DIR, dir)}`);
    const built = spawnSync("bun", ["run", "build"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    if (built.error) throw built.error;
    if (built.status !== 0) throw new Error(`Building ${path.relative(REPO_DIR, dir)} failed (exit ${built.status}); run \`bun run build\` there to see why`);
}

/** builds the libraries and the panels in `panelDirs` that changed since they were last built */
export function ensureBuilt(panelDirs: string[]): void {
    const libraries = LIBRARIES.filter(stale);
    for (const library of libraries) build(library);
    for (const panel of panelDirs) {
        if (!fs.existsSync(path.join(panel, "package.json"))) continue;
        if (libraries.length > 0 || stale(panel)) build(panel);
    }
}
