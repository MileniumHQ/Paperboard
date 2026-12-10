import { ensureJavaRuntime } from "../../lib/ensureJava";
import type { DownloadGame } from "../download/types";
import { releases, SOFTWARE_ICON, terrariaSoftware, tmodloaderReleaseFor, tmodloaderReleases, type TerrariaSoftware } from "./catalog";

/** Terraria as setup and Versions offer it: the vanilla dedicated server, or tModLoader to play with mods. */
export const terrariaDownload: DownloadGame<TerrariaSoftware> = {
    name: "Terraria",
    software: [
        {
            id: "vanilla",
            name: "Terraria",
            label: "Vanilla",
            description: "The official dedicated server from terraria.org.",
            icon: SOFTWARE_ICON.vanilla,
            releases: releases.map((r) => ({ version: r.version, size: r.size, description: "Vanilla dedicated server from terraria.org." })),
        },
        {
            id: "tmodloader",
            name: "tModLoader",
            label: "tModLoader",
            description: "Mods from the Steam Workshop. Everyone who joins plays with tModLoader too.",
            icon: SOFTWARE_ICON.tmodloader,
            releases: tmodloaderReleases.map((r) => ({ version: r.version, size: r.size, description: `tModLoader from GitHub, made from Terraria ${r.terraria}.` })),
        },
    ],
    pickSoftware: "Pick vanilla Terraria, or tModLoader to play with mods. A server keeps the software it is made with.",
    about: () => "A world is created on the first start; to choose its size, difficulty and seed, make one in Worlds first.",
    keeps: "Worlds and options",
    backUp: "A newer Terraria can upgrade a world so older releases can't open it. Back up your worlds first.",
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
            label: `Installing the ${name}`,
            done: `Installed the ${name}`,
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
