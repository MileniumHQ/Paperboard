// Endpoints: the base URLs of the online services a panel talks to, declared
// in its manifest so a person can point them somewhere else in Settings (a
// mirror, a self-hosted copy, a test server). Paperboard declares its own here.
//
//   "endpoints": {
//     "modrinth": { "name": "Modrinth", "url": "https://api.modrinth.com/v2" }
//   }
//
// A panel asks for the URL by id at the moment it needs it, so a change takes
// effect on its next request. One rule for the daemon, the packer and the shell;
// the call a panel makes is in endpoints.ts.

/** Whose endpoints Paperboard's own are listed under; panel ids are reverse domains, so none is this. */
export const PAPERBOARD_ENDPOINTS_OWNER = "paperboard";
export const MAX_ENDPOINTS_PER_PANEL = 32;
const MAX_ENDPOINT_NAME = 48;
const MAX_ENDPOINT_URL = 1024;
const ENDPOINT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface EndpointDeclaration {
    /** What Settings calls it. */
    name: string;
    /** Its base URL: http(s), no trailing slash. */
    url: string;
}

export type EndpointDeclarations = Record<string, EndpointDeclaration>;

/** Changed URLs, by owner (a panel id, or "paperboard") and endpoint id. */
export type EndpointOverrides = Record<string, Record<string, string>>;

/** One endpoint as Settings shows it. */
export interface ListedEndpoint {
    id: string;
    name: string;
    /** What is used now. */
    url: string;
    /** What the manifest says. */
    defaultUrl: string;
}

export interface EndpointOwner {
    /** a panel id, or "paperboard" */
    owner: string;
    endpoints: ListedEndpoint[];
}

export const PAPERBOARD_ENDPOINTS = {
    registry: { name: "Panel store", url: "https://origami.ariapis.com" },
    downloads: { name: "Updates", url: "https://i.paperboard.dev/pb" },
    issues: { name: "Issue reports", url: "https://issues.ariapis.com" },
} as const satisfies EndpointDeclarations;

export type PaperboardEndpoint = keyof typeof PAPERBOARD_ENDPOINTS;

/** `record[key]` when it is the record's own, never what Object.prototype has ("constructor", "toString"). */
export function ownEntry<T>(record: Record<string, T> | undefined, key: string): T | undefined {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export function isEndpointId(value: unknown): value is string {
    return typeof value === "string" && ENDPOINT_ID.test(value);
}

/** This computer: the one place a plain http:// endpoint can't be read or changed on the way. */
function isLoopback(hostname: string): boolean {
    return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(hostname);
}

/**
 * A base URL as it is kept: https (http only on this computer, since
 * endpoints deliver updates and panels), nothing after the path, no trailing
 * slash. Throws why it isn't one.
 */
export function endpointUrl(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") throw new Error("Enter a URL.");
    const text = value.trim();
    if (text.length > MAX_ENDPOINT_URL) throw new Error(`A URL can be at most ${MAX_ENDPOINT_URL} characters.`);
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        throw new Error("That isn't a URL.");
    }
    if (url.protocol === "http:" && !isLoopback(url.hostname)) throw new Error("The URL must start with https://. Only this computer may use http://.");
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The URL must start with https://.");
    if (url.username || url.password) throw new Error("Put sign-in details in the panel, not in the URL.");
    if (url.search || url.hash) throw new Error("A base URL ends at its path, with no ? or #.");
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** The manifest's `endpoints`, validated; none is an empty record. */
export function validateEndpointDeclarations(raw: unknown): EndpointDeclarations {
    if (raw === undefined) return {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("endpoints must be an object of id → { name, url }");
    const entries = Object.entries(raw);
    if (entries.length > MAX_ENDPOINTS_PER_PANEL) throw new Error(`a panel can declare at most ${MAX_ENDPOINTS_PER_PANEL} endpoints`);
    const declared: EndpointDeclarations = {};
    for (const [id, value] of entries) {
        if (!isEndpointId(id)) throw new Error(`endpoint id "${id}" must be lowercase letters, digits and dashes, at most 32`);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`endpoints.${id} must be { name, url }`);
        const { name, url } = value as Record<string, unknown>;
        if (typeof name !== "string" || name.trim() === "" || name.length > MAX_ENDPOINT_NAME) {
            throw new Error(`endpoints.${id}.name must be text of at most ${MAX_ENDPOINT_NAME} characters`);
        }
        let kept: string;
        try {
            kept = endpointUrl(url);
        } catch (err) {
            throw new Error(`endpoints.${id}.url: ${(err as Error).message}`);
        }
        declared[id] = { name: name.trim(), url: kept };
    }
    return declared;
}

/** The overrides file's contents; a value that isn't a kept URL refuses the whole file, never a part of it. */
export function validateEndpointOverrides(raw: unknown): EndpointOverrides {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("the endpoints file must hold an object");
    const kept: EndpointOverrides = {};
    for (const [owner, urls] of Object.entries(raw)) {
        if (!urls || typeof urls !== "object" || Array.isArray(urls)) throw new Error(`the endpoints file's "${owner}" must hold an object`);
        const own: Record<string, string> = {};
        for (const [id, url] of Object.entries(urls)) {
            if (!isEndpointId(id)) throw new Error(`the endpoints file names "${id}", which isn't an endpoint id`);
            own[id] = endpointUrl(url);
        }
        if (Object.keys(own).length > 0) kept[owner] = own;
    }
    return kept;
}

/** The URL an endpoint uses now. Throws for one its owner doesn't declare: there's nothing to fall back to. */
export function resolveEndpoint(declared: EndpointDeclarations, overrides: EndpointOverrides, owner: string, id: string): string {
    const declaration = ownEntry(declared, id);
    if (!declaration) throw new Error(`"${owner}" declares no endpoint "${id}"`);
    return ownEntry(ownEntry(overrides, owner), id) ?? declaration.url;
}

/** Every endpoint of one owner, as Settings lists them. */
export function listEndpoints(declared: EndpointDeclarations, overrides: EndpointOverrides, owner: string): ListedEndpoint[] {
    return Object.entries(declared).map(([id, { name, url }]) => ({ id, name, url: ownEntry(ownEntry(overrides, owner), id) ?? url, defaultUrl: url }));
}

/**
 * `overrides` with one endpoint changed: `url` null, or the default, goes back
 * to the default, so a file only ever holds what differs.
 */
export function withEndpoint(overrides: EndpointOverrides, owner: string, id: string, url: string | null, defaultUrl: string): EndpointOverrides {
    const own = { ...ownEntry(overrides, owner) };
    if (url === null || url === defaultUrl) delete own[id];
    else own[id] = url;
    const next = { ...overrides };
    if (Object.keys(own).length > 0) next[owner] = own;
    else delete next[owner];
    return next;
}
