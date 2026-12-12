// A new language shows once the window reloads: the words already on screen
// were written in the old one. Settings opens again where it was, and the
// panel that showed opens again too (useShellNavigation.ts).
import type { SettingsPlace, SettingsSection } from "../components/settings/SettingsModal";

const REOPEN_KEY = "paperboard:settings-after-language";

/** Reloads the window, to open Settings at `place` again. */
export function reloadShowingSettings(place: SettingsPlace): void {
    try {
        sessionStorage.setItem(REOPEN_KEY, JSON.stringify(place));
    } catch {
        // quiet: the window then starts on the launcher, in the new language
    }
    location.reload();
}

/** Where Settings was before a language change reloaded the window, once. */
export function takeSettingsAfterReload(): SettingsPlace | null {
    try {
        const kept: unknown = JSON.parse(sessionStorage.getItem(REOPEN_KEY) ?? "null");
        sessionStorage.removeItem(REOPEN_KEY);
        if (typeof kept !== "object" || kept === null || !("section" in kept) || typeof kept.section !== "string") return null;
        const computerId = "computerId" in kept && typeof kept.computerId === "string" ? kept.computerId : undefined;
        return { section: kept.section as SettingsSection, computerId };
    } catch {
        // quiet: the window then starts on the launcher, as a new one does
        return null;
    }
}
