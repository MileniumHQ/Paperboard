// Build-time-only Paperboard Cloud origin configuration.
// Cloud origin is NEVER a user-editable setting and NEVER appears in Settings > Endpoints.
// In public builds where no build-time URL is compiled in (and PAPERBOARD_CLOUD_URL is unset
// in dev), Cloud is completely disabled (`origin: null`, `enabled: false`).

declare const __PAPERBOARD_CLOUD_URL__: string | undefined;

export interface CloudConfig {
    enabled: boolean;
    origin: string | null;
}

function normalizeOrigin(raw: string | undefined | null): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return null;
        }
        return parsed.origin;
    } catch {
        // quiet: invalid URL disables Cloud rather than throwing on startup
        return null;
    }
}

/**
 * Resolves the build-time Cloud origin.
 * Precedence:
 *  1. Build-time constant `__PAPERBOARD_CLOUD_URL__` (injected in commercial builds)
 *  2. `process.env.PAPERBOARD_CLOUD_URL` (for local development / tests)
 *  3. `null` (Cloud disabled in public builds)
 */
export function getCloudOrigin(override?: string | null): string | null {
    if (override !== undefined) {
        return normalizeOrigin(override);
    }
    const compiled =
        typeof __PAPERBOARD_CLOUD_URL__ === "string" ? __PAPERBOARD_CLOUD_URL__ : undefined;
    if (compiled) {
        return normalizeOrigin(compiled);
    }
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
    const envUrl = proc?.env?.PAPERBOARD_CLOUD_URL;
    return normalizeOrigin(envUrl);
}

export function getCloudConfig(override?: string | null): CloudConfig {
    const origin = getCloudOrigin(override);
    return {
        enabled: origin !== null,
        origin,
    };
}
