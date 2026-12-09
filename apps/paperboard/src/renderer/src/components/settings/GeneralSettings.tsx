import { createMemo, Show } from "solid-js";
import { PaperButton, PaperIcon, PaperPage, PaperSectionHeader, PaperSettingItem, PaperSettingList, PaperToggle, showError } from "@mileniumhq/paperui";
import { isBrowserShell, shellIpc, signOutOfBrowser } from "../../lib/shell";
import { SettingsLoadError, type AppSettingsPage } from "./appSettingsPage";
import DataDirSetting from "./DataDirSetting";
import HostSettings from "./HostSettings";

const QUIT_NOTE = "Closes Paperboard and its panels.";
const SIGN_OUT_NOTE = "Its other tabs sign out too. To come back, choose Open in Browser from Paperboard's icon in the taskbar or menu bar.";

const quitApp = () => shellIpc().send("quit-app");
const signOut = () =>
    signOutOfBrowser().catch((err) => showError("Couldn't sign out", err));

// the desktop app's own folder: a browser tab or the phone app runs no app here to restart
const keepsFolder = () => !isBrowserShell();
// a phone layout and a browser tab don't start at login or quit
const runsHere = (page: AppSettingsPage) => !page.compact && keepsFolder();
// a host whose own group signs out has the only Sign out
const signsOut = (page: AppSettingsPage) => isBrowserShell() && !page.host?.signsOut;

/** Whether General has anything on this host: the desktop app always has its folder. */
export const hasGeneral = (page: AppSettingsPage): boolean => page.host !== undefined || keepsFolder() || signsOut(page);

/** Settings' General page. */
export default function GeneralSettings(props: { page: AppSettingsPage }) {
    // one value object per settings change, not a new one on every read
    const value = createMemo(() => ({ runOnStartup: props.page.settings.runOnStartup }) as Record<string, any>);
    return (
        <PaperPage padding={props.page.compact ? "full" : undefined}>
            <Show when={runsHere(props.page)}>
                <SettingsLoadError page={props.page} />
            </Show>
            <Show when={props.page.host}>{(host) => <HostSettings group={host()} />}</Show>
            <Show when={keepsFolder() || signsOut(props.page)}>
                <Show when={props.page.host}>
                    <PaperSectionHeader title="General" />
                </Show>
                <PaperSettingList autoHeight value={value()} onValueChange={(next) => props.page.onChange({ ...props.page.settings, ...next })}>
                    <Show when={runsHere(props.page) && !props.page.loadError}>
                        <PaperSettingItem title="Run on startup" description="Launch Paperboard automatically when you log in.">
                            <PaperToggle name="runOnStartup" checked={props.page.settings.runOnStartup} />
                        </PaperSettingItem>
                    </Show>
                    <Show when={keepsFolder()}>
                        <DataDirSetting />
                    </Show>
                    <Show when={runsHere(props.page)}>
                        <PaperSettingItem title="Quit App" description={QUIT_NOTE}>
                            <PaperButton variant="danger" onClick={quitApp} aria-label="Quit Paperboard">
                                <PaperIcon>close</PaperIcon>
                                Quit App
                            </PaperButton>
                        </PaperSettingItem>
                    </Show>
                    <Show when={signsOut(props.page)}>
                        <PaperSettingItem title="Sign out of this browser" description={SIGN_OUT_NOTE}>
                            <PaperButton onClick={signOut}>
                                <PaperIcon>logout</PaperIcon>
                                Sign Out
                            </PaperButton>
                        </PaperSettingItem>
                    </Show>
                </PaperSettingList>
            </Show>
        </PaperPage>
    );
}
