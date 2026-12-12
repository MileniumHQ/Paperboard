// Minecraft's blocks that take or give a file: the server's icon, a player's
// head, a picture of the map, a world as a zip, and add-ons uploaded from a
// file. Each runs the call its tab runs.
import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import type { Server } from "../../service/server";
import { blockFile, blockFileBytes, writeBlockFile, type BlockFile, type BlockSet } from "@mileniumhq/paperapi";
import { needsCall, pictureFile, runGameCall, withStagedFile } from "../../service/blocks";
import { iconFromPng } from "../../service/serverIcon";
import { listWorlds } from "../../service/worlds";
import { DIMENSION_LABELS, MAP_DIMENSIONS, REGION_BLOCKS, type MapDimension } from "../../core/map";
import { WORLD_TRANSFER_DIR } from "../../core/worldArchive";
import { t } from "../../lang";

// the most of a PNG a server icon is made from: past the picture iconFromPng takes, held in memory to decode
const MAX_ICON_BYTES = 16 * 1024 * 1024;

/** A world of the server, picked from the ones it has. */
const worldInput = (ctx: Server) => ({
    type: "text",
    name: t("games.minecraft.fileBlocks.worldInput"),
    choices: async () => (await listWorlds(ctx)).map((w) => ({ label: w.name, value: w.name })),
}) as const;

/** An add-on file uploaded as the tab's Upload does, through its staging folder; `as` is the one name a call that takes one file reads. */
function uploadBlock(ctx: Server, id: string, name: string, category: string, call: "uploadPlugins" | "uploadDatapacks" | "uploadModpack", fileType: string, description: string, text: string, as?: string) {
    return needsCall(ctx, call, {
        id,
        name,
        category,
        icon: "upload_file",
        description,
        text,
        inputs: { file: { type: "file", name: fileType } },
        run: async ({ file }: { file: BlockFile }) => {
            const extension = as ? nodePath.extname(as) : "";
            if (extension && nodePath.extname(file.name).toLowerCase() !== extension) throw new Error(t("games.minecraft.fileBlocks.wrongExtension", { name, extension, file: file.name }));
            await withStagedFile(ctx, file, (stage) => runGameCall(ctx, call, { stage }), as);
        },
    });
}

export function fileBlocks(ctx: Server): BlockSet {
    return {
        values: [
            needsCall(ctx, "readServerIcon", {
                id: "server-icon",
                name: t("games.minecraft.fileBlocks.serverIcon.name"),
                category: t("blocks.categories.server"),
                icon: "image",
                description: t("games.minecraft.fileBlocks.serverIcon.description"),
                type: "image",
                optional: true,
                read: async () => {
                    const icon = await runGameCall(ctx, "readServerIcon", undefined);
                    return icon === null ? null : pictureFile("server-icon", icon);
                },
            }),
            needsCall(ctx, "getPlayerSkin", {
                id: "player-head",
                name: t("games.minecraft.fileBlocks.playerHead.name"),
                category: t("blocks.categories.players"),
                icon: "face",
                description: t("games.minecraft.fileBlocks.playerHead.description"),
                text: t("games.minecraft.fileBlocks.playerHead.text"),
                inputs: { player: { type: "player", name: t("games.minecraft.fileBlocks.playerHead.inputs.player.name") } },
                type: "image",
                optional: true,
                read: async ({ player }: { player: string }) => {
                    const head = await runGameCall(ctx, "getPlayerSkin", { player });
                    return head === null ? null : pictureFile(player, head);
                },
            }),
            needsCall(ctx, "renderMapTile", {
                id: "map-picture",
                name: t("games.minecraft.fileBlocks.mapPicture.name"),
                category: t("serviceMain.categories.maps"),
                icon: "map",
                description: t("games.minecraft.fileBlocks.mapPicture.description", { size: REGION_BLOCKS }),
                text: t("games.minecraft.fileBlocks.mapPicture.text"),
                inputs: {
                    x: { type: "number", name: "X", integer: true },
                    z: { type: "number", name: "Z", integer: true },
                    dimension: { type: "text", name: t("games.minecraft.fileBlocks.mapPicture.inputs.dimension.name"), default: "overworld", choices: MAP_DIMENSIONS.map((d) => ({ label: DIMENSION_LABELS[d], value: d })) },
                },
                type: "image",
                optional: true,
                read: async ({ x, z, dimension }: { x: number; z: number; dimension: MapDimension }) => {
                    const rx = Math.floor(x / REGION_BLOCKS);
                    const rz = Math.floor(z / REGION_BLOCKS);
                    const tile = await runGameCall(ctx, "renderMapTile", { dimension, rx, rz });
                    return tile?.dataUrl ? pictureFile(`map ${dimension} ${rx} ${rz}`, tile.dataUrl) : null;
                },
            }),
        ],
        commands: [
            needsCall(ctx, "setServerIcon", {
                id: "set-server-icon",
                name: t("games.minecraft.fileBlocks.setServerIcon.name"),
                category: t("blocks.categories.server"),
                icon: "image",
                description: t("games.minecraft.fileBlocks.setServerIcon.description"),
                text: t("games.minecraft.fileBlocks.setServerIcon.text"),
                inputs: { icon: { type: "image", name: t("games.minecraft.fileBlocks.setServerIcon.inputs.icon.name") } },
                run: async ({ icon }: { icon: BlockFile }) => {
                    if (icon.type !== "image/png") throw new Error(t("games.minecraft.fileBlocks.setServerIcon.notPng", { name: icon.name, type: icon.type }));
                    const png = await iconFromPng(await blockFileBytes(icon, MAX_ICON_BYTES));
                    await runGameCall(ctx, "setServerIcon", { png: png.toString("base64") });
                },
            }),
            needsCall(ctx, "removeServerIcon", {
                id: "remove-server-icon",
                name: t("games.minecraft.fileBlocks.removeServerIcon.name"),
                category: t("blocks.categories.server"),
                icon: "hide_image",
                description: t("games.minecraft.fileBlocks.removeServerIcon.description"),
                run: async () => {
                    await runGameCall(ctx, "removeServerIcon", undefined);
                },
            }),
            needsCall(ctx, "exportWorld", {
                id: "export-world",
                name: t("games.minecraft.fileBlocks.exportWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "download",
                description: t("games.minecraft.fileBlocks.exportWorld.description"),
                text: t("games.minecraft.fileBlocks.exportWorld.text"),
                inputs: { world: worldInput(ctx) },
                output: "file",
                outputName: t("games.minecraft.fileBlocks.exportWorld.outputName"),
                run: async ({ world }: { world: string }) => {
                    const { file } = await runGameCall(ctx, "exportWorld", { levelName: world });
                    try {
                        return await blockFile(`${world}.zip`, "application/zip", { path: nodePath.join(await ctx.root(), WORLD_TRANSFER_DIR, file) });
                    } finally {
                        await runGameCall(ctx, "discardWorldTransfer", { file });
                    }
                },
            }),
            needsCall(ctx, "importWorld", {
                id: "import-world",
                name: t("games.minecraft.fileBlocks.importWorld.name"),
                category: t("blocks.categories.worlds"),
                icon: "upload",
                description: t("games.minecraft.fileBlocks.importWorld.description"),
                text: t("games.minecraft.fileBlocks.importWorld.text"),
                inputs: { file: { type: "file", name: t("games.minecraft.fileBlocks.importWorld.inputs.file.name") }, world: { type: "text", name: t("games.minecraft.fileBlocks.importWorld.inputs.world.name"), maxLength: 64 } },
                run: async ({ file, world }: { file: BlockFile; world: string }) => {
                    const name = `blocks-${randomUUID()}.zip`;
                    const dir = nodePath.join(await ctx.root(), WORLD_TRANSFER_DIR);
                    try {
                        await nodeFs.mkdir(dir, { recursive: true });
                        await writeBlockFile(file, nodePath.join(dir, name));
                        // the import removes the zip once it has read it, whether it took or not
                        await runGameCall(ctx, "importWorld", { file: name, levelName: world });
                    } catch (err) {
                        // one refused before it read the zip (another transfer running) leaves it
                        await nodeFs.rm(nodePath.join(dir, name), { force: true });
                        throw err;
                    }
                },
            }),
            uploadBlock(ctx, "upload-plugin", t("games.minecraft.fileBlocks.uploadPlugin.name"), t("serviceMain.categories.plugins"), "uploadPlugins", t("games.minecraft.fileBlocks.uploadPlugin.fileInput"), t("games.minecraft.fileBlocks.uploadPlugin.description"), t("games.minecraft.fileBlocks.uploadPlugin.text")),
            uploadBlock(ctx, "upload-datapack", t("games.minecraft.fileBlocks.uploadDatapack.name"), t("serviceMain.categories.datapacks"), "uploadDatapacks", t("games.minecraft.fileBlocks.uploadDatapack.fileInput"), t("games.minecraft.fileBlocks.uploadDatapack.description"), t("games.minecraft.fileBlocks.uploadDatapack.text")),
            uploadBlock(ctx, "upload-modpack", t("games.minecraft.fileBlocks.uploadModpack.name"), t("serviceMain.categories.modpack"), "uploadModpack", t("games.minecraft.fileBlocks.uploadModpack.fileInput"), t("games.minecraft.fileBlocks.uploadModpack.description"), t("games.minecraft.fileBlocks.uploadModpack.text"), "pack.mrpack"),
        ],
    };
}
