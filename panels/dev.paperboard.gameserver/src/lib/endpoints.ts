// The online services Game Server talks to, by the id its manifest.json
// declares each under "endpoints". Asked at each use, never kept: a URL
// changed in Settings counts from the next request.
import { endpointsApi } from "@mileniumhq/paperapi";
import { PANEL_ID } from "../service/contract";

export type GameServerEndpoint =
    | "modrinth"
    | "papermc"
    | "fabric"
    | "forge-files"
    | "forge-maven"
    | "neoforge"
    | "minecraft-versions"
    | "mojang-accounts"
    | "mojang-sessions"
    | "minecraft-textures"
    | "geysermc-downloads"
    | "geysermc-api"
    | "steam-community"
    | "modscan"
    | "factorio"
    | "terraria"
    | "github"
    | "tf2-wiki";

/** The base URL one of Game Server's services uses now, with no trailing slash. */
export const endpoint = (id: GameServerEndpoint): Promise<string> => endpointsApi.get(id, PANEL_ID);
