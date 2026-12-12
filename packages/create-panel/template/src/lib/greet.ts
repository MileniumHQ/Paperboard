// Pure greeting validation + formatting. Pure so the service's call and block stay a
// thin wire and the boundary rules are unit-tested without a daemon.
import { t } from "../lang";

export function buildGreeting(rawName: unknown): string {
    const name = String(rawName ?? "").trim();
    if (!name) {
        throw new Error(t("greet.nameRequired"));
    }
    if (name.length > 64) {
        throw new Error(t("greet.nameTooLong"));
    }
    return t("greet.greeting", { name });
}
