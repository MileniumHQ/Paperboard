import { createMemo, Show } from "solid-js";
import { PaperPage, PaperSelectMenu, PaperSelectMenuItem, PaperSettingItem, PaperSettingList, PaperToggle } from "@mileniumhq/paperui";
import { effectiveLook } from "../../../../shared/graphics";
import { SettingsLoadError, type AppSettingsPage } from "./appSettingsPage";
import { t } from "../../../../shared/lang";

/** Settings' Appearance page. */
export default function AppearanceSettings(props: { page: AppSettingsPage }) {
    // one value object per settings change, not a new one on every read
    const value = createMemo(() => ({ ...props.page.settings }) as Record<string, any>);
    // what shows, and whether it's on only because there's no GPU
    const look = () => ({
        ...effectiveLook(props.page.settings, { gpu: props.page.gpu }),
        animationsByDefault: !props.page.gpu && props.page.settings.disableAnimations === undefined,
        blurByDefault: !props.page.gpu && props.page.settings.disableBlur === undefined,
    });
    return (
        <PaperPage padding={props.page.compact ? "full" : undefined}>
            <SettingsLoadError page={props.page} />
            <Show when={!props.page.loadError}>
                <PaperSettingList autoHeight value={value()} onValueChange={(next) => props.page.onChange({ ...props.page.settings, ...next })}>
                    {/* a host that follows the system's light and dark and its motion (the phone app) */}
                    <Show when={props.page.appearance !== "system"}>
                        <PaperSettingItem title={t("appearance.theme")} description={t("appearance.themeHint")}>
                            <PaperSelectMenu name="darkMode" value={props.page.settings.darkMode} fullWidth={!props.page.compact}>
                                <PaperSelectMenuItem value="system" icon="contrast">{t("appearance.system")}</PaperSelectMenuItem>
                                <PaperSelectMenuItem value="light" icon="light_mode">{t("appearance.light")}</PaperSelectMenuItem>
                                <PaperSelectMenuItem value="dark" icon="dark_mode">{t("appearance.dark")}</PaperSelectMenuItem>
                            </PaperSelectMenu>
                        </PaperSettingItem>
                        <PaperSettingItem title={t("appearance.disableAnimations")} description={look().animationsByDefault ? t("appearance.noGpu") : t("appearance.disableAnimationsHint")}>
                            <PaperToggle name="disableAnimations" checked={look().disableAnimations} />
                        </PaperSettingItem>
                    </Show>
                    <PaperSettingItem title={t("appearance.disableBlur")} description={look().blurByDefault ? t("appearance.noGpu") : t("appearance.disableBlurHint")}>
                        <PaperToggle name="disableBlur" checked={look().disableBlur} />
                    </PaperSettingItem>
                </PaperSettingList>
            </Show>
        </PaperPage>
    );
}
