// The language this computer's daemon and its panels' services show: the one
// the app that drives it shows, wherever that app runs (system:language), and
// kept in local/language.json so a restart before the app connects again
// shows it too. Until an app has said one, the system's.
import * as fs from "fs";
import * as path from "path";
import { isLanguage, languageFor, type Language } from "@mileniumhq/paperapi/strings";
import { writeFileAtomic } from "./storage";

const LANGUAGE_FILE = "language.json";

/** The system's languages, most preferred first: LANGUAGE's list, then the locale LANG gives Intl. */
export function systemLanguages(): string[] {
    const listed = (process.env.LANGUAGE ?? "").split(":").filter(Boolean).map((tag) => tag.replace(/\..*$/, "").replace("_", "-"));
    return [...listed, Intl.DateTimeFormat().resolvedOptions().locale];
}

/** The language an app last said in `localDir`, or the system's when none has. Throws when the file is there but can't be read. */
export function keptLanguage(localDir: string, system: readonly string[] = systemLanguages()): Language {
    let text: string;
    try {
        text = fs.readFileSync(path.join(localDir, LANGUAGE_FILE), "utf8");
    } catch (err: any) {
        if (err?.code === "ENOENT") return languageFor(system);
        throw err;
    }
    const kept: unknown = (JSON.parse(text) as { language?: unknown }).language;
    if (!isLanguage(kept)) throw new Error(`${path.join(localDir, LANGUAGE_FILE)} names no language Paperboard is written in: ${JSON.stringify(kept)}`);
    return kept;
}

/** Keeps the language an app said, for every start after this one. */
export function keepLanguage(localDir: string, language: Language): Promise<void> {
    return writeFileAtomic(path.join(localDir, LANGUAGE_FILE), JSON.stringify({ language }));
}
