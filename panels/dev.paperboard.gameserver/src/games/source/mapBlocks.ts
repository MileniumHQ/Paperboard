// The map blocks of a Source game (Counter-Strike 2, Team Fortress 2, Garry's
// Mod): the maps it can play, the one it plays now, changing it as the
// Overview does, and, in a game that has them, its rotation, its Steam
// Workshop maps and their pictures, as the Maps tab has them.
import type { BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { SOURCE_CALLS as ids } from "./index";
import { pastedWorkshopIds, workshopId, workshopName } from "./workshop";
import { t } from "../../lang";

/** Every map the server can change to: its installed maps, and the Steam Workshop maps added to it in a game that has them. */
async function playableMaps(server: Server): Promise<string[]> {
    const calls = await server.game.calls();
    const installed = calls[ids.maps];
    if (!installed) throw new Error(t("games.source.blocks.noMaps", { game: server.definition.name }));
    const workshop = calls[ids.workshopMaps];
    return [...(await installed(server, undefined)), ...(workshop ? (await workshop(server, undefined)).map((map) => workshopName(map.id)) : [])];
}

export async function mapBlocks(server: Server): Promise<BlockSet> {
    const { needsCall, pictureFile, runGameCall } = await import("../../service/blocks");
    // the installed and Workshop maps are offered, and any other map is taken by name: the server checks it has it
    const map = { type: "text", name: t("games.source.blocks.mapInput"), anyValue: true, choices: async () => (await playableMaps(server)).map((map) => ({ label: map, value: map })) };
    const workshopMaps = () => runGameCall(server, ids.workshopMaps, undefined);
    return {
        values: [
            {
                id: "maps",
                name: t("games.source.blocks.maps.name"),
                category: t("serviceMain.categories.maps"),
                icon: "map",
                description: t("games.source.blocks.maps.description"),
                type: "list<text>",
                read: () => playableMaps(server),
            },
            {
                id: "current-map",
                name: t("games.source.blocks.currentMap.name"),
                category: t("serviceMain.categories.maps"),
                icon: "map",
                description: t("games.source.blocks.currentMap.description"),
                type: "text",
                read: () => {
                    if (server.state.serverStatus !== "online") throw new Error(t("games.source.blocks.currentMap.notOnline"));
                    if (!server.state.serverLevel) throw new Error(t("games.source.blocks.currentMap.notSaid"));
                    return server.state.serverLevel;
                },
            },
            needsCall(server, ids.mapPicture, {
                id: "map-picture",
                name: t("games.source.blocks.mapPicture.name"),
                category: t("serviceMain.categories.maps"),
                icon: "image",
                description: t("games.source.blocks.mapPicture.description"),
                text: t("games.source.blocks.mapPicture.text"),
                inputs: { map },
                type: "image",
                optional: true,
                read: async ({ map }: { map: string }) => {
                    const picture = await runGameCall(server, ids.mapPicture, { map });
                    return picture === null ? null : pictureFile(map.split("/").at(-1)!, picture);
                },
            }),
            needsCall(server, ids.mapCycle, {
                id: "map-rotation",
                name: t("games.source.blocks.mapRotation.name"),
                category: t("serviceMain.categories.maps"),
                icon: "repeat",
                description: t("games.source.blocks.mapRotation.description"),
                type: "list<text>",
                read: async () => (await runGameCall(server, ids.mapCycle, undefined)).maps,
            }),
            needsCall(server, ids.workshopMaps, {
                id: "workshop-maps",
                name: t("games.source.blocks.workshopMaps.name"),
                category: t("serviceMain.categories.maps"),
                icon: "travel_explore",
                description: t("games.source.blocks.workshopMaps.description"),
                type: "list<text>",
                read: async () => (await workshopMaps()).map((m) => workshopName(m.id)),
            }),
        ],
        commands: [
            {
                id: "change-map",
                name: t("games.source.blocks.changeMap.name"),
                category: t("serviceMain.categories.maps"),
                icon: "map",
                description: t("games.source.blocks.changeMap.description"),
                text: t("games.source.blocks.changeMap.text"),
                inputs: { map },
                run: async ({ map }: { map: string }) => {
                    await runGameCall(server, ids.changeMap, { map });
                },
            },
            needsCall(server, ids.mapCycleSet, {
                id: "set-map-rotation",
                name: t("games.source.blocks.setMapRotation.name"),
                category: t("serviceMain.categories.maps"),
                icon: "repeat",
                description: t("games.source.blocks.setMapRotation.description"),
                text: t("games.source.blocks.setMapRotation.text"),
                inputs: { maps: { type: "list<text>", name: t("games.source.blocks.setMapRotation.mapsInput") } },
                run: async ({ maps }: { maps: string[] }) => {
                    await runGameCall(server, ids.mapCycleSet, { maps });
                },
            }),
            needsCall(server, ids.mapCycleSet, {
                id: "reset-map-rotation",
                name: t("games.source.blocks.resetMapRotation.name"),
                category: t("serviceMain.categories.maps"),
                icon: "restart_alt",
                description: t("games.source.blocks.resetMapRotation.description"),
                run: async () => {
                    await runGameCall(server, ids.mapCycleSet, { maps: null });
                },
            }),
            needsCall(server, ids.workshopAdd, {
                id: "add-workshop-map",
                name: t("games.source.blocks.addWorkshopMap.name"),
                category: t("serviceMain.categories.maps"),
                icon: "add_location_alt",
                description: t("games.source.blocks.addWorkshopMap.description"),
                text: t("games.source.blocks.addWorkshopMap.text"),
                inputs: {
                    item: {
                        type: "text",
                        name: t("games.source.blocks.addWorkshopMap.itemInput"),
                        description: t("games.source.blocks.addWorkshopMap.itemInputDescription"),
                        anyValue: true,
                        choices: async () => (await runGameCall(server, ids.workshopFind, { query: "" })).items.map((m) => ({ label: m.title, value: m.id })),
                    },
                },
                output: "text",
                outputName: t("games.source.blocks.addWorkshopMap.output"),
                run: async ({ item }: { item: string }) => {
                    const [id] = pastedWorkshopIds(item);
                    if (!id) throw new Error(t("games.source.blocks.addWorkshopMap.notAnItem", { item }));
                    await runGameCall(server, ids.workshopAdd, { id });
                    return workshopName(id);
                },
            }),
            needsCall(server, ids.workshopRemove, {
                id: "remove-workshop-map",
                name: t("games.source.blocks.removeWorkshopMap.name"),
                category: t("serviceMain.categories.maps"),
                icon: "wrong_location",
                description: t("games.source.blocks.removeWorkshopMap.description"),
                text: t("games.source.blocks.removeWorkshopMap.text"),
                inputs: { map: { type: "text", name: t("games.source.blocks.mapInput"), choices: async () => (await workshopMaps()).map((m) => ({ label: m.title, value: workshopName(m.id) })) } },
                run: async ({ map }: { map: string }) => {
                    const id = workshopId(map);
                    if (!id) throw new Error(t("games.source.blocks.removeWorkshopMap.notAMap", { map }));
                    await runGameCall(server, ids.workshopRemove, { id });
                },
            }),
        ],
    };
}
