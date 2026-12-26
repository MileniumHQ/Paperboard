// Refreshes Valve's SteamCMD bootstrap, not its self-updated runtime.
// bun run update:steamcmd -- --dry-run prints without writing.
// Trust: Valve publishes no checksums. These long-lived bootstraps are
// pinned below; every download is hashed and any change refuses the whole
// record. A changed bootstrap requires a reviewed source update.
// Version is the newest pinned bootstrap date, not a Steam runtime version.
// The macOS binary is x64-only. On arm64 it needs Rosetta, which Game Server
// checks for before it asks for this. Linux's binary needs 32-bit libc.
// Consumers must copy the bootstrap to a mutable workspace before running:
// SteamCMD self-updates in its own directory, never in the package store.
import { fetchHashed } from "./lib/download";
import { runUpdater, settle } from "./lib/cli";
import { assertValidRecord, PLATFORM_KEYS, type PackageRecipe, type PackageRecord, type PlatformKey, type PlatformDownload } from "./lib/records";

const MACOS = {
    file: "steamcmd_osx.tar.gz",
    sha256: "8ecc17c8988e5acadcc78e631c48490f76150f2dfaa6cf8d7b4b67b097bd753b",
    recipe: { unpack: "tar", take: { "bin/steamcmd": "steamcmd", "bin/steamcmd.sh": "steamcmd.sh", "bin/crashhandler.dylib": "crashhandler.dylib", "bin/Frameworks": "Frameworks" } },
} satisfies { file: string; sha256: string; recipe: PackageRecipe };

export const STEAMCMD_BUILDS: Partial<Record<PlatformKey, { file: string; sha256: string; recipe: PackageRecipe }>> = {
    "linux-x64": {
        file: "steamcmd_linux.tar.gz",
        sha256: "cebf0046bfd08cf45da6bc094ae47aa39ebf4155e5ede41373b579b8f1071e7c",
        recipe: { unpack: "tar", take: { "bin/steamcmd.sh": "steamcmd.sh", "bin/linux32": "linux32" } },
    },
    "macos-x64": MACOS,
    "macos-arm64": MACOS,
    "windows-x64": {
        file: "steamcmd.zip",
        sha256: "7669b170dee42db8ee2273775ed7dfb2d173bdba1b849f70d2c7b379290bce13",
        recipe: { unpack: "zip", take: { "bin/steamcmd.exe": "steamcmd.exe" } },
    },
};

export function buildSteamcmdRecord(downloads: Partial<Record<PlatformKey, { sha256: string; size: number }>>): PackageRecord {
    const platforms: Partial<Record<PlatformKey, PlatformDownload>> = {};
    for (const key of PLATFORM_KEYS) {
        const build = STEAMCMD_BUILDS[key];
        if (!build) continue;
        const observed = downloads[key];
        if (!observed) throw new Error(`${build.file}: download missing`);
        if (observed.sha256 !== build.sha256) throw new Error(`${build.file}: sha256 differs from reviewed pin (${observed.sha256})`);
        platforms[key] = { url: `https://steamcdn-a.akamaihd.net/client/installer/${build.file}`, ...observed, recipe: build.recipe };
    }
    const record: PackageRecord = { name: "steamcmd", version: "2020.04.02", platforms };
    assertValidRecord(record);
    return record;
}

export async function buildLatestSteamcmdRecord(fetchFn: typeof fetch = fetch): Promise<PackageRecord> {
    const downloads: Partial<Record<PlatformKey, { sha256: string; size: number }>> = {};
    for (const key of PLATFORM_KEYS) {
        const build = STEAMCMD_BUILDS[key];
        if (!build) continue;
        const url = `https://steamcdn-a.akamaihd.net/client/installer/${build.file}`;
        downloads[key] = await fetchHashed(url, fetchFn, 60_000);
    }
    return buildSteamcmdRecord(downloads);
}

if (import.meta.main) {
    runUpdater(async () => [await settle("steamcmd", () => buildLatestSteamcmdRecord())]);
}
