// Access tokens for cloud locations, got from the saved sign-in and kept
// until they are about to end.
import { logger } from "../core/logger";
import { expectOk, httpRequest, type HttpRequestInit, type HttpResult } from "./http";
import { t } from "../lang";

// one entry per location that is used, dropped when it is removed or signed in again
const cached = new Map<string, { token: string; expiresAt: number }>();
// the one being got for a location: what asks meanwhile waits for it
const asked = new Map<string, Promise<string>>();

export function forgetAccessToken(locationId: string): void {
    cached.delete(locationId);
    asked.delete(locationId);
}

export interface SignIn {
    locationId: string;
    /** whose it is, for people */
    service: string;
    tokenUrl: string;
    /** what the token request says beside its grant_type */
    form: Record<string, string>;
    /** a service that hands out a new refresh token with each access token: the new one is kept */
    onRefreshToken?: (token: string) => void;
}

export function accessToken(signIn: SignIn): Promise<string> {
    const { locationId } = signIn;
    const known = cached.get(locationId);
    if (known && known.expiresAt > Date.now() + 60_000) return Promise.resolve(known.token);
    const waiting = asked.get(locationId);
    if (waiting) return waiting;
    const asking: Promise<string> = refresh(signIn)
        .then(({ token, expiresAt, refreshToken }) => {
            // one forgotten meanwhile, signed in again or removed, isn't the location's anymore
            if (asked.get(locationId) === asking) {
                cached.set(locationId, { token, expiresAt });
                if (refreshToken) signIn.onRefreshToken?.(refreshToken);
            }
            return token;
        })
        .finally(() => {
            if (asked.get(locationId) === asking) asked.delete(locationId);
        });
    asked.set(locationId, asking);
    return asking;
}

async function refresh({ service, tokenUrl, form }: SignIn): Promise<{ token: string; expiresAt: number; refreshToken: string | null }> {
    const res = await httpRequest(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...form, grant_type: "refresh_token" }).toString(),
        maxBytes: 64 * 1024,
    });
    if (res.status === 400 || res.status === 401) throw new Error(t("backups.cloud.signInRefused", { service }));
    const body = JSON.parse(expectOk(res, t("backups.steps.refreshSignIn", { service })).body.toString("utf8"));
    if (typeof body.access_token !== "string") throw new Error(t("backups.cloud.noAccessToken", { service }));
    return { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000, refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null };
}

const TRIES = 4;
const WAIT_MAX_S = 60;

/** A request, made again when the service says to slow down, as long as it says. */
export async function patiently(url: string, init: HttpRequestInit = {}): Promise<HttpResult> {
    for (let left = TRIES - 1; ; left--) {
        const res = await httpRequest(url, init);
        if ((res.status !== 429 && res.status !== 503) || left === 0) return res;
        const seconds = Math.min(WAIT_MAX_S, Math.max(0, Number(res.headers["retry-after"] ?? 1) || 0));
        logger.info(`[backups] ${new URL(url).host} asks to wait ${seconds} s`);
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    }
}
