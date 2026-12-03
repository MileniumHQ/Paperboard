import { batch, createEffect, createSignal, on } from "solid-js";
import { showError } from "@mileniumhq/paperui";
import { askPanelToLeave, unsavedPanels } from "../lib/unsavedPanels";
import type { usePanels } from "./usePanels";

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

    // at once: the panel's loading screen measures where its icon flies to as
    // it mounts, so the area it is in has to show by then
    const show = (computerId: string, panelId: string) => batch(() => {
        openPanel(`${computerId}::${panelId}`);
        setPanel({ computerId, panelId });
        setOpen(true);
    });
    const home = () => setOpen(false);

    // its frame was let go (removed, disabled, its computer forgotten)
    createEffect(on(openedPanels, (opened) => {
        const key = panelKey();
        if (key && !opened.includes(key)) setOpen(false);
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
                showError(`${panelName(computerId, panelId)} couldn't ask about its unsaved changes`, answer.error);
            }
            if (!answer.leave) return false;
        }
        return true;
    };

    return { mobile, open, panel, panelKey, show, home, mayClosePanels };
}
