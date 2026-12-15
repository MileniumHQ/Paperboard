// Cloud answers in codes, never sentences. The account pages and main's desktop
// session both say them here, so a person only ever reads their own language.
import { t } from "./lang";

/** a code Cloud answers with, in the person's language */
export function cloudErrorMessage(status: number, code: string): string {
    switch (code) {
        case "offline":
            return t("account.errors.offline");
        case "unauthorized":
        case "session_expired":
            return t("account.errors.signedOut");
        case "reauth_required":
        case "reauth_invalid":
            return t("account.errors.reauth");
        case "stale_revision":
        case "conflict":
            return t("account.errors.stale");
        case "last_passkey":
            return t("account.errors.lastPasskey");
        case "invalid_code":
        case "code_expired":
            return t("account.errors.badCode");
        case "user_code_mismatch":
            return t("account.errors.codeMismatch");
        case "rate_limited":
            return t("account.errors.rateLimited");
        case "recovery_session":
            return t("account.errors.recovery");
        default:
            return t("account.errors.unknown", { status, code });
    }
}
