// Builds everything that a release has for the system it runs on: the app in
// each of its packages, Papercrane by itself, and the panels. The release
// workflow runs it on each target's own runner; "Build binaries" does here.
//
// electron-builder makes the packages, as it did for v0.5. It's only given a
// folder with finished programs, so there's no Electron in them. The names,
// IDs, upgrade codes and scripts of each package stay the same with it, which
// is what lets a new version take the place of an old one.
import * as p from "@clack/prompts";
import AdmZip from "adm-zip";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import * as tar from "tar";
import type { Configuration } from "electron-builder";
import {
    ALL_TARGETS,
    APP_KEYS,
    archOf,
    assetFileName,
    isReleaseVersion,
    missingAppKeys,
    missingLinuxPackageTools,
    osOf,
    paperboardPackages,
    panelFileName,
    type Os,
    type Target,
} from "./publishLib";
import { APP_DIR, hashFile, mb, printTable, REPO_ROOT, sh, version } from "./common";
import { allPanels, packPanel } from "./panels";

const PACKAGE_DIR = join(import.meta.dir, "package");
const TARGET_DIR = process.env.CARGO_TARGET_DIR ?? join(REPO_ROOT, "target");
/** Where a release's files are once it's built, by the names they're published under. */
export const RELEASE_DIR = join(TARGET_DIR, "release-files");
const WORK_DIR = join(TARGET_DIR, "packaging");

/** The newest glibc that the Linux programs may need. */
const GLIBC = [2, 28] as const;
const BUILD_IMAGE = { x64: "quay.io/pypa/manylinux_2_28_x86_64", arm64: "quay.io/pypa/manylinux_2_28_aarch64" };

/** Where Paperboard Cloud and its pages are. A build without them has nothing of Cloud in it. */
const CLOUD = ["PAPERBOARD_CLOUD_URL", "PAPERBOARD_CLOUD_APP_URL"] as const;

const HOST_OS: Record<string, Os> = { linux: "linux", darwin: "macos", win32: "windows" };

export function hostTarget(): Target {
    const host = `${HOST_OS[process.platform]}-${process.arch}` as Target;
    if (!ALL_TARGETS.includes(host)) throw new Error(`Paperboard isn't made for ${process.platform} on ${process.arch}`);
    return host;
}

/** What an app was installed with, which it reads to update itself (apps/paperboard/src/update.rs). */
export type PackageType = "AppImage" | "deb" | "rpm" | "exe" | "msi" | "zip";

/** electron-builder's configuration. Everything that names a package or its place is as v0.5's electron-builder.yml has it. */
export function packagerConfig(target: Target, type: PackageType, output: string): Configuration {
    const file = type === "exe" ? `paperboard-${target}-setup.exe` : `paperboard-${target}.${type}`;
    const scripts = { afterInstall: join(PACKAGE_DIR, "after-install.sh"), afterRemove: join(PACKAGE_DIR, "after-remove.sh") };
    return {
        appId: "dev.paperboard.paperboard",
        productName: "Paperboard",
        copyright: "2026 Milenium",
        directories: { buildResources: join(APP_DIR, "assets"), output },
        artifactName: file,
        // It isn't in there, and electron-builder wants to know
        electronVersion: "1.0.0",
        npmRebuild: false,
        publish: null,
        // It starts in half the time that one with the default's does, and needs no FUSE 2, which newer systems lack
        toolsets: { appimage: "1.0.3" },
        win: { executableName: "paperboard", icon: join(APP_DIR, "assets/icon.ico") },
        nsis: {
            shortcutName: "Paperboard",
            uninstallDisplayName: "Paperboard",
            createDesktopShortcut: "always",
            installerIcon: join(APP_DIR, "assets/icon.ico"),
            uninstallerIcon: join(APP_DIR, "assets/icon.ico"),
            include: join(PACKAGE_DIR, "installer.nsh"),
        },
        msi: { oneClick: false, perMachine: true },
        linux: {
            icon: join(APP_DIR, "assets/icon.png"),
            maintainer: "Milenium <contact@paperboard.dev>",
            category: "Utility",
            synopsis: "Run and manage tools locally.",
            description: "Run and manage tools locally.",
            // What its windows say they are (apps/paperboard/src/shell.rs)
            desktop: { entry: { StartupWMClass: "paperboard" } },
        },
        deb: {
            ...scripts,
            depends: ["libxcb1", "libxkbcommon0", "libxkbcommon-x11-0", "libwayland-client0", "libfontconfig1", "libvulkan1", "xdg-utils"],
            recommends: ["mesa-vulkan-drivers"],
        },
        rpm: {
            ...scripts,
            // Fedora's name, or openSUSE's
            depends: [
                "(libxcb or libxcb1)",
                "(libxkbcommon or libxkbcommon0)",
                "(libxkbcommon-x11 or libxkbcommon-x11-0)",
                "(libwayland-client or libwayland-client0)",
                "(fontconfig or libfontconfig1)",
                "(vulkan-loader or libvulkan1)",
                "xdg-utils",
            ],
            fpm: ["--rpm-posttrans", scripts.afterInstall],
        },
    };
}

/** The keys that the build has, from where packages/online/build.rs reads them. */
function appKeys(): Record<string, string | undefined> {
    const file = join(APP_DIR, ".env.local");
    const kept = existsSync(file) ? readFileSync(file, "utf8") : "";
    return Object.fromEntries(APP_KEYS.map((key) => [key, process.env[key] ?? new RegExp(`^\\s*${key}\\s*=(.*)$`, "m").exec(kept)?.[1]]));
}

/** Builds the programs, and returns the folder with them. With `contained`, Linux's are built so that they start on older ones too. */
async function buildPrograms(target: Target, contained: boolean): Promise<string> {
    for (const dir of ["packages/paperapi", "packages/paperui", "apps/web"]) {
        await sh([process.execPath, "run", "build"], { cwd: join(REPO_ROOT, dir) });
    }
    const names = allPanels().map(({ manifest }) => manifest.program);
    const args = ["--release", "--locked", "--features", "daemon/page", ...["app", "daemon", ...names].flatMap((name) => ["-p", name])];
    if (osOf(target) !== "linux" || !contained) {
        await sh(["cargo", "build", ...args], { cwd: REPO_ROOT });
        return join(TARGET_DIR, "release");
    }
    // Apart from what this computer's own compiler makes
    const out = join(TARGET_DIR, "contained");
    mkdirSync(out, { recursive: true });
    const keys = [...APP_KEYS, ...CLOUD].flatMap((key) => (process.env[key] ? ["-e", key] : []));
    const mounts = ["-v", `${REPO_ROOT}:/src`, "-v", `${out}:/target`];
    await sh(["docker", "run", "--rm", ...keys, ...mounts, BUILD_IMAGE[archOf(target)], "bash", "/src/scripts/publish/package/build-linux.sh", ...args]);
    return join(out, "release");
}

/** The newest version of glibc that a program asks for. */
export function neededGlibc(program: Uint8Array): [number, number] {
    const found = [...Buffer.from(program).toString("latin1").matchAll(/GLIBC_2\.(\d+)/g)].map((match) => Number(match[1]));
    if (!found.length) throw new Error("The program names no version of glibc");
    return [2, Math.max(...found)];
}

async function signMac(file: string): Promise<void> {
    // Ad-hoc: there's no Developer ID yet, and arm64 runs only what's signed
    await sh(["codesign", "--force", "--sign", "-", file], { quiet: true });
    await sh(["codesign", "--verify", "--strict", file], { quiet: true });
}

/** Of a Mac's app. Its icon is Liquid Glass on macOS 26, and the .icns before. */
export function infoPlist(): string {
    const all = {
        CFBundleDevelopmentRegion: "en",
        CFBundleDisplayName: "Paperboard",
        CFBundleExecutable: "Paperboard",
        CFBundleIconFile: "Icon.icns",
        CFBundleIconName: "Icon",
        CFBundleIdentifier: "dev.paperboard.paperboard",
        CFBundleInfoDictionaryVersion: "6.0",
        CFBundleName: "Paperboard",
        CFBundlePackageType: "APPL",
        CFBundleShortVersionString: version,
        CFBundleVersion: version,
        LSApplicationCategoryType: "public.app-category.utilities",
        LSMinimumSystemVersion: "12.0",
        NSHumanReadableCopyright: "2026 Milenium",
        // What macOS says as it asks whether Paperboard may use the network
        NSLocalNetworkUsageDescription: "Paperboard finds your other computers here, and connects to them.",
    };
    const entries = Object.entries(all).map(([key, value]) => `    <key>${key}</key>\n    <string>${value}</string>`);
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entries.join("\n")}
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
`;
}

/** electron-builder only signs what it put together itself, so a Mac's app is put together here. */
async function packMac(programs: string, target: Target): Promise<void> {
    const app = join(WORK_DIR, "Paperboard.app");
    const [macos, resources] = [join(app, "Contents/MacOS"), join(app, "Contents/Resources")];
    mkdirSync(macos, { recursive: true });
    mkdirSync(resources, { recursive: true });
    copyFileSync(join(programs, "paperboard"), join(macos, "Paperboard"));
    copyFileSync(join(programs, "papercrane"), join(macos, "papercrane"));
    writeFileSync(join(resources, "package-type"), "zip\n");
    writeFileSync(join(app, "Contents/Info.plist"), infoPlist());
    const icon = join(WORK_DIR, "Icon.icon");
    cpSync(join(APP_DIR, "assets/icon.icon"), icon, { recursive: true });
    const partial = join(WORK_DIR, "icon.plist");
    const how = ["--app-icon", "Icon", "--platform", "macosx", "--target-device", "mac", "--minimum-deployment-target", "12.0"];
    await sh(["xcrun", "actool", icon, "--compile", resources, "--output-partial-info-plist", partial, ...how, "--errors", "--warnings"]);
    for (const file of ["Icon.icns", "Assets.car"]) {
        if (!existsSync(join(resources, file))) throw new Error(`actool made no ${file}. It needs Xcode 26 or later`);
    }
    await signMac(join(macos, "papercrane"));
    await signMac(app);
    await sh(["ditto", "-c", "-k", "--keepParent", app, join(RELEASE_DIR, assetFileName("pb", target))]);
}

/** Has electron-builder make each package from a folder with the app. */
async function packWith(programs: string, target: Target, types: PackageType[]): Promise<void> {
    const end = osOf(target) === "windows" ? ".exe" : "";
    const [app, project, output] = ["app", "project", "output"].map((name) => join(WORK_DIR, name)) as [string, string, string];
    mkdirSync(join(app, "resources"), { recursive: true });
    mkdirSync(project, { recursive: true });
    for (const name of ["paperboard", "papercrane"]) {
        copyFileSync(join(programs, name + end), join(app, name + end));
        chmodSync(join(app, name + end), 0o755);
    }
    const about = { name: "paperboard", version, description: "Run and manage tools locally.", author: "Milenium <contact@paperboard.dev>", homepage: "https://paperboard.dev", license: "PolyForm-Noncommercial-1.0.0" };
    writeFileSync(join(project, "package.json"), JSON.stringify(about));
    const { Arch, build, Platform } = await import("electron-builder");
    const platform = osOf(target) === "windows" ? Platform.WINDOWS : Platform.LINUX;
    for (const type of types) {
        writeFileSync(join(app, "resources/package-type"), `${type}\n`);
        const config = packagerConfig(target, type, output);
        const targets = platform.createTarget(type === "exe" ? "nsis" : type, archOf(target) === "arm64" ? Arch.arm64 : Arch.x64);
        await build({ projectDir: project, prepackaged: app, targets, config, publish: "never" });
        renameSync(join(output, String(config.artifactName)), join(RELEASE_DIR, String(config.artifactName)));
    }
}

function packCrane(programs: string, target: Target): void {
    const isWindows = osOf(target) === "windows";
    const name = `papercrane-${target}${isWindows ? ".exe" : ""}`;
    const file = join(RELEASE_DIR, assetFileName("crane", target));
    copyFileSync(join(programs, isWindows ? "papercrane.exe" : "papercrane"), join(WORK_DIR, name));
    chmodSync(join(WORK_DIR, name), 0o755);
    if (isWindows) {
        const zip = new AdmZip();
        zip.addLocalFile(join(WORK_DIR, name));
        zip.writeZip(file);
    } else {
        tar.create({ gzip: true, file, cwd: WORK_DIR, sync: true, portable: true }, [name]);
    }
}

/** Builds and packs it all. `contained` as a release does. */
async function buildAll(target: Target, contained: boolean): Promise<void> {
    const missing = missingAppKeys(appKeys()) ?? (osOf(target) === "linux" ? missingLinuxPackageTools(Bun.which) : null);
    if (missing) throw new Error(missing);
    const programs = await buildPrograms(target, contained);
    for (const dir of [WORK_DIR, RELEASE_DIR]) {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
    }
    const panels = allPanels();
    if (osOf(target) === "linux" && contained) {
        for (const name of ["paperboard", "papercrane", ...panels.map(({ manifest }) => manifest.program)]) {
            const [, needed] = neededGlibc(readFileSync(join(programs, name)));
            if (needed > GLIBC[1]) throw new Error(`${name} needs glibc 2.${needed}, and a release may need ${GLIBC.join(".")} at most`);
        }
    }
    if (osOf(target) === "macos") {
        for (const { manifest } of panels) await signMac(join(programs, manifest.program));
        await packMac(programs, target);
    } else {
        await packWith(programs, target, osOf(target) === "linux" ? ["AppImage", "deb", "rpm"] : ["exe", "msi"]);
    }
    if (osOf(target) === "macos") await signMac(join(programs, "papercrane"));
    packCrane(programs, target);
    for (const panel of panels) {
        packPanel(panel, programs, osOf(target) === "windows", WORK_DIR, join(RELEASE_DIR, panelFileName(panel.manifest.id, target)));
    }
    rmSync(WORK_DIR, { recursive: true });

    const files = [
        assetFileName("pb", target),
        ...paperboardPackages(target, version).map((own) => own.releaseFile),
        assetFileName("crane", target),
        ...panels.map(({ manifest }) => panelFileName(manifest.id, target)),
    ];
    const rows: string[][] = [];
    for (const file of files) {
        const { sha256, size } = await hashFile(join(RELEASE_DIR, file));
        rows.push([file, `${mb(size)} MB`, sha256]);
    }
    console.log(`\nPaperboard ${version} for ${target}, in ${RELEASE_DIR}:`);
    printTable([["file", "size", "sha256"], ...rows]);
}

/** `ci-build --target <t>`: what the release workflow runs on each target's own runner. */
export async function flowCiBuild(argv: string[]): Promise<void> {
    const target = argv[0] === "--target" ? argv[1] : undefined;
    if (target !== hostTarget()) throw new Error(`ci-build --target must be this computer's own, ${hostTarget()}, got ${JSON.stringify(target ?? null)}`);
    if (!isReleaseVersion(version)) throw new Error(`A release's version is three numbers, got ${JSON.stringify(version)}. It's in Cargo.toml`);
    await buildAll(target, true);
}

export async function flowBuildBinaries(): Promise<void> {
    const target = hostTarget();
    p.intro(`Build Paperboard ${version} for ${target}. Nothing is uploaded`);
    await buildAll(target, false);
    p.outro(osOf(target) === "linux" ? "Built. They need this computer's glibc or a newer one; a release's don't." : "Built.");
}
