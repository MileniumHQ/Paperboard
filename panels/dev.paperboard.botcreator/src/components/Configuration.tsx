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

/** Where each platform keeps a bot's settings, and what it calls the id Bot Creator shows. */
const PLATFORM_SETTINGS: Record<Platform, { idName: string; where: string; url: (id: string) => string; replace: string }> = {
    discord: {
        idName: "Application ID",
        where: "Its name, picture and intents are in the Discord Developer Portal",
        url: (id) => `https://discord.com/developers/applications/${id}`,
        replace: "Replace it after resetting it in the Developer Portal",
    },
    telegram: {
        idName: "Bot ID",
        where: "Its name, picture and privacy are changed by messaging BotFather",
        url: () => "https://t.me/BotFather",
        replace: "Replace it after revoking it with BotFather's /revoke",
    },
    slack: {
        idName: "App ID",
        where: "Its name, picture, scopes and slash commands are in the app's settings",
        url: (id) => `https://api.slack.com/apps/${id}`,
        replace: "Replace them after regenerating them in the app's settings",
    },
};

interface ConfigurationProps {
    bot: () => PlacedBot;
    onReplaceToken: (bot: BotRef, token: string) => Promise<unknown>;
    onDelete: (bot: BotRef, anyway: boolean) => Promise<DeleteBotResult>;
}

export default function Configuration(props: ConfigurationProps) {
    const [replacing, setReplacing] = createSignal(false);
    const settings = () => PLATFORM_SETTINGS[props.bot().platform];
    const platformName = () => PLATFORM_INFO[props.bot().platform].name;
    const [deleting, setDeleting] = createSignal(false);

    return (
        <>
            <PaperPageHeader
                icon="settings"
                title="Configuration"
                subtitle="Credentials and removal"
            />

            <PaperSettingList autoHeight>
                <PaperSettingItem title={settings().idName} description={`What ${platformName()} knows this bot by`}>
                    <PaperText preset="hint">
                        {props.bot().applicationId || "Unknown"}
                    </PaperText>
                </PaperSettingItem>

                <PaperSettingItem title={`On ${platformName()}`} description={settings().where}>
                    <PaperButton href={settings().url(props.bot().applicationId)} target="_blank" rel="noreferrer">
                        <PaperIcon>open_in_new</PaperIcon>
                        Open
                    </PaperButton>
                </PaperSettingItem>

                <PaperSettingItem
                    title={props.bot().platform === "slack" ? "Tokens" : "Token"}
                    description={props.bot().hasToken
                        ? `Kept in Paperboard's secret store. ${settings().replace}`
                        : "No token is saved, so the bot can't connect"}
                >
                    <PaperButton onClick={() => setReplacing(true)}>Replace</PaperButton>
                </PaperSettingItem>

                <PaperSettingItem
                    title="Delete Bot"
                    description={props.bot().platform === "slack" ? "Take it offline and delete its tokens" : `Remove its commands from ${platformName()}, take it offline and delete its token`}
                >
                    <PaperButton variant="danger" onClick={() => setDeleting(true)}>
                        Delete
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>

            <ReplaceTokenModal bot={replacing() ? props.bot() : null} onReplace={props.onReplaceToken} onClose={() => setReplacing(false)} />
            <DeleteBotModal bot={deleting() ? props.bot() : null} onDelete={props.onDelete} onClose={() => setDeleting(false)} />
        </>
    );
}
