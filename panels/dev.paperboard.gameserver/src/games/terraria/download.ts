import { ensureJavaRuntime } from "../../lib/ensureJava";
import { t } from "../../lang";
import type { DownloadGame } from "../download/types";
import { releases, SOFTWARE_ICON, terrariaSoftware, tmodloaderReleaseFor, tmodloaderReleases, type TerrariaSoftware } from "./catalog";

/** Terraria as setup and Versions offer it: the vanilla dedicated server, or tModLoader to play with mods. */
export const terrariaDownload: DownloadGame<TerrariaSoftware> = {
    name: "Terraria",
    get software() {
        return [
            {
                id: "vanilla" as const,
                name: "Terraria",
                label: t("games.terraria.download.vanillaLabel"),
                description: t("games.terraria.download.vanillaDescription"),
                icon: SOFTWARE_ICON.vanilla,
                releases: releases.map((r) => ({ version: r.version, description: t("games.terraria.download.vanillaRelease") })),
            },
            {
                id: "tmodloader" as const,
                name: "tModLoader",
                label: "tModLoader",
                description: t("games.terraria.download.tmodloaderDescription"),
                icon: SOFTWARE_ICON.tmodloader,
                releases: tmodloaderReleases.map((r) => ({ version: r.version, description: t("games.terraria.download.tmodloaderRelease", { terraria: r.terraria }) })),
            },
        ];
    },
    get pickSoftware() { return t("games.terraria.download.pickSoftware"); },
    get versionNote() { return t("games.terraria.download.versionNote"); },
    get keeps() { return t("games.terraria.download.keeps"); },
    get backUp() { return t("games.terraria.download.backUp"); },
    status: async ({ calls, serverSoftware, serverVersion }) => ({
        software: terrariaSoftware(serverSoftware()),
        installed: serverVersion() || null,
        hosts: (await calls.terrariaVersions()).hosts,
    }),
    // tModLoader runs on .NET, from the same package ensure Minecraft's Java uses
    prerequisite: ({ computer }, software, version) => {
        if (software !== "tmodloader") return null;
        const runtime = tmodloaderReleaseFor(version).runtime;
        const name = `.NET ${runtime.replace(/^dotnet-/, "")} runtime`;
        return {
            label: t("games.terraria.download.installingRuntime", { runtime: name }),
            done: t("games.terraria.download.installedRuntime", { runtime: name }),
            run: async (progress) => {
                await ensureJavaRuntime(computer.packages, runtime, {
                    onDownload: (percent, bytes) => progress(percent * 0.9, bytes),
                    onExtract: (percent) => progress(90 + percent * 0.1),
                });
            },
        };
    },
    install: ({ calls }, software, version) => calls.terrariaInstall({ software, version }),
};
