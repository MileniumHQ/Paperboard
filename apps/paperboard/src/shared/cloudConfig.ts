// Build-time-only Paperboard Cloud origin configuration.
// Cloud origin is NEVER a user-editable setting and NEVER appears in Settings > Endpoints.
// In public builds where no build-time URL is compiled in (and PAPERBOARD_CLOUD_URL is unset
// in dev), Cloud is completely disabled (`origin: null`, `enabled: false`).
// The web app's origin (where passkeys sign) is Cloud's own unless a build sets it apart.

declare const __PAPERBOARD_CLOUD_URL__: string | undefined;
declare const __PAPERBOARD_CLOUD_APP_URL__: string | undefined;

export interface CloudConfig {
    enabled: boolean;
    origin: string | null;
    /** Cloud's web app, whose host is the passkeys' relying party; Cloud's own origin unless set apart */
    appOrigin: string | null;
}

function setting(compiled: string | undefined, env: string): string | undefined {
    if (compiled) return compiled;
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
    return proc?.env?.[env];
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
    return normalizeOrigin(
        setting(typeof __PAPERBOARD_CLOUD_URL__ === "string" ? __PAPERBOARD_CLOUD_URL__ : undefined, "PAPERBOARD_CLOUD_URL"),
    );
}

/**
 * Resolves the Cloud web app's origin the same way (`__PAPERBOARD_CLOUD_APP_URL__`,
 * then `PAPERBOARD_CLOUD_APP_URL`), falling back to the Cloud origin, which
 * serves the web app itself unless a build sets them apart.
 */
export function getCloudConfig(override?: string | null, appOverride?: string | null): CloudConfig {
    const origin = getCloudOrigin(override);
    if (!origin) return { enabled: false, origin: null, appOrigin: null };
    const app =
        appOverride !== undefined
            ? appOverride
            : setting(typeof __PAPERBOARD_CLOUD_APP_URL__ === "string" ? __PAPERBOARD_CLOUD_APP_URL__ : undefined, "PAPERBOARD_CLOUD_APP_URL");
    const appOrigin = app ? normalizeOrigin(app) : origin;
    // like a bad Cloud URL, a bad app URL leaves the build without Cloud
    if (!appOrigin) return { enabled: false, origin: null, appOrigin: null };
    return { enabled: true, origin, appOrigin };
}
