// SourceMod's blocks, for a Source game that has it (Team Fortress 2): each
// runs the call the Mods tab runs. Its admins are with the player blocks.
import type { BlockFile, BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { SOURCE_CALLS as ids } from "./index";
import { t } from "../../lang";

export async function modBlocks(server: Server): Promise<BlockSet> {
    const { needsCall, runGameCall, withStagedFile } = await import("../../service/blocks");
    const view = () => runGameCall(server, ids.sourcemod, undefined);
    const plugin = { type: "text", name: t("games.source.blocks.pluginInput"), choices: async () => (await view()).plugins.map((p) => ({ label: p.title, value: p.file })) };
    const live = t("games.source.blocks.live");
    return {
        values: [
            needsCall(server, ids.sourcemod, {
                id: "sourcemod",
                name: t("games.source.blocks.sourcemodIsOn.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "extension",
                description: t("games.source.blocks.sourcemodIsOn.description"),
                type: "boolean",
                read: async () => (await view()).on,
            }),
            needsCall(server, ids.sourcemod, {
                id: "plugins",
                name: t("games.source.blocks.plugins.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "extension",
                description: t("games.source.blocks.plugins.description"),
                type: "list<text>",
                read: async () => (await view()).plugins.map((p) => p.file),
            }),
        ],
        commands: [
            needsCall(server, ids.sourcemodSet, {
                id: "set-sourcemod",
                name: t("games.source.blocks.turnSourcemod.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "toggle_on",
                description: t("games.source.blocks.turnSourcemod.description"),
                text: t("games.source.blocks.turnSourcemod.text"),
                inputs: { on: { type: "boolean", name: t("games.source.blocks.onInput"), choices: [{ label: t("games.source.blocks.choiceOn"), value: true }, { label: t("games.source.blocks.choiceOff"), value: false }] } },
                run: async ({ on }: { on: boolean }) => {
                    await runGameCall(server, ids.sourcemodSet, { on });
                },
            }),
            needsCall(server, ids.plugin, {
                id: "set-plugin",
                name: t("games.source.blocks.turnPlugin.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "toggle_on",
                description: t("games.source.blocks.turnPlugin.description", { live }),
                text: t("games.source.blocks.turnPlugin.text"),
                inputs: { plugin, on: { type: "boolean", name: t("games.source.blocks.onInput"), choices: [{ label: t("games.source.blocks.choiceOn"), value: true }, { label: t("games.source.blocks.choiceOff"), value: false }] } },
                run: async ({ plugin, on }: { plugin: string; on: boolean }) => {
                    await runGameCall(server, ids.plugin, { file: plugin, on });
                },
            }),
            needsCall(server, ids.pluginRemove, {
                id: "remove-plugin",
                name: t("games.source.blocks.removePlugin.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "delete",
                description: t("games.source.blocks.removePlugin.description", { live }),
                text: t("games.source.blocks.removePlugin.text"),
                inputs: { plugin },
                run: async ({ plugin }: { plugin: string }) => {
                    await runGameCall(server, ids.pluginRemove, { file: plugin });
                },
            }),
            needsCall(server, ids.pluginUpload, {
                id: "add-plugin-file",
                name: t("games.source.blocks.addPluginFile.name"),
                category: t("serviceMain.categories.plugins"),
                icon: "upload",
                description: t("games.source.blocks.addPluginFile.description", { live }),
                text: t("games.source.blocks.addPluginFile.text"),
                inputs: { file: { type: "file", name: t("games.source.blocks.addPluginFile.fileInput") } },
                output: "list<text>",
                outputName: t("games.source.blocks.addPluginFile.output"),
                run: async ({ file }: { file: BlockFile }) => (await withStagedFile(server, file, (stage) => runGameCall(server, ids.pluginUpload, { stage }))).added,
            }),
        ],
    };
}
