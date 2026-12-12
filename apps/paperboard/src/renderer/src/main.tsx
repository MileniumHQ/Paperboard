// The desktop app's window (desktopShell.tsx), in the language Paperboard
// shows: it is set before the window's modules load, so words one writes as
// it loads are in it too. A change of language reloads the window.
import { setLanguage } from "@mileniumhq/paperapi/strings";
import { shellApi } from "./lib/shell";

void shellApi.getLanguage().then(
    (language) => {
        setLanguage(language);
        document.documentElement.lang = language;
        return null;
    },
    (err: unknown) => err,
).then(async (failed) => {
    const { startDesktopShell } = await import("./desktopShell");
    startDesktopShell(failed);
});
