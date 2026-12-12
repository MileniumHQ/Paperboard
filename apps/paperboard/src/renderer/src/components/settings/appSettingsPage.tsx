import { Show } from "solid-js";
import { PaperError } from "@mileniumhq/paperui";
import type { Language } from "@mileniumhq/paperapi/strings";
import type { AppSettingsData } from "../../lib/appSettings";
import type { HostSettingsGroup } from "./HostSettings";
import { t } from "../../../../shared/lang";

/** What the pages of Paperboard's own settings show and change. */
export interface AppSettingsPage {
    settings: AppSettingsData;
    onChange: (next: AppSettingsData) => void;
    /** saves the language and shows the window in it */
    onLanguage: (language: Language) => void;
    /** the phone layout: only what applies on a phone */
    compact?: boolean;
    /** why the stored settings couldn't be read: none of them shows, only the failure, with Try again */
    loadError?: string | null;
    onRetryLoad?: () => void;
    /** a host's own group, such as the account it is signed in to */
    host?: HostSettingsGroup;
    /** "system": the host follows the system's appearance and motion, so neither is set here */
    appearance?: "settings" | "system";
    /** false where there's no GPU: animations and blur are off until the user chooses */
    gpu: boolean;
}

/** Settings that didn't load are the defaults, not the person's: a page shows none until they do. */
export function SettingsLoadError(props: { page: AppSettingsPage }) {
    return (
        <Show when={props.page.loadError}>
            {(why) => (
                <PaperError
                    title={t("settings.loadFailed")}
                    error={t("settings.showingDefaults", { reason: why() })}
                    action={{ label: t("common.tryAgain"), onClick: () => props.page.onRetryLoad?.() }}
                />
            )}
        </Show>
    );
}
