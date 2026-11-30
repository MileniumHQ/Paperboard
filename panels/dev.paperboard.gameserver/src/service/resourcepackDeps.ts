import type { Server } from "./server";

import { apiFetch } from "../lib/userAgent";
import { fetchJson } from "../software/http";
import { updatePanelConfig } from "../games/minecraft/config";
import { readServerProperties, writeServerProperties } from "./serverProperties";
import type { ResourcePackDeps } from "./resourcepack";

/** The daemon-backed dependencies of the resource pack service. */
export function liveResourcePackDeps(ctx: Server): ResourcePackDeps {
    return {
        fetchJson,
        fetchPack: (url) => apiFetch(url),
        readProperties: () => readServerProperties(ctx),
        writeProperties: async (values) => {
            await writeServerProperties(ctx, values);
        },
        readConfig: async () => ctx.settings,
        writeConfig: (patch) => updatePanelConfig(ctx, patch),
    };
}
