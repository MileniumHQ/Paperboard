import { createSignal } from "solid-js";
import {
    PaperText,
    PaperButton,
    PaperIcon,
    PaperPageHeader,
    PaperSettingList,
    PaperSettingItem,
} from "@mileniumhq/paperui";
import { DeleteBotModal, ReplaceTokenModal } from "./BotDialogs";
import type { DeleteBotResult } from "../bots";
import type { BotRef, PlacedBot } from "../state";
import { PLATFORM_INFO, type Platform } from "../platforms";
import { t } from "../lang";

/** Where each platform keeps a bot's settings, and what it calls the id Bot Creator shows. */
function platformSettings(platform: Platform): { idName: string; where: string; url: (id: string) => string; replace: string } {
    switch (platform) {
        case "discord":
            return {
                idName: t("configuration.discord.idName"),
                where: t("configuration.discord.where"),
                url: (id) => `https://discord.com/developers/applications/${id}`,
                replace: t("configuration.discord.replace"),
            };
        case "telegram":
            return {
                idName: t("configuration.telegram.idName"),
                where: t("configuration.telegram.where"),
                url: () => "https://t.me/BotFather",
                replace: t("configuration.telegram.replace"),
            };
        case "slack":
            return {
                idName: t("configuration.slack.idName"),
                where: t("configuration.slack.where"),
                url: (id) => `https://api.slack.com/apps/${id}`,
                replace: t("configuration.slack.replace"),
            };
    }
}

interface ConfigurationProps {
    bot: () => PlacedBot;
    onReplaceToken: (bot: BotRef, token: string) => Promise<unknown>;
    onDelete: (bot: BotRef, anyway: boolean) => Promise<DeleteBotResult>;
}

export default function Configuration(props: ConfigurationProps) {
    const [replacing, setReplacing] = createSignal(false);
    const settings = () => platformSettings(props.bot().platform);
    const platformName = () => PLATFORM_INFO[props.bot().platform].name;
    const [deleting, setDeleting] = createSignal(false);

    return (
        <>
            <PaperPageHeader
                icon="settings"
                title={t("configuration.header.title")}
                subtitle={t("configuration.header.subtitle")}
            />

            <PaperSettingList autoHeight>
                <PaperSettingItem title={settings().idName} description={t("configuration.id.description", { platform: platformName() })}>
                    <PaperText preset="hint">
                        {props.bot().applicationId || t("configuration.id.unknown")}
                    </PaperText>
                </PaperSettingItem>

                <PaperSettingItem title={t("configuration.platform.title", { platform: platformName() })} description={settings().where}>
                    <PaperButton href={settings().url(props.bot().applicationId)} target="_blank" rel="noreferrer">
                        <PaperIcon>open_in_new</PaperIcon>
                        {t("common.open")}
                    </PaperButton>
                </PaperSettingItem>

                <PaperSettingItem
                    title={props.bot().platform === "slack" ? t("configuration.token.titleMany") : t("configuration.token.titleOne")}
                    description={props.bot().hasToken
                        ? t("configuration.token.kept", { replace: settings().replace })
                        : t("configuration.token.missing")}
                >
                    <PaperButton onClick={() => setReplacing(true)}>{t("common.replace")}</PaperButton>
                </PaperSettingItem>

                <PaperSettingItem
                    title={t("configuration.delete.title")}
                    description={props.bot().platform === "slack" ? t("configuration.delete.descriptionSlack") : t("configuration.delete.description", { platform: platformName() })}
                >
                    <PaperButton variant="danger" onClick={() => setDeleting(true)}>
                        {t("common.delete")}
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>

            <ReplaceTokenModal bot={replacing() ? props.bot() : null} onReplace={props.onReplaceToken} onClose={() => setReplacing(false)} />
            <DeleteBotModal bot={deleting() ? props.bot() : null} onDelete={props.onDelete} onClose={() => setDeleting(false)} />
        </>
    );
}
