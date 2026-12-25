import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { infoPlist, neededGlibc, packagerConfig, type PackageType } from "./native";
import { assetFileName, isReleaseVersion, paperboardPackages, type Target } from "./publishLib";

const APP = join(import.meta.dir, "..", "..", "apps", "paperboard");

// TODO(remove after v0.6): v0.5's configuration goes with it, and these with that.
// A package takes the place of the installed one by these: the uninstall key and
// the MSI's upgrade code come from appId, the folders from productName.
describe("a new package takes the place of v0.5's", () => {
    const old = Bun.YAML.parse(readFileSync(join(APP, "electron-builder.yml"), "utf8")) as Record<string, any>;
    const of = (target: Target, type: PackageType) => packagerConfig(target, type, "out") as Record<string, any>;

    test("the names and IDs are the same", () => {
        const now = of("windows-x64", "exe");
        for (const key of ["appId", "productName"]) expect(now[key]).toBe(old[key]);
        expect(now.win.executableName).toBe(old.win.executableName);
        for (const key of ["shortcutName", "uninstallDisplayName"]) expect(now.nsis[key]).toBe(old.nsis[key].replace("${productName}", old.productName));
        expect(now.nsis.createDesktopShortcut).toBe(old.nsis.createDesktopShortcut);
        // Whether it's installed for one person or for everyone
        for (const key of ["oneClick", "perMachine", "allowElevation", "guid"]) expect(now.nsis[key]).toBe(old.nsis[key]);
        expect(now.msi).toEqual({ oneClick: old.msi.oneClick, perMachine: old.msi.perMachine });
        for (const key of ["maintainer", "category", "synopsis", "description"]) expect(now.linux[key]).toBe(old.linux[key]);
        // electron-builder names the program and its folder in /opt by this
        expect(now.linux.executableName).toBe(old.linux.executableName);
        expect(infoPlist()).toContain(`<key>CFBundleIdentifier</key>\n    <string>${old.appId}</string>`);
        expect(infoPlist()).toContain(`<key>LSApplicationCategoryType</key>\n    <string>${old.mac.category}</string>`);
    });

    test("each package is made by the name it's published under", () => {
        const made = (target: Target, types: PackageType[]) => types.map((type) => of(target, type).artifactName).sort();
        const published = (target: Target) => [assetFileName("pb", target), ...paperboardPackages(target, "0.6.0").map((own) => own.releaseFile)].sort();
        for (const target of ["linux-x64", "linux-arm64"] as const) expect(made(target, ["AppImage", "deb", "rpm"])).toEqual(published(target));
        expect(made("windows-x64", ["exe", "msi"])).toEqual(published("windows-x64"));
    });
});

test("a release's version is three numbers", () => {
    expect(["0.6.0", "0.6.0-exp", "0.6", "v0.6.0"].map(isReleaseVersion)).toEqual([true, false, false, false]);
});

test("a program needs the newest glibc that it names", () => {
    const program = Buffer.from("\0GLIBC_2.9\0GLIBC_2.28\0GLIBC_2.2.5\0GLIBC_PRIVATE\0", "latin1");
    expect(neededGlibc(program)).toEqual([2, 28]);
});
