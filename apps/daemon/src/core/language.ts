// The language this computer's daemon and its panels' services show: the one
// chosen in Settings → General (the "app-settings" document, local/app-settings.json),
// else the system's.
import * as fs from "fs";
import * as path from "path";
import { isLanguage, languageFor, type Language } from "@mileniumhq/paperapi/strings";
import { logger } from "./logger";

/** The system's languages, most preferred first: LANGUAGE's list, then the locale LANG gives Intl. */
export function systemLanguages(): string[] {
    const listed = (process.env.LANGUAGE ?? "").split(":").filter(Boolean).map((tag) => tag.replace(/\..*$/, "").replace("_", "-"));
    return [...listed, Intl.DateTimeFormat().resolvedOptions().locale];
}

/** The language chosen in the settings in `localDir`, or the system's when none is. */
export function chosenLanguage(localDir: string, system: readonly string[] = systemLanguages()): Language {
    let saved: unknown;
    try {
        saved = (JSON.parse(fs.readFileSync(path.join(localDir, "app-settings.json"), "utf8")) as { language?: unknown }).language;
    } catch (err: any) {
        // quiet: settings that can't be read are said by the shell, which reads the same file
        if (err?.code !== "ENOENT") logger.warn("[language] app settings unreadable; the system's language shows:", err);
    }
    return isLanguage(saved) ? saved : languageFor(system);
}
