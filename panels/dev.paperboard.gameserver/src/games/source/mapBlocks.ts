// The map blocks of a Source game (Counter-Strike 2, Team Fortress 2, Garry's
// Mod): the maps it can play, the one it plays now, and changing it as the
// Overview does.
import type { BlockSet } from "@mileniumhq/paperapi";
import type { Server } from "../../service/server";
import { SOURCE_CALLS as ids } from "./index";
import { workshopName } from "./workshop";

/** Every map the server can change to: its installed maps, and the Steam Workshop maps added to it in a game that has them. */
async function playableMaps(server: Server): Promise<string[]> {
    const calls = await server.game.calls();
    const installed = calls[ids.maps];
    if (!installed) throw new Error(`${server.definition.name} has no maps`);
    const workshop = calls[ids.workshopMaps];
    return [...(await installed(server, undefined)), ...(workshop ? (await workshop(server, undefined)).map((map) => workshopName(map.id)) : [])];
}

export async function mapBlocks(server: Server): Promise<BlockSet> {
    const { runGameCall } = await import("../../service/blocks");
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
        ],
        commands: [
            {
                id: "change-map",
                name: "Change Map",
                category: "Maps",
                icon: "map",
                description: "Changes the map the server plays, at once on a running server, and makes it the one it starts on",
                text: "Change the map to {map}",
                inputs: { map: { type: "text", name: "Map", choices: async () => (await playableMaps(server)).map((map) => ({ label: map, value: map })) } },
                run: async ({ map }: { map: string }) => {
                    await runGameCall(server, ids.changeMap, { map });
                },
            },
        ],
    };
}
