// Terraria's blocks for its software and its mods, beside the player and
// world ones its service gives. Each runs the call its tab runs.
import type { BlockFile, BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { needsCall, runGameCall, withStagedFile } from "../../service/blocks";
import { SOFTWARE, softwareName } from "./catalog";
import { t } from "../../lang";

const applies = () => t("games.terraria.blocks.applies");

export function terrariaBlocks(ctx: Server): BlockSet {
    const mod = {
        type: "text",
        name: t("games.terraria.blocks.modInput.name"),
        description: t("games.terraria.blocks.modInput.description"),
        choices: async () => (await runGameCall(ctx, "terrariaMods", undefined)).mods.map((m) => ({ label: m.record?.title ?? m.info?.displayName ?? m.file, value: m.file })),
    };
    return {
        values: [
            needsCall(ctx, "terrariaMods", {
                id: "mods",
                name: t("games.terraria.blocks.mods.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "extension",
                description: t("games.terraria.blocks.mods.description"),
                type: "list<text>",
                read: async () => (await runGameCall(ctx, "terrariaMods", undefined)).mods.map((m) => m.file),
            }),
        ],
        commands: [
            {
                id: "install-software",
                name: t("games.terraria.blocks.installSoftware.name"),
                category: t("blocks.categories.server"),
                icon: "deployed_code",
                description: t("games.terraria.blocks.installSoftware.description"),
                text: t("games.terraria.blocks.installSoftware.text"),
                inputs: {
                    software: { type: "text", name: t("games.terraria.blocks.installSoftware.inputs.software.name"), choices: SOFTWARE.map((value) => ({ label: softwareName(value), value })) },
                    version: {
                        type: "text",
                        name: t("games.terraria.blocks.installSoftware.inputs.version.name"),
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
                name: t("games.terraria.blocks.installMod.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "download",
                description: t("games.terraria.blocks.installMod.description", { applies: applies() }),
                text: t("games.terraria.blocks.installMod.text"),
                inputs: {
                    mod: {
                        type: "text",
                        name: t("games.terraria.blocks.installMod.inputs.mod.name"),
                        description: t("games.terraria.blocks.installMod.inputs.mod.description"),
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
                name: t("games.terraria.blocks.updateMods.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "sync",
                description: t("games.terraria.blocks.updateMods.description", { applies: applies() }),
                output: "list<text>",
                outputName: t("games.terraria.blocks.updateMods.outputName"),
                run: async () => (await runGameCall(ctx, "terrariaModUpdates", undefined)).result.updated,
            }),
            needsCall(ctx, "terrariaModRemove", {
                id: "remove-mod",
                name: t("games.terraria.blocks.removeMod.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "delete",
                description: t("games.terraria.blocks.removeMod.description", { applies: applies() }),
                text: t("games.terraria.blocks.removeMod.text"),
                inputs: { mod },
                run: async ({ mod }: { mod: string }) => {
                    await runGameCall(ctx, "terrariaModRemove", { file: mod });
                },
            }),
            needsCall(ctx, "terrariaModUpload", {
                id: "add-mod-file",
                name: t("games.terraria.blocks.addModFile.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "upload",
                description: t("games.terraria.blocks.addModFile.description", { applies: applies() }),
                text: t("games.terraria.blocks.addModFile.text"),
                inputs: { file: { type: "file", name: t("games.terraria.blocks.addModFile.inputs.file.name") } },
                output: "list<text>",
                outputName: t("games.terraria.blocks.addModFile.outputName"),
                run: async ({ file }: { file: BlockFile }) => (await withStagedFile(ctx, file, (stage) => runGameCall(ctx, "terrariaModUpload", { stage }))).result.added,
            }),
        ],
    };
}
