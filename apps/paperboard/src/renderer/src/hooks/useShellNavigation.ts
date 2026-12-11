import { batch, createEffect, createSignal, on } from "solid-js";
import { showError } from "@mileniumhq/paperui";
import { askPanelToLeave, unsavedPanels } from "../lib/unsavedPanels";
import type { usePanels } from "./usePanels";
import { t } from "../../../shared/lang";

export interface ShellNavigationOptions {
    panels: ReturnType<typeof usePanels>;
    /** the host's layout (AppProps.layout); it may change while the shell runs */
    layout: () => "desktop" | "phone";
}

/** One panel as it is opened: on the computer whose copy it is. */
export interface OpenedPanel {
    computerId: string;
    panelId: string;
}

// the panel the window shows, kept for this window alone: a reload opens it again
const SHOWN_KEY = "paperboard:shown-panel";

function readShown(): OpenedPanel | null {
    try {
        const kept: unknown = JSON.parse(sessionStorage.getItem(SHOWN_KEY) ?? "null");
        if (typeof kept !== "object" || kept === null || !("computerId" in kept) || !("panelId" in kept)) return null;
        const { computerId, panelId } = kept;
        return typeof computerId === "string" && typeof panelId === "string" ? { computerId, panelId } : null;
    } catch {
        // quiet: a reload then starts on the launcher, as a new window does
        return null;
    }
}

function keepShown(shown: OpenedPanel | null): void {
    try {
        if (shown) sessionStorage.setItem(SHOWN_KEY, JSON.stringify(shown));
        else sessionStorage.removeItem(SHOWN_KEY);
    } catch {
        // quiet: a reload then starts on the launcher, as a new window does
    }
}

// What the window shows: the launcher, or a panel over it.
export function useShellNavigation(options: ShellNavigationOptions) {
    const { openedPanels, openPanel, panelName } = options.panels;

    // the last one opened, which stays drawn as it leaves and under the launcher
    const [panel, setPanel] = createSignal<OpenedPanel | null>(null);
    const [open, setOpen] = createSignal(false);
    const mobile = () => options.layout() === "phone";
    const panelKey = () => {
        const shown = panel();
        return shown ? `${shown.computerId}::${shown.panelId}` : null;
    };

    // the panel shown before the window was reloaded, until it opens again or another place is chosen
    let restoring = readShown();
    // at once: the panel's loading screen measures where its icon flies to as
    // it mounts, so the area it is in has to show by then
    const show = (computerId: string, panelId: string) => batch(() => {
        restoring = null;
        openPanel(`${computerId}::${panelId}`);
        setPanel({ computerId, panelId });
        setOpen(true);
        keepShown({ computerId, panelId });
    });
    const home = () => {
        restoring = null;
        setOpen(false);
        keepShown(null);
    };

    // the panel shown before a reload, once its computer lists it: one that's gone or disabled stays closed,
    // and so does one whose computer couldn't say (off), rather than opening when it comes back later
    createEffect(on(() => restoring && ([options.panels.panelsByComputer()[restoring.computerId], options.panels.panelsLoadError()[restoring.computerId]] as const), (read) => {
        if (!restoring || !read) return;
        const [listed, failed] = read;
        const { computerId, panelId } = restoring;
        if (listed?.some((p) => p.id === panelId && !p.disabled)) show(computerId, panelId);
        else if (listed || failed) home();
    }));

    // its frame was let go (removed, disabled, its computer forgotten)
    createEffect(on(openedPanels, (opened) => {
        const key = panelKey();
        if (key && !opened.includes(key)) home();
    }));

    // A panel page holding unsaved work is shown and asked (its own dialog)
    // before the shell takes it away; false when one chose to stay.
    const mayClosePanels = async (keys: string[]): Promise<boolean> => {
        for (const key of keys) {
            if (!unsavedPanels().has(key)) continue;
            const [computerId, panelId] = key.split("::") as [string, string];
            show(computerId, panelId);
            const answer = await askPanelToLeave(key);
            if (answer.error) {
                showError(t("shell.unsavedAskFailed", { name: panelName(computerId, panelId) }), answer.error);
            }
            if (!answer.leave) return false;
        }
        return true;
    };

    return { mobile, open, panel, panelKey, show, home, mayClosePanels };
}
