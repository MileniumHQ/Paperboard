import { createMemo, For, Show } from "solid-js";
import { currentLanguage, isLanguage, LANGUAGES, type Language } from "@mileniumhq/paperapi/strings";
import { PaperButton, PaperIcon, PaperPage, PaperSectionHeader, PaperSelectMenu, PaperSelectMenuItem, PaperSettingItem, PaperSettingList, PaperToggle, showError } from "@mileniumhq/paperui";
import { isBrowserShell, shellIpc, signOutOfBrowser } from "../../lib/shell";
import { SettingsLoadError, type AppSettingsPage } from "./appSettingsPage";
import DataDirSetting from "./DataDirSetting";
import { LanguageFlag } from "./LanguageFlag";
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

/** Settings' General page. */
export default function GeneralSettings(props: { page: AppSettingsPage }) {
    // one value object per settings change, not a new one on every read
    // the language is the one the window shows, chosen or not
    const value = createMemo(() => ({ runOnStartup: props.page.settings.runOnStartup, language: currentLanguage() }) as Record<string, any>);
    // a new language reloads the window into it; everything else saves as it is
    const change = (next: Record<string, any>) => {
        const { language, ...rest } = next;
        if (isLanguage(language) && language !== currentLanguage()) props.page.onLanguage(language);
        else props.page.onChange({ ...props.page.settings, ...rest });
    };
    return (
        <PaperPage padding={props.page.compact ? "full" : undefined}>
            <SettingsLoadError page={props.page} />
            <Show when={props.page.host}>{(host) => <HostSettings group={host()} />}</Show>
            <Show when={props.page.host}>
                <PaperSectionHeader title={t("settings.general")} />
            </Show>
            <PaperSettingList autoHeight value={value()} onValueChange={change}>
                <Show when={!props.page.loadError}>
                    <PaperSettingItem title={t("general.language")} description={t("general.languageHint")}>
                        <PaperSelectMenu name="language" value={currentLanguage()} fullWidth={!props.page.compact} aria-label={t("general.language")}>
                            <For each={Object.keys(LANGUAGES) as Language[]}>
                                {(language) => (
                                    <PaperSelectMenuItem value={language} icon={<LanguageFlag language={language} />}>
                                        {/* each by its own name, so it can be found from any other */}
                                        {LANGUAGES[language]}
                                    </PaperSelectMenuItem>
                                )}
                            </For>
                        </PaperSelectMenu>
                    </PaperSettingItem>
                </Show>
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
        </PaperPage>
    );
}
