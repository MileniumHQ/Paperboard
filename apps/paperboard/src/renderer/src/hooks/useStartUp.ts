import { onCleanup, onMount } from "solid-js";
import type { useAppSettings } from "./useAppSettings";
import type { useComputers } from "./useComputers";

export interface StartUpOptions {
    computers: ReturnType<typeof useComputers>;
    settings: ReturnType<typeof useAppSettings>;
}

// How the shell opens: the settings and the computers, whose panels are
// read as each is known (usePanels). It opens on the launcher, never on a
// panel: a misbehaving one shouldn't be the first thing the person sees.
export function useStartUp(options: StartUpOptions) {
    const { loadAppSettings, applyAppSettings } = options.settings;

    const startUp = async () => {
        // Application-wide settings are read first, beside the daemon calls
        // rather than behind them, so the theme and motion are the user's
        // from the start
        const settingsLoaded = loadAppSettings();
        await options.computers.refreshComputers();
        // settings that didn't load say so in their own toast; loaded, the
        // system may have changed since the last start (Run on startup
        // points at this copy of Paperboard, or macOS asks again)
        if (await settingsLoaded) await applyAppSettings();
    };

    onMount(() => {
        // Subscribed before the first load, so a computer's status pushed
        // while it is read isn't missed, and torn down with the window.
        onCleanup(options.computers.subscribeComputerChanges());
        void startUp();
    });
}
