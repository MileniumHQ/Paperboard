import type { MenuItemConstructorOptions } from "electron";
import { t } from "../shared/lang";

export function traySummary(count: number | null): string {
    if (count === null) return t("tray.countUnavailable");
    return t("tray.running", { count });
}

export interface TrayActions {
    openWindow: () => void;
    /** Paperboard in the person's default browser, signed in */
    openInBrowser: () => void;
    quit: () => void;
}

// Shared by desktop and browser launches: one menu, one count readout.
export function trayMenu(count: number | null, actions: TrayActions): MenuItemConstructorOptions[] {
    return [
        { label: t("tray.open"), click: actions.openWindow },
        { label: t("tray.openInBrowser"), click: actions.openInBrowser },
        { type: "separator" },
        { label: traySummary(count), enabled: false },
        { type: "separator" },
        { label: t("tray.quit"), click: actions.quit },
    ];
}
