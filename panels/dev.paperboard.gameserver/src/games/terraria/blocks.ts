// Terraria's blocks for its software and its mods, beside the player and
// world ones its service gives. Each runs the call its tab runs.
import type { BlockFile, BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { needsCall, runGameCall, withStagedFile } from "../../service/blocks";
import { SOFTWARE, softwareName } from "./catalog";

const applies = "a running server takes it at its next start";

export function terrariaBlocks(ctx: Server): BlockSet {
    const mod = {
        type: "text",
        name: "Mod",
        description: "Its file in Mods",
        choices: async () => (await runGameCall(ctx, "terrariaMods", undefined)).mods.map((m) => ({ label: m.record?.title ?? m.info?.displayName ?? m.file, value: m.file })),
    };
    return {
        values: [
            needsCall(ctx, "terrariaMods", {
                id: "mods",
                name: "Mods",
                category: "Plugins",
                icon: "extension",
                description: "The files of the mods the server has, as Mods lists them",
                type: "list<text>",
                read: async () => (await runGameCall(ctx, "terrariaMods", undefined)).mods.map((m) => m.file),
            }),
        ],
        commands: [
            {
                id: "install-software",
                name: "Install Server Software",
                category: "Server",
                icon: "deployed_code",
                description: "Installs vanilla Terraria or tModLoader at a release, as Setup and Versions do, with the .NET runtime tModLoader runs on; the server must be stopped, and keeps the software it was first set up with",
                text: "Install {software} {version}",
                inputs: {
                    software: { type: "text", name: "Software", choices: SOFTWARE.map((value) => ({ label: softwareName(value), value })) },
                    version: {
                        type: "text",
                        name: "Version",
                        choices: async (_block, { software }) => {
                            // nothing to list until the software is picked
                            if (software !== "vanilla" && software !== "tmodloader") return [];
                            const { releases, tmodloaderReleases } = await runGameCall(ctx, "terrariaVersions", undefined);
                            return (software === "tmodloader" ? tmodloaderReleases : releases).map(({ version }) => ({ label: version, value: version }));
                        },
                        follows: ["software"],
                    },
                },
                run: async ({ software, version }: { software: "vanilla" | "tmodloader"; version: string }, run) => {
                    await runGameCall(ctx, "terrariaInstall", { software, version }, run.signal);
                },
            },
            needsCall(ctx, "terrariaModInstall", {
                id: "install-mod",
                name: "Install Mod",
                category: "Plugins",
                icon: "download",
                description: `Installs a Steam Workshop mod and the mods it needs, as Mods does; ${applies}`,
                text: "Install mod {mod}",
                inputs: {
                    mod: {
                        type: "text",
                        name: "Workshop Item",
                        description: "Its Steam Workshop id",
                        anyValue: true,
                        choices: async () => (await runGameCall(ctx, "terrariaModSearch", { query: "", sort: "subscriptions" })).items.map((item) => ({ label: item.title, value: item.id })),
                    },
                },
                run: async ({ mod }: { mod: string }) => {
                    await runGameCall(ctx, "terrariaModInstall", { id: mod, dependencies: [] });
                },
            }),
            needsCall(ctx, "terrariaModUpdates", {
                id: "update-mods",
                name: "Update Mods",
                category: "Plugins",
                icon: "sync",
                description: `Downloads the newest upload of every Steam Workshop mod, as Mods does; ${applies}`,
                output: "list<text>",
                outputName: "Updated Mods",
                run: async () => (await runGameCall(ctx, "terrariaModUpdates", undefined)).result.updated,
            }),
            needsCall(ctx, "terrariaModRemove", {
                id: "remove-mod",
                name: "Remove Mod",
                category: "Plugins",
                icon: "delete",
                description: `Uninstalls a mod, unless another mod needs it; ${applies}`,
                text: "Remove mod {mod}",
                inputs: { mod },
                run: async ({ mod }: { mod: string }) => {
                    await runGameCall(ctx, "terrariaModRemove", { file: mod });
                },
            }),
            needsCall(ctx, "terrariaModUpload", {
                id: "add-mod-file",
                name: "Add Mod File",
                category: "Plugins",
                icon: "upload",
                description: `Adds a .tmod file, as uploading one in Mods does; ${applies}`,
                text: "Add mod file {file}",
                inputs: { file: { type: "file", name: "Mod File" } },
                output: "list<text>",
                outputName: "Added Mods",
                run: async ({ file }: { file: BlockFile }) => (await withStagedFile(ctx, file, (stage) => runGameCall(ctx, "terrariaModUpload", { stage }))).result.added,
            }),
        ],
    };
}
