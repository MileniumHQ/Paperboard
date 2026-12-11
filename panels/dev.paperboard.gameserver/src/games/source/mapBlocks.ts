// The map blocks of a Source game (Counter-Strike 2, Team Fortress 2, Garry's
// Mod): the maps it can play, the one it plays now, changing it as the
// Overview does, and, in a game that has them, its rotation, its Steam
// Workshop maps and their pictures, as the Maps tab has them.
import type { BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { SOURCE_CALLS as ids } from "./index";
import { pastedWorkshopIds, workshopId, workshopName } from "./workshop";

/** Every map the server can change to: its installed maps, and the Steam Workshop maps added to it in a game that has them. */
async function playableMaps(server: Server): Promise<string[]> {
    const calls = await server.game.calls();
    const installed = calls[ids.maps];
    if (!installed) throw new Error(`${server.definition.name} has no maps`);
    const workshop = calls[ids.workshopMaps];
    return [...(await installed(server, undefined)), ...(workshop ? (await workshop(server, undefined)).map((map) => workshopName(map.id)) : [])];
}

export async function mapBlocks(server: Server): Promise<BlockSet> {
    const { needsCall, pictureFile, runGameCall } = await import("../../service/blocks");
    // the installed and Workshop maps are offered, and any other map is taken by name: the server checks it has it
    const map = { type: "text", name: "Map", anyValue: true, choices: async () => (await playableMaps(server)).map((map) => ({ label: map, value: map })) };
    const workshopMaps = () => runGameCall(server, ids.workshopMaps, undefined);
    return {
        values: [
            {
                id: "maps",
                name: "Maps",
                category: "Maps",
                icon: "map",
                description: "The maps the server can play: the ones installed, and the Steam Workshop maps added to it",
                type: "list<text>",
                read: () => playableMaps(server),
            },
            {
                id: "current-map",
                name: "Current Map",
                category: "Maps",
                icon: "map",
                description: "The map the running server plays now",
                type: "text",
                read: () => {
                    if (server.state.serverStatus !== "online") throw new Error("The server is not online, so it plays no map");
                    if (!server.state.serverLevel) throw new Error("The server has not said which map it plays yet");
                    return server.state.serverLevel;
                },
            },
            needsCall(server, ids.mapPicture, {
                id: "map-picture",
                name: "Map Picture",
                category: "Maps",
                icon: "image",
                description: "A map's picture, as the Overview shows it; none for a map the game has no picture of",
                text: "Picture of map {map}",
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
                name: "Map Rotation",
                category: "Maps",
                icon: "repeat",
                description: "The maps the server plays through in order, then starts over, as the Maps tab lists them",
                type: "list<text>",
                read: async () => (await runGameCall(server, ids.mapCycle, undefined)).maps,
            }),
            needsCall(server, ids.workshopMaps, {
                id: "workshop-maps",
                name: "Workshop Maps",
                category: "Maps",
                icon: "travel_explore",
                description: "The Steam Workshop maps added to the server, by the names the server plays them by",
                type: "list<text>",
                read: async () => (await workshopMaps()).map((m) => workshopName(m.id)),
            }),
        ],
        commands: [
            {
                id: "change-map",
                name: "Change Map",
                category: "Maps",
                icon: "map",
                description: "Changes the map the server plays, at once on a running server, and makes it the one it starts on",
                text: "Change the map to {map}",
                inputs: { map },
                run: async ({ map }: { map: string }) => {
                    await runGameCall(server, ids.changeMap, { map });
                },
            },
            needsCall(server, ids.mapCycleSet, {
                id: "set-map-rotation",
                name: "Set Map Rotation",
                category: "Maps",
                icon: "repeat",
                description: "Makes these maps the ones the server plays through, in order, as the Maps tab does; a running server takes them at its next map",
                text: "Set the map rotation to {maps}",
                inputs: { maps: { type: "list<text>", name: "Maps" } },
                run: async ({ maps }: { maps: string[] }) => {
                    await runGameCall(server, ids.mapCycleSet, { maps });
                },
            }),
            needsCall(server, ids.mapCycleSet, {
                id: "reset-map-rotation",
                name: "Reset Map Rotation",
                category: "Maps",
                icon: "restart_alt",
                description: "Hands the rotation back to the game's own map cycle, as the Maps tab's reset does",
                run: async () => {
                    await runGameCall(server, ids.mapCycleSet, { maps: null });
                },
            }),
            needsCall(server, ids.workshopAdd, {
                id: "add-workshop-map",
                name: "Add Workshop Map",
                category: "Maps",
                icon: "add_location_alt",
                description: "Adds a Steam Workshop map, as the Maps tab does, so the server can change to it and cycle through it; gives the map's name",
                text: "Add Workshop map {item}",
                inputs: {
                    item: {
                        type: "text",
                        name: "Workshop Item",
                        description: "Its Steam Workshop id or link",
                        anyValue: true,
                        choices: async () => (await runGameCall(server, ids.workshopFind, { query: "" })).items.map((m) => ({ label: m.title, value: m.id })),
                    },
                },
                output: "text",
                outputName: "Added Map",
                run: async ({ item }: { item: string }) => {
                    const [id] = pastedWorkshopIds(item);
                    if (!id) throw new Error(`"${item}" is no Steam Workshop id or link`);
                    await runGameCall(server, ids.workshopAdd, { id });
                    return workshopName(id);
                },
            }),
            needsCall(server, ids.workshopRemove, {
                id: "remove-workshop-map",
                name: "Remove Workshop Map",
                category: "Maps",
                icon: "wrong_location",
                description: "Takes a Steam Workshop map off the server, as the Maps tab does; refused while the server starts on it, cycles through it or plays it",
                text: "Remove Workshop map {map}",
                inputs: { map: { type: "text", name: "Map", choices: async () => (await workshopMaps()).map((m) => ({ label: m.title, value: workshopName(m.id) })) } },
                run: async ({ map }: { map: string }) => {
                    const id = workshopId(map);
                    if (!id) throw new Error(`${map} is no Steam Workshop map`);
                    await runGameCall(server, ids.workshopRemove, { id });
                },
            }),
        ],
    };
}
