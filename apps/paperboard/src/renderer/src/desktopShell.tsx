import { createSignal, onMount, Show } from "solid-js";
import { errorMessage } from "@mileniumhq/paperapi";
import { createPaperCompact, showError } from "@mileniumhq/paperui";
import App from "./App";
import { startShell } from "./startShell";
import MobileWelcome from "./components/computer/MobileWelcome";
import { logToMain, shellApi } from "./lib/shell";
import { t } from "../../shared/lang";
import type { LaunchOptions } from "../../shared/launchOptions";

// The desktop app's window, or with `--mobile` its development mock of a
// phone (mobileMock.ts): the phone layout with touch, listing only paired
// computers, on a welcome until one is. A window or browser tab narrower than
// a panel's phone line takes the phone layout too, with a mouse's behavior.
// With `--cloud` the launcher shows Paperboard Cloud's Account button, while
// Cloud is in development. The shell waits for the launch options: a frame is
// told mobile mode as it loads.
function DesktopShell() {
    const [options, setOptions] = createSignal<LaunchOptions | null>(null);
    const phone = () => options()?.mobile ?? null;
    const narrow = createPaperCompact();
    onMount(() => {
        shellApi.getLaunchOptions().then(
            setOptions,
            (err) => {
                logToMain("error", "Couldn't read the launch options; the layout is the desktop one until restart:", err);
                setOptions({ mobile: false, cloud: false });
                showError(t("launchOptionsFailed.title"), t("launchOptionsFailed.message", { reason: errorMessage(err) }));
            },
        );
    });
    return (
        <Show when={options() !== null}>
            <App
                layout={phone() || narrow() ? "phone" : "desktop"}
                mobileMode={phone() === true}
                hidesThisComputer={phone() === true}
                noComputers={phone() ? MobileWelcome : undefined}
                cloud={options()?.cloud ?? false}
            />
        </Show>
    );
}

/** Starts the window, saying why its language is English when it couldn't be read (main.tsx). */
export function startDesktopShell(languageFailed: unknown): void {
    startShell(() => <DesktopShell />);
    if (languageFailed === null) return;
    logToMain("error", "Couldn't read the language to show; English shows until restart:", languageFailed);
    showError(t("languageFailed.title"), t("languageFailed.message", { reason: errorMessage(languageFailed) }));
}
