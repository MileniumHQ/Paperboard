import { RPC_ROUTES } from "./ipc";
import { PAPERBOARD_ENDPOINTS_OWNER } from "./endpointManifest";
import {
    REGISTRY_INDEX_MAX_BYTES,
    REGISTRY_INDEX_TIMEOUT_MS,
    fetchRegistryJson,
} from "./registryFetch";

export { fetchRegistryJson };

/**
 * The registry the computer at `scope` installs panels from: Paperboard's
 * "registry" endpoint, as that computer's daemon has it. Asked each time, so
 * what a page shows is what the daemon will install.
 */
export function registryUrl(scope?: string): Promise<string> {
    return RPC_ROUTES["endpoints-get"].call(scope, { owner: PAPERBOARD_ENDPOINTS_OWNER, id: "registry" });
}

export async function fetchRegistryIndex(
    timeoutMs: number = REGISTRY_INDEX_TIMEOUT_MS,
    maxBytes: number = REGISTRY_INDEX_MAX_BYTES,
    scope?: string,
): Promise<Record<string, any>> {
    return fetchRegistryJson(`${await registryUrl(scope)}/panels/index.json`, timeoutMs, maxBytes);
}

// config ids are panel ids or shell documents (app settings); the daemon
// validates the shape at its boundary, this only refuses a missing id
function requireConfigId(id: unknown): string {
    if (typeof id !== "string" || !id) {
        throw new Error("config calls need an explicit config id (usually your panel id)");
    }
    return id;
}

// panel configuration persistence. The config id is always explicit: a
// document's own identity is ambient, never a claim to a panel's config.
// Scope omitted = the transport this document was granted.
//
// No path: the panel's config document, stored in configs/<panelId>.json.
// With a panel-relative path (tabs.json, canvas.json): workspace data in
// the panel's own files dir, files/<panelId>/<path>.json. Values are JSON
// and bounded; workspaces are not a blob store.
export const config = {
    get: async <T = any>(id: string, path?: string, scope?: string): Promise<T> => {
        // the document as it was saved: T is what its caller reads it as
        const data: unknown = await RPC_ROUTES["config-get"].call(scope, { id: requireConfigId(id), path });
        return data as T;
    },
    /** resolves with true once the value is written; a failed write rejects */
    set: (data: any, id: string, path?: string, scope?: string): Promise<true> =>
        RPC_ROUTES["config-set"].call(scope, { id: requireConfigId(id), data, path }),
};

export const configApi = config;
