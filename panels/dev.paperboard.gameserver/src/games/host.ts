import type { GameDefinition } from "./types";
import { t } from "../lang";

const OS_NAMES: Readonly<Record<string, string>> = { linux: "Linux", win32: "Windows", darwin: "macOS" };
export const osName = (os: string) => OS_NAMES[os] ?? os;

/** "Linux and Windows", "Linux, Windows and macOS". */
function list(names: readonly string[]): string {
    return names.length <= 1 ? names.join("") : t("games.shared.listAnd", { rest: names.slice(0, -1).join(", "), last: names.at(-1)! });
}

/** A dedicated server's tested computers: the systems and CPUs it runs on natively. `server` names it, read when the refusal is made. */
export function hostRoutes(server: () => string, routes: { os: readonly string[]; arch: readonly string[] }): GameDefinition["hostSupport"] {
    return ({ os, arch }) => {
        if (!routes.arch.includes(arch)) return { supported: false, reason: t("games.shared.hostArchOnly", { server: server(), architectures: list(routes.arch) }) };
        if (!routes.os.includes(os)) return { supported: false, reason: t("games.shared.hostSystemNot", { server: server(), systems: list(routes.os.map(osName)), system: osName(os) }) };
        return { supported: true };
    };
}
