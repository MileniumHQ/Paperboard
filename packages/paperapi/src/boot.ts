// Service boot context: the credential bundle a panel service is GRANTED at
// start, never discovered from ambient state.
//
// Two boot shapes exist, and both land here as one captured context:
// - In-process services (daemon imports the bundled service module): the
//   daemon publishes `globalThis.__PAPERBOARD_SERVICE_BOOT` immediately
//   before the import and deletes it after. This module consumes it at
//   init — inside that window — so the service owns its credentials for
//   its whole lifetime, immune to later boots or env changes.
// - Spawned services (own process): the daemon sets PAPERBOARD_PANEL_ID,
//   PAPERCRANE_PANEL_TOKEN (scoped `pcp_`), PAPERCRANE_PORT and
//   PAPERBOARD_COMPUTER_ID in the child env. The env is fixed for the process lifetime, so capturing it
//   once at init is equivalent to injection.
//
// Each panel bundles its own copy of PaperAPI (paperapi is not external in
// any panel build), so this module-scoped capture is per-service by
// construction: two in-process services cannot see each other's context,
// and no code path reads identity or credentials back out of process.env
// after init. Only the scoped panel token is accepted: the master token is
// not panel equipment, and the daemon strips it from service envs.

export interface ServiceBootContext {
    panelId: string;
    token: string;
    port: number;
    /** the id every paired computer knows the service's own by, when the daemon said */
    computerId?: string;
}

const BOOT_GLOBAL = "__PAPERBOARD_SERVICE_BOOT";

let cached: ServiceBootContext | null = null;
let captured = false;
// why this process was booted as a service but holds no usable context
let refusal: string | null = null;

function fromGlobal(): ServiceBootContext | null {
    if (typeof globalThis === "undefined") return null;
    const raw = (globalThis as any)[BOOT_GLOBAL];
    if (raw === undefined) return null;
    // consume-once: the context belongs to the module that captured it
    delete (globalThis as any)[BOOT_GLOBAL];
    if (
        !raw ||
        typeof raw.panelId !== "string" ||
        raw.panelId.length === 0 ||
        typeof raw.token !== "string" ||
        raw.token.length === 0 ||
        !Number.isInteger(raw.port) ||
        raw.port <= 0
    ) {
        // a malformed boot context is a daemon bug — fail closed, loudly,
        // rather than guessing credentials from anywhere else
        refusal = "The daemon booted this service with a malformed boot context (panelId, token and port are required)";
        console.error(
            "[paperapi] malformed service boot context refused (panelId/token/port required)",
        );
        return null;
    }
    return { panelId: raw.panelId, token: raw.token, port: raw.port, ...computerIdIn(raw.computerId) };
}

function fromEnv(): ServiceBootContext | null {
    if (typeof process === "undefined" || !process.env) return null;
    const panelId = process.env.PAPERBOARD_PANEL_ID;
    if (!panelId) return null;
    // named as a panel's service: anything short of a full context is
    // refused, never completed from crane.json or the host token
    const incomplete = (what: string) => {
        refusal = `This process was started as ${panelId}'s service, but ${what}`;
        return null;
    };
    const portRaw = process.env.PAPERCRANE_PORT;
    const port = Number(portRaw);
    if (!portRaw || !Number.isInteger(port) || port <= 0) return incomplete("PAPERCRANE_PORT is not a port");
    // a service authenticates as its panel, never as the host
    const token = process.env.PAPERCRANE_PANEL_TOKEN;
    if (!token) return incomplete("PAPERCRANE_PANEL_TOKEN is not set");
    return { panelId, token, port, ...computerIdIn(process.env.PAPERBOARD_COMPUTER_ID) };
}

const computerIdIn = (said: unknown): { computerId?: string } => (typeof said === "string" && said ? { computerId: said } : {});

// Resolves the boot context exactly once per module instance. The in-process
// global is consumed at module init (it only exists during the import
// window); spawned-service env is captured on first need.
export function serviceBootContext(): ServiceBootContext | null {
    if (captured) return cached;
    const ctx = fromGlobal() ?? fromEnv();
    if (ctx) {
        cached = ctx;
        captured = true;
    }
    return cached;
}

// Explicit (re)capture for embedders and tests that set the boot context or
// env after this module initialized. Not part of the panel-facing surface.
export function captureServiceBootContext(): ServiceBootContext | null {
    refusal = null;
    const ctx = fromGlobal() ?? fromEnv();
    cached = ctx;
    captured = ctx !== null;
    return ctx;
}

/** Why this process was started as a service yet has no usable boot context, or null when it wasn't. */
export function serviceBootRefusal(): string | null {
    return captured ? null : refusal;
}

// module init: claim the in-process boot window if it is open right now
const initial = fromGlobal();
if (initial) {
    cached = initial;
    captured = true;
}
