// Development builds only: `window.paperboardDev` takes the shell straight to
// a place, the way a person would reach it, without clicking there. Shotkit
// (packages/shotkit) drives every screenshot through it, and an agent in a
// browser tab can call it from the console. Production builds leave it out:
// App installs it behind import.meta.env.DEV.
import { onCleanup } from "solid-js";
import type { SettingsPlace } from "../components/settings/SettingsModal";

export interface DevNavigation {
    /** opens a panel on a computer ("local" is This Computer), as its launcher icon does */
    openPanel(panelId: string, computerId?: string): void;
    /** back to the launcher, closing whatever window is open over it; `raised` brings Home's widgets up over it, as scrolling down does */
    home(options?: { raised?: boolean }): void;
    /** opens Settings at a section, or one computer's page under Computers */
    openSettings(section?: SettingsPlace["section"], computerId?: string): void;
    /** opens the Panel Library, at one panel's page when it names one */
    openLibrary(panelId?: string): void;
    /** what the shell shows: whether its computers and This Computer's panels are listed yet, the open panel's key ("computer::panel", null on the launcher), and the windows over it, and whether Home is raised */
    state(): { ready: boolean; panel: string | null; settings: boolean; library: boolean; homeRaised: boolean };
}

declare global {
    interface Window {
        paperboardDev?: DevNavigation;
    }
}

/** Puts `navigation` on window for as long as the calling component lives. */
export function installDevNavigation(navigation: DevNavigation): void {
    window.paperboardDev = navigation;
    onCleanup(() => {
        if (window.paperboardDev === navigation) delete window.paperboardDev;
    });
}
