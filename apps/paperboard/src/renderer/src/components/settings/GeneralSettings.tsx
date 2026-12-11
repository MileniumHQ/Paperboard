import { createMemo, Show } from "solid-js";
import { PaperButton, PaperIcon, PaperPage, PaperSectionHeader, PaperSettingItem, PaperSettingList, PaperToggle, showError } from "@mileniumhq/paperui";
import { isBrowserShell, shellIpc, signOutOfBrowser } from "../../lib/shell";
import { SettingsLoadError, type AppSettingsPage } from "./appSettingsPage";
import DataDirSetting from "./DataDirSetting";
import HostSettings from "./HostSettings";
import { t } from "../../../../shared/lang";

const quitApp = () => shellIpc().send("quit-app");
const signOut = () =>
    signOutOfBrowser().catch((err) => showError(t("general.signOutFailed"), err));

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
                    <PaperSectionHeader title={t("settings.general")} />
                </Show>
                <PaperSettingList autoHeight value={value()} onValueChange={(next) => props.page.onChange({ ...props.page.settings, ...next })}>
                    <Show when={runsHere(props.page) && !props.page.loadError}>
                        <PaperSettingItem title={t("general.runOnStartup")} description={t("general.runOnStartupHint")}>
                            <PaperToggle name="runOnStartup" checked={props.page.settings.runOnStartup} />
                        </PaperSettingItem>
                    </Show>
                    <Show when={keepsFolder()}>
                        <DataDirSetting />
                    </Show>
                    <Show when={runsHere(props.page)}>
                        <PaperSettingItem title={t("general.quit")} description={t("general.quitHint")}>
                            <PaperButton variant="danger" onClick={quitApp} aria-label={t("general.quitLabel")}>
                                <PaperIcon>close</PaperIcon>
                                {t("general.quit")}
                            </PaperButton>
                        </PaperSettingItem>
                    </Show>
                    <Show when={signsOut(props.page)}>
                        <PaperSettingItem title={t("general.signOutTitle")} description={t("general.signOutHint")}>
                            <PaperButton onClick={signOut}>
                                <PaperIcon>logout</PaperIcon>
                                {t("general.signOut")}
                            </PaperButton>
                        </PaperSettingItem>
                    </Show>
                </PaperSettingList>
            </Show>
        </PaperPage>
    );
}
