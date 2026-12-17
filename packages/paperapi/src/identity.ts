// Identity comes from host injection, service boot, or explicit transport
// options. A document URL is an asset address, never a credential claim.

import { serviceBootContext } from "./boot";
import { requirePanelId } from "./panelIdentity";
import { panelPath, parsePanelPath } from "./panelPath";
import { injectedCrane } from "./transport/credentials";

export function grantedComputerId(): string {
    const computerId = injectedCrane()?.computerId;
    if (typeof computerId === "string" && computerId) return computerId;
    // Services and explicitly initialized shell transports connect locally.
    if (typeof window !== "undefined" && !serviceBootContext()) {
        throw new Error("Paperboard computer identity was not injected; initialize an explicit transport");
    }
    return "local";
}

let learnedComputerId: string | undefined;

/** The id every paired computer knows the one this document or service is connected to by; undefined until it's said. */
export function thisComputerId(): string | undefined {
    const given = injectedCrane()?.thisComputer;
    if (typeof given === "string" && given) return given;
    return serviceBootContext()?.computerId ?? learnedComputerId;
}

/** The daemon said which computer it is. */
export function learnThisComputer(id: string): void {
    learnedComputerId = id;
}

export function resolvePanelId(): string {
    if (typeof window !== "undefined") {
        const injected = injectedCrane()?.panelId;
        return typeof injected === "string" ? injected : "";
    }
    return serviceBootContext()?.panelId ?? "";
}

// Transport-level default panel id; opts.panelId is the transport's own
// explicit identity and wins over a granted boot identity.
export function resolveDefaultPanelId(optsPanelId: string | undefined): string {
    if (optsPanelId) return optsPanelId;
    return resolvePanelId();
}

// Address of an asset served from another panel's origin on the same
// computer (a sibling's icon in a picker, say). Electron serves every panel
// from panel://<computerId>.<panelId>/; a browser host from
// /_panel/<computer>/<panelId>/, naming the computer its own way (Paperboard
// Cloud names it by its Cloud id where the panel's grant says "local"). The
// shape follows the document this runs in: in a browser, the sibling's folder
// beside this panel's own; otherwise the granted computer, never assumed.
export function panelAssetUrl(panelId: string, subpath = ""): string {
    const target = requirePanelId(panelId);
    const computerId = grantedComputerId();
    const rest = subpath.replace(/^\.?\/+/, "");
    const own = resolvePanelId();
    const loc = (globalThis as any).location as Location | undefined;
    if (own && loc && (loc.protocol === "http:" || loc.protocol === "https:")) {
        const folder = parsePanelPath(loc.pathname);
        if (folder && folder.panelId === own) {
            return `${loc.protocol}//${loc.host}${panelPath(folder.computerId, target, rest)}`;
        }
    }
    return `panel://${computerId}.${target}/${rest}`;
}
