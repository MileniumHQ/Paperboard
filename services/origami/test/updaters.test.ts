import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildLatestSteamcmdRecord, buildSteamcmdRecord, STEAMCMD_BUILDS } from "../scripts/update-steamcmd";
import { buildLatestLibcurlGnutlsRecord, buildLibcurlGnutlsRecord, LIBCURL_GNUTLS_BUILD, libcurlGnutlsUrl } from "../scripts/update-libcurl-gnutls";
import { buildLatestSourcemodRecords, SOURCEMOD_BUILDS } from "../scripts/update-sourcemod";
import { buildWindowsRuntimeRecords, WINDOWS_RUNTIMES } from "../scripts/update-windows-runtimes";
import { buildLatestSiglip2Record, buildSiglip2Record, SIGLIP2_FILES, siglip2Url } from "../scripts/update-siglip2";
import { buildFaceModelRecord, buildLatestFaceModelRecord, FACE_MODEL_FILES, faceModelUrl } from "../scripts/update-face-models";
import type { GithubRelease } from "../scripts/lib/github";
import { buildLatestOllamaRecord } from "../scripts/update-ollama";
import { buildLatestDotnetRecord, RIDS } from "../scripts/update-dotnet";
import { buildLatestProtonRecord } from "../scripts/update-proton";
import { type AdoptiumAsset, buildJavaRecords } from "../scripts/update-java";
import { PLATFORM_KEYS } from "../scripts/lib/records";
import { requested, resetUpstream, serve, upstreamFetch } from "./helpers/upstream";

const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sha512 = (bytes: string | Uint8Array) => createHash("sha512").update(bytes).digest("hex");
const TAMPERED = new TextEncoder().encode("bytes that are not the reviewed release");

beforeEach(resetUpstream);

/** A GitHub release whose assets are these files, each with GitHub's sha256 digest. */
function release(tag: string, files: Record<string, string | null>, extra: Partial<GithubRelease> = {}): GithubRelease {
    return {
        tag_name: tag,
        draft: false,
        prerelease: false,
        assets: Object.entries(files).map(([name, content]) => ({
            name,
            size: content?.length ?? 0,
            digest: content === null ? null : `sha256:${sha256(content)}`,
            browser_download_url: `https://github.com/owner/repo/releases/download/${tag}/${name}`,
        })),
        ...extra,
    };
}

function sums(files: Record<string, string>): string {
    return Object.entries(files)
        .map(([name, content]) => `${sha256(content)}  ${name}`)
        .join("\n");
}

const assetUrl = (rel: GithubRelease, name: string) => rel.assets.find((a) => a.name === name)!.browser_download_url;

// Updaters publish only bytes that match a trusted digest.
describe("updaters publish only bytes that match a trusted digest", () => {
    describe("pinned upstreams refuse a digest that differs from the reviewed pin", () => {
        test("SteamCMD", async () => {
            for (const build of Object.values(STEAMCMD_BUILDS)) serve(`https://steamcdn-a.akamaihd.net/client/installer/${build!.file}`, TAMPERED);
            await expect(buildLatestSteamcmdRecord(upstreamFetch)).rejects.toThrow(/sha256 differs from reviewed pin/);
            // only the pinned digests build a record
            const pinned = Object.fromEntries(Object.entries(STEAMCMD_BUILDS).map(([k, b]) => [k, { sha256: b!.sha256, size: 1 }]));
            expect(Object.keys(buildSteamcmdRecord(pinned).platforms).sort()).toEqual(Object.keys(STEAMCMD_BUILDS).sort());
        });

        test("libcurl-gnutls", async () => {
            serve(libcurlGnutlsUrl(LIBCURL_GNUTLS_BUILD.file), TAMPERED);
            await expect(buildLatestLibcurlGnutlsRecord(upstreamFetch)).rejects.toThrow(/sha256 differs from reviewed pin/);
            expect(buildLibcurlGnutlsRecord({ sha256: LIBCURL_GNUTLS_BUILD.sha256, size: 1 }).platforms["linux-x64"]?.sha256).toBe(LIBCURL_GNUTLS_BUILD.sha256);
        });

        test("Metamod:Source and SourceMod", async () => {
            for (const build of SOURCEMOD_BUILDS) for (const file of Object.values(build.files)) serve(file!.url, TAMPERED);
            await expect(buildLatestSourcemodRecords(upstreamFetch)).rejects.toThrow(/sha256 differs from reviewed pin/);
        });

        test("SigLIP 2", async () => {
            for (const file of SIGLIP2_FILES) {
                serve(siglip2Url(file), TAMPERED);
                await expect(buildLatestSiglip2Record(file, upstreamFetch)).rejects.toThrow(/sha256 differs from reviewed pin/);
                expect(Object.keys(buildSiglip2Record(file, { sha256: file.sha256, size: 1 }).platforms)).toEqual([...PLATFORM_KEYS]);
            }
        });

        test("the face and pet models", async () => {
            for (const file of FACE_MODEL_FILES) {
                serve(faceModelUrl(file), TAMPERED);
                await expect(buildLatestFaceModelRecord(file, upstreamFetch)).rejects.toThrow(/sha256 differs from reviewed pin/);
                expect(Object.keys(buildFaceModelRecord(file, { sha256: file.sha256, size: 1 }).platforms)).toEqual([...PLATFORM_KEYS]);
            }
        });

        test("XNA and Visual C++ runtimes", async () => {
            for (const runtime of WINDOWS_RUNTIMES) serve(runtime.url, TAMPERED);
            await expect(buildWindowsRuntimeRecords(upstreamFetch)).rejects.toThrow(/sha256 differs from reviewed pin/);
        });
    });

    describe("GitHub digests are cross-checked against the release checksum file", () => {
        const OLLAMA_FILES = {
            "ollama-linux-amd64.tar.zst": "linux amd64",
            "ollama-linux-arm64.tar.zst": "linux arm64",
            "ollama-darwin.tgz": "darwin universal",
            "ollama-windows-amd64.zip": "windows amd64",
            "ollama-windows-arm64.zip": "windows arm64",
        };
        const OLLAMA_LATEST = "https://api.github.com/repos/ollama/ollama/releases/latest";

        function serveOllama(rel: GithubRelease, sumsText: string) {
            serve(OLLAMA_LATEST, rel);
            if (rel.assets.some((a) => a.name === "sha256sum.txt")) serve(assetUrl(rel, "sha256sum.txt"), sumsText);
        }

        test("ollama builds a record when GitHub and sha256sum.txt agree", async () => {
            const text = sums(OLLAMA_FILES);
            serveOllama(release("v0.9.2", { ...OLLAMA_FILES, "sha256sum.txt": text }), text);
            const record = await buildLatestOllamaRecord(upstreamFetch);
            expect(record.version).toBe("0.9.2");
            expect(Object.keys(record.platforms).sort()).toEqual([...PLATFORM_KEYS].sort());
            expect(record.platforms["linux-x64"]?.sha256).toBe(sha256("linux amd64"));
        });

        test("ollama refuses a disagreeing or missing checksum entry, a missing digest, and prereleases or drafts", async () => {
            const cases: [GithubRelease, string, RegExp][] = [
                [release("v0.9.2", { ...OLLAMA_FILES, "sha256sum.txt": "x" }), sums({ ...OLLAMA_FILES, "ollama-darwin.tgz": "other bytes" }), /disagrees with sha256sum.txt/],
                [release("v0.9.2", { ...OLLAMA_FILES, "sha256sum.txt": "x" }), sums(OLLAMA_FILES).split("\n").filter((l) => !l.includes("darwin")).join("\n"), /not in sha256sum.txt/],
                [release("v0.9.2", { ...OLLAMA_FILES, "ollama-darwin.tgz": null, "sha256sum.txt": "x" }), sums(OLLAMA_FILES), /has no sha256 digest/],
                [release("v0.9.2", { ...OLLAMA_FILES }), "", /sha256sum.txt missing/],
                [release("v1.0.0-rc1", { ...OLLAMA_FILES, "sha256sum.txt": "x" }, { prerelease: true }), sums(OLLAMA_FILES), /not a stable release/],
                [release("v0.9.3", { ...OLLAMA_FILES, "sha256sum.txt": "x" }, { draft: true }), sums(OLLAMA_FILES), /not a stable release/],
            ];
            for (const [rel, text, reason] of cases) {
                resetUpstream();
                serveOllama(rel, text);
                await expect(buildLatestOllamaRecord(upstreamFetch)).rejects.toThrow(reason);
            }
        });
    });

    describe(".NET must match Microsoft's SHA-512 from Microsoft's host", () => {
        const META = "https://builds.dotnet.microsoft.com/dotnet/release-metadata/8.0/releases.json";

        function meta(version: string, host = "builds.dotnet.microsoft.com", hashOf: (rid: string) => string = (rid) => sha512(`runtime ${rid}`)) {
            return {
                "channel-version": "8.0",
                "latest-runtime": version,
                releases: [
                    {
                        "release-version": version,
                        runtime: {
                            version,
                            files: Object.values(RIDS).map((rid) => {
                                const ext = rid!.startsWith("win-") ? "zip" : "tar.gz";
                                return {
                                    name: `dotnet-runtime-${rid}.${ext}`,
                                    rid,
                                    url: `https://${host}/dotnet/Runtime/${version}/dotnet-runtime-${version}-${rid}.${ext}`,
                                    hash: hashOf(rid!),
                                };
                            }),
                        },
                    },
                ],
            };
        }

        function serveRuntimes(data: ReturnType<typeof meta>, bytesOf: (rid: string) => string = (rid) => `runtime ${rid}`) {
            serve(META, data);
            for (const file of data.releases[0]!.runtime.files) serve(file.url, bytesOf(file.rid!));
        }

        test("bytes matching Microsoft's SHA-512 build a record carrying their SHA-256", async () => {
            serveRuntimes(meta("8.0.22"));
            const record = await buildLatestDotnetRecord("8.0", upstreamFetch);
            expect(record).toMatchObject({ name: "dotnet-8", version: "8.0.22" });
            expect(record.platforms["linux-x64"]?.sha256).toBe(sha256("runtime linux-x64"));
        });

        test("bytes that differ from the SHA-512, or a download off Microsoft's host, build no record", async () => {
            serveRuntimes(meta("8.0.22"), (rid) => (rid === "osx-arm64" ? "tampered" : `runtime ${rid}`));
            await expect(buildLatestDotnetRecord("8.0", upstreamFetch)).rejects.toThrow(/SHA-512 differs/);

            resetUpstream();
            serveRuntimes(meta("8.0.22", "dotnet.evil.test"));
            await expect(buildLatestDotnetRecord("8.0", upstreamFetch)).rejects.toThrow(/unexpected .* download/);
            expect(requested.filter((u) => u.includes("evil.test"))).toEqual([]);

            resetUpstream();
            serveRuntimes(meta("8.0.22", undefined, () => "not-a-sha512"));
            await expect(buildLatestDotnetRecord("8.0", upstreamFetch)).rejects.toThrow(/has no SHA-512/);
        });
    });

    describe("Proton needs its .sha512sum, and prereleases and drafts are refused", () => {
        const PROTON_LATEST = "https://api.github.com/repos/GloriousEggroll/proton-ge-custom/releases/latest";
        const tag = "GE-Proton10-25";
        const archives = { [`${tag}-x86_64.tar.gz`]: "x86_64 build", [`${tag}-aarch64.tar.gz`]: "aarch64 build" };
        const sumFiles = Object.fromEntries(
            Object.entries(archives).map(([name, content]) => [name.replace(".tar.gz", ".sha512sum"), `${sha512(content)}  ${name}\n`]),
        );

        function serveProton(rel: GithubRelease) {
            serve(PROTON_LATEST, rel);
            for (const [name, text] of Object.entries(sumFiles)) if (rel.assets.some((a) => a.name === name)) serve(assetUrl(rel, name), text);
        }

        test("a stable release with both checksum files builds a record", async () => {
            serveProton(release(tag, { ...archives, ...sumFiles }));
            const record = await buildLatestProtonRecord(upstreamFetch);
            expect(record.version).toBe(tag);
            expect(record.platforms["linux-arm64"]?.sha256).toBe(sha256("aarch64 build"));
        });

        test("a missing checksum file, a prerelease or a draft builds no record", async () => {
            const { [`${tag}-aarch64.sha512sum`]: _dropped, ...oneSum } = sumFiles;
            serveProton(release(tag, { ...archives, ...oneSum }));
            await expect(buildLatestProtonRecord(upstreamFetch)).rejects.toThrow(/sha512sum missing/);
            for (const extra of [{ prerelease: true }, { draft: true }]) {
                resetUpstream();
                serveProton(release(tag, { ...archives, ...sumFiles }, extra));
                await expect(buildLatestProtonRecord(upstreamFetch)).rejects.toThrow(/not a stable release/);
                // refused from the release metadata alone: no checksum file was fetched
                expect(requested).toEqual([PROTON_LATEST]);
            }
        });
    });

    test("Java fails a feature release with a platform Adoptium gave no checksum, instead of dropping that platform", async () => {
        const asset = (os: string, checksum: string): AdoptiumAsset => ({
            release_name: "jdk-21.0.5+11",
            binary: { os, architecture: "x64", image_type: "jdk", jvm_impl: "hotspot", heap_size: "normal", package: { link: `https://github.com/adoptium/${os}.tar.gz`, checksum } },
        });
        const url = "https://api.adoptium.net/v3/assets/latest/21/hotspot?image_type=jdk";
        serve(url, [asset("linux", "a".repeat(64)), asset("windows", "not a checksum")]);
        expect(await buildJavaRecords([21], upstreamFetch)).toEqual([{ key: "java-21", error: "Adoptium gave windows-x64 no valid sha256" }]);
        serve(url, [asset("linux", "a".repeat(64)), asset("windows", "B".repeat(64))]);
        const [built] = await buildJavaRecords([21], upstreamFetch);
        expect(Object.keys(built!.record!.platforms).sort()).toEqual(["linux-x64", "windows-x64"]);
        expect(built!.record!.platforms["windows-x64"]!.sha256).toBe("b".repeat(64));
    });

});
