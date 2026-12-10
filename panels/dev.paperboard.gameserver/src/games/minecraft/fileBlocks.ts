// Minecraft's blocks that take or give a file: the server's icon, a player's
// head, a picture of the map, a world as a zip, and add-ons uploaded from a
// file. Each runs the call its tab runs.
import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import * as nodePath from "node:path";
import type { Server } from "../../service/server";
import { blockFile, blockFileBytes, MAX_BLOCK_FILE_BYTES, type BlockFile, type BlockSet } from "@mileniumhq/paperapi";
import { needsCall, pictureFile, runGameCall, withStagedFile } from "../../service/blocks";
import { iconFromPng } from "../../service/serverIcon";
import { listWorlds } from "../../service/worlds";
import { DIMENSION_LABELS, MAP_DIMENSIONS, REGION_BLOCKS, type MapDimension } from "../../core/map";
import { WORLD_TRANSFER_DIR } from "../../core/worldArchive";

const megabytes = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MB`;

/** A world of the server, picked from the ones it has. */
const worldInput = (ctx: Server) => ({
    type: "text",
    name: "World",
    choices: async () => (await listWorlds(ctx)).map((w) => ({ label: w.name, value: w.name })),
}) as const;

/** An add-on file uploaded as the tab's Upload does, through its staging folder; `as` is the one name a call that takes one file reads. */
function uploadBlock(ctx: Server, id: string, name: string, category: string, call: "uploadPlugins" | "uploadDatapacks" | "uploadModpack", description: string, as?: string) {
    return needsCall(ctx, call, {
        id,
        name,
        category,
        icon: "upload_file",
        description,
        text: `${name} {file}`,
        inputs: { file: { type: "file", name: "File" } },
        run: async ({ file }: { file: BlockFile }) => {
            const extension = as ? nodePath.extname(as) : "";
            if (extension && nodePath.extname(file.name).toLowerCase() !== extension) throw new Error(`${name} takes a ${extension} file, and ${file.name} isn't one`);
            await withStagedFile(ctx, file, (stage) => runGameCall(ctx, call, { stage }), as);
        },
    });
}

export function fileBlocks(ctx: Server): BlockSet {
    return {
        values: [
            needsCall(ctx, "readServerIcon", {
                id: "server-icon",
                name: "Server Icon",
                category: "Server",
                icon: "image",
                description: "The picture players see beside the server in their server list; none when it has none",
                type: "image",
                optional: true,
                read: async () => {
                    const icon = await runGameCall(ctx, "readServerIcon", undefined);
                    return icon === null ? null : pictureFile("server-icon", icon);
                },
            }),
            needsCall(ctx, "getPlayerSkin", {
                id: "player-head",
                name: "Player Head",
                category: "Players",
                icon: "face",
                description: "A picture of a player's head, from their skin; none when their skin can't be found",
                text: "head of {player}",
                inputs: { player: { type: "player", name: "Player" } },
                type: "image",
                optional: true,
                read: async ({ player }: { player: string }) => {
                    const head = await runGameCall(ctx, "getPlayerSkin", { player });
                    return head === null ? null : pictureFile(player, head);
                },
            }),
            needsCall(ctx, "renderMapTile", {
                id: "map-picture",
                name: "Map Picture",
                category: "Maps",
                icon: "map",
                description: `A picture of the active world from above, the ${REGION_BLOCKS} by ${REGION_BLOCKS} blocks around a spot, as the Map tab draws it; none where nobody has been`,
                text: "map around x {x} z {z} in {dimension}",
                inputs: {
                    x: { type: "number", name: "X", integer: true },
                    z: { type: "number", name: "Z", integer: true },
                    dimension: { type: "text", name: "Dimension", default: "overworld", choices: MAP_DIMENSIONS.map((d) => ({ label: DIMENSION_LABELS[d], value: d })) },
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
                name: "Set Server Icon",
                category: "Server",
                icon: "image",
                description: "Sets the picture players see beside the server in their server list from a PNG, made 64 by 64 as the game shows it",
                text: "Set the server icon to {icon}",
                inputs: { icon: { type: "image", name: "Icon" } },
                run: async ({ icon }: { icon: BlockFile }) => {
                    if (icon.type !== "image/png") throw new Error(`A server icon is made from a PNG, and ${icon.name} is ${icon.type}`);
                    const png = await iconFromPng(blockFileBytes(icon));
                    await runGameCall(ctx, "setServerIcon", { png: png.toString("base64") });
                },
            }),
            needsCall(ctx, "removeServerIcon", {
                id: "remove-server-icon",
                name: "Remove Server Icon",
                category: "Server",
                icon: "hide_image",
                description: "Takes the server's icon away, so players see the game's own",
                run: async () => {
                    await runGameCall(ctx, "removeServerIcon", undefined);
                },
            }),
            needsCall(ctx, "exportWorld", {
                id: "export-world",
                name: "Export World",
                category: "Worlds",
                icon: "download",
                description: `Zips a world with its Nether and End, as Worlds' Download does, to hand to another block. At most ${megabytes(MAX_BLOCK_FILE_BYTES)}; download a bigger one from the Worlds tab`,
                text: "Export world {world}",
                inputs: { world: worldInput(ctx) },
                output: "file",
                outputName: "World",
                run: async ({ world }: { world: string }) => {
                    const { file, bytes } = await runGameCall(ctx, "exportWorld", { levelName: world });
                    try {
                        if (bytes > MAX_BLOCK_FILE_BYTES) {
                            throw new Error(`${world} is ${megabytes(bytes)} zipped, more than a block can hand on (${megabytes(MAX_BLOCK_FILE_BYTES)}); download it from the Worlds tab`);
                        }
                        const zip = await nodeFs.readFile(nodePath.join(await ctx.root(), WORLD_TRANSFER_DIR, file));
                        return blockFile(`${world}.zip`, "application/zip", zip);
                    } finally {
                        await runGameCall(ctx, "discardWorldTransfer", { file });
                    }
                },
            }),
            needsCall(ctx, "importWorld", {
                id: "import-world",
                name: "Import World",
                category: "Worlds",
                icon: "upload",
                description: "Adds a world from a zip, as Worlds' Upload does; it's played once Switch World picks it",
                text: "Import world {file} as {world}",
                inputs: { file: { type: "file", name: "File" }, world: { type: "text", name: "World", maxLength: 64 } },
                run: async ({ file, world }: { file: BlockFile; world: string }) => {
                    const name = `blocks-${randomUUID()}.zip`;
                    const dir = nodePath.join(await ctx.root(), WORLD_TRANSFER_DIR);
                    try {
                        await nodeFs.mkdir(dir, { recursive: true });
                        await nodeFs.writeFile(nodePath.join(dir, name), blockFileBytes(file));
                        // the import removes the zip once it has read it, whether it took or not
                        await runGameCall(ctx, "importWorld", { file: name, levelName: world });
                    } catch (err) {
                        // one refused before it read the zip (another transfer running) leaves it
                        await nodeFs.rm(nodePath.join(dir, name), { force: true });
                        throw err;
                    }
                },
            }),
            uploadBlock(ctx, "upload-plugin", "Upload Plugin", "Plugins", "uploadPlugins", "Adds a plugin or mod from its jar file, as the Plugins tab's Upload does; it loads when the server next starts"),
            uploadBlock(ctx, "upload-datapack", "Upload Datapack", "Datapacks", "uploadDatapacks", "Adds a datapack from its zip file to the active world, as the Datapacks tab's Upload does"),
            uploadBlock(ctx, "upload-modpack", "Upload Modpack", "Modpack", "uploadModpack", "Installs a modpack from its .mrpack file in place of the server's mods, as the Modpack tab's Upload does, while the server is stopped", "pack.mrpack"),
        ],
    };
}
