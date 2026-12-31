// Makes the folder `build`, which has all that Paperboard needs of the panel. This file comes with Paperboard: don't change it.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import manifest from "./manifest.json";

rmSync("build", { recursive: true, force: true });
mkdirSync("build");
const program = process.platform === "win32" ? "panel.exe" : "panel";
const built = Bun.spawnSync(["bun", "build", "--compile", "--minify", "panel.ts", "--outfile", `build/${program}`], { stdio: ["ignore", "inherit", "inherit"] });
if (!built.success) process.exit(1);
const icon = existsSync("icon.svg") ? "icon.png" : undefined;
if (icon) {
    // Or every panel would look like the next
    if (readFileSync("icon.svg", "utf8").includes("M210 250H590M210 400H590M210 550H430")) console.warn("icon.svg is still the one it began with: draw what this panel is about.");
    const { Resvg } = await import("@resvg/resvg-js");
    writeFileSync(`build/${icon}`, new Resvg(readFileSync("icon.svg", "utf8"), { fitTo: { mode: "width", value: 512 } }).render().asPng());
}
writeFileSync("build/manifest.json", JSON.stringify({ ...manifest, icon, program }, null, 4));
console.log(`Add it with import_panel: ${process.cwd()}/build`);
