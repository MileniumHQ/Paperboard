// The panel's side of endpoints: the URL one of its declared services uses now.
import { RPC_ROUTES } from "./ipc";
import { isEndpointId, type EndpointOwner } from "./endpointManifest";

export const createEndpointsApi = (scope?: string) => ({
    /**
     * The base URL of one of the panel's endpoints, as Settings has it now.
     * Ask each time it's needed rather than keeping it: a change takes effect
     * on the next call. Throws for an id the manifest doesn't declare.
     */
    get: (id: string, panelId: string): Promise<string> => {
        if (!isEndpointId(id)) throw new Error(`[paperapi] "${id}" isn't an endpoint id`);
        if (typeof panelId !== "string" || panelId === "") throw new Error("[paperapi] endpoints.get requires the panel's id");
        return RPC_ROUTES["endpoints-get"].call(scope, { owner: panelId, id });
    },

    /** Paperboard only: Paperboard's endpoints, then each installed panel's that declares some. */
    list: (): Promise<EndpointOwner[]> => RPC_ROUTES["endpoints-list"].call(scope, {}),

    /** Paperboard only: changes one endpoint's URL, or puts the manifest's back with null; resolves with the URL it uses now. */
    set: (owner: string, id: string, url: string | null): Promise<string> => RPC_ROUTES["endpoints-set"].call(scope, { owner, id, url }),
});

export const endpointsApi = createEndpointsApi();
export const endpoints = endpointsApi;
