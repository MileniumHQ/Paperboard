// Endpoint overrides, in local/endpoints.json: the URLs someone changed in
// Settings, by owner and endpoint id. Only what differs from a manifest is
// kept. Read on every ask, so the daemon, the app and a panel all see one
// file and a change counts from the next request.
import * as fs from "fs";
import * as path from "path";
import {
    PAPERBOARD_ENDPOINTS,
    PAPERBOARD_ENDPOINTS_OWNER,
    ownEntry,
    resolveEndpoint,
    validateEndpointOverrides,
    withEndpoint,
    type EndpointDeclarations,
    type EndpointOverrides,
    type PaperboardEndpoint,
} from "@mileniumhq/paperapi/endpointManifest";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { getLocalDir } from "./paths";
import { writeJsonAtomicSync } from "./storage";

export const endpointsFile = (localDir = getLocalDir()) => path.join(localDir, "endpoints.json");

/** The overrides kept; none when the file isn't there. A file that can't be read is an error, not "no overrides". */
export function readEndpointOverrides(localDir?: string): EndpointOverrides {
    const file = endpointsFile(localDir);
    let text: string;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
        throw err;
    }
    try {
        return validateEndpointOverrides(JSON.parse(text));
    } catch (err) {
        throw new Error(`The changed endpoints in ${file} can't be read: ${errorMessage(err)}`);
    }
}

/** Keeps one endpoint's URL, or its default again when `url` is null; answers the URL it uses now. */
export function setEndpointOverride(owner: string, declared: EndpointDeclarations, id: string, url: string | null, localDir?: string): string {
    const declaration = ownEntry(declared, id);
    if (!declaration) throw new Error(`"${owner}" declares no endpoint "${id}"`);
    const next = withEndpoint(readEndpointOverrides(localDir), owner, id, url, declaration.url);
    writeJsonAtomicSync(endpointsFile(localDir), next);
    return resolveEndpoint(declared, next, owner, id);
}

/** The URL one of Paperboard's own services uses now. */
export function paperboardEndpoint(id: PaperboardEndpoint, localDir?: string): string {
    return resolveEndpoint(PAPERBOARD_ENDPOINTS, readEndpointOverrides(localDir), PAPERBOARD_ENDPOINTS_OWNER, id);
}
