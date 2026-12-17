// Cloud's words never reach the interface, even on a malformed error.
import { CLOUD_ERROR_CODES, cloudError, decode, type Untrusted } from "@mileniumhq/paperapi/cloud/trust";
import { t } from "./lang";

export function errorCode(body: Untrusted): string {
    try {
        return decode(cloudError, body).error;
    } catch {
        // quiet: malformed or unknown errors get the generic message below
        return "unknown";
    }
}

export function cloudErrorMessage(status: number, code: string): string {
    if (status === 0) return t("account.errors.offline");
    switch (code) {
        case "unauthenticated": return t("account.errors.signedOut");
        case "reauth_required":
        case "invalid_challenge":
        case "webauthn_failed": return t("account.errors.reauth");
        case "stale_revision":
        case "stale_version": return t("account.errors.stale");
        case "last_passkey": return t("account.errors.lastPasskey");
        case "invalid_code": return t("account.errors.badCode");
        case "rate_limited": return t("account.errors.rateLimited");
        case "no_passkeys": return t("account.errors.noPasskeys");
        case "passkey_management_restricted":
        case "recovery_session_restricted": return t("account.errors.recovery");
        case "passkey_not_linked": return t("account.errors.notLinked");
        default: return t("account.errors.unknown", { status, code: CLOUD_ERROR_CODES.find((known) => code === known) ?? "unknown" });
    }
}
