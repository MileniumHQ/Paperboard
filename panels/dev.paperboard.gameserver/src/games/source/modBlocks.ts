// SourceMod's blocks, for a Source game that has it (Team Fortress 2): each
// runs the call the Mods tab runs. Its admins are with the player blocks.
import type { BlockFile, BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { SOURCE_CALLS as ids } from "./index";

export async function modBlocks(server: Server): Promise<BlockSet> {
    const { needsCall, runGameCall, withStagedFile } = await import("../../service/blocks");
    const view = () => runGameCall(server, ids.sourcemod, undefined);
    const plugin = { type: "text", name: "Plugin", choices: async () => (await view()).plugins.map((p) => ({ label: p.title, value: p.file })) };
    const live = "a running server with SourceMod loaded takes it at once";
    return {
        values: [
            needsCall(server, ids.sourcemod, {
                id: "sourcemod",
                name: "SourceMod Is On",
                category: "Plugins",
                icon: "extension",
                description: "Whether SourceMod loads when the server next starts",
                type: "boolean",
                read: async () => (await view()).on,
            }),
            needsCall(server, ids.sourcemod, {
                id: "plugins",
                name: "Plugins",
                category: "Plugins",
                icon: "extension",
                description: "The files of SourceMod's plugins, on or off, as Mods lists them; none while SourceMod's files are missing",
                type: "list<text>",
                read: async () => (await view()).plugins.map((p) => p.file),
            }),
        ],
        commands: [
            needsCall(server, ids.sourcemodSet, {
                id: "set-sourcemod",
                name: "Turn SourceMod On or Off",
                category: "Plugins",
                icon: "toggle_on",
                description: "Turns SourceMod on, downloading it the first time, or off, as Mods does; a running server takes it at its next start",
                text: "Turn SourceMod {on}",
                inputs: { on: { type: "boolean", name: "On", choices: [{ label: "on", value: true }, { label: "off", value: false }] } },
                run: async ({ on }: { on: boolean }) => {
                    await runGameCall(server, ids.sourcemodSet, { on });
                },
            }),
            needsCall(server, ids.plugin, {
                id: "set-plugin",
                name: "Turn Plugin On or Off",
                category: "Plugins",
                icon: "toggle_on",
                description: `Turns a SourceMod plugin on or off, as Mods does; ${live}`,
                text: "Turn plugin {plugin} {on}",
                inputs: { plugin, on: { type: "boolean", name: "On", choices: [{ label: "on", value: true }, { label: "off", value: false }] } },
                run: async ({ plugin, on }: { plugin: string; on: boolean }) => {
                    await runGameCall(server, ids.plugin, { file: plugin, on });
                },
            }),
            needsCall(server, ids.pluginRemove, {
                id: "remove-plugin",
                name: "Remove Plugin",
                category: "Plugins",
                icon: "delete",
                description: `Deletes a plugin that was added to SourceMod; one SourceMod comes with can only be turned off. ${live}`,
                text: "Remove plugin {plugin}",
                inputs: { plugin },
                run: async ({ plugin }: { plugin: string }) => {
                    await runGameCall(server, ids.pluginRemove, { file: plugin });
                },
            }),
            needsCall(server, ids.pluginUpload, {
                id: "add-plugin-file",
                name: "Add Plugin File",
                category: "Plugins",
                icon: "upload",
                description: `Adds a compiled SourceMod plugin (.smx), as uploading one in Mods does; SourceMod must be on. ${live}`,
                text: "Add plugin file {file}",
                inputs: { file: { type: "file", name: "Plugin File" } },
                output: "list<text>",
                outputName: "Added Plugins",
                run: async ({ file }: { file: BlockFile }) => (await withStagedFile(server, file, (stage) => runGameCall(server, ids.pluginUpload, { stage }))).added,
            }),
        ],
    };
}
