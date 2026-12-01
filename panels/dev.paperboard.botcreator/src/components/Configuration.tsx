import { createSignal } from "solid-js";
import {
    PaperText,
    PaperButton,
    PaperPageHeader,
    PaperSettingList,
    PaperSettingItem,
} from "@mileniumhq/paperui";
import { DeleteBotModal, ReplaceTokenModal } from "./BotDialogs";
import type { DeleteBotResult } from "../bots";
import type { BotRef, PlacedBot } from "../state";

interface ConfigurationProps {
    bot: () => PlacedBot;
    onReplaceToken: (bot: BotRef, token: string) => Promise<unknown>;
    onDelete: (bot: BotRef, anyway: boolean) => Promise<DeleteBotResult>;
}

export default function Configuration(props: ConfigurationProps) {
    const [replacing, setReplacing] = createSignal(false);
    const [deleting, setDeleting] = createSignal(false);

    return (
        <>
            <PaperPageHeader
                icon="settings"
                title="Configuration"
                subtitle="Credentials and removal"
            />

            <PaperSettingList autoHeight>
                <PaperSettingItem
                    title="Application ID"
                    description="The Discord Snowflake ID for this bot"
                >
                    <PaperText preset="hint">
                        {props.bot().applicationId || "Unknown"}
                    </PaperText>
                </PaperSettingItem>

                <PaperSettingItem
                    title="Bot Token"
                    description={props.bot().hasToken
                        ? "Kept in Paperboard's secret store. Replace it after resetting it in the Developer Portal"
                        : "No token is saved, so the bot can't connect"}
                >
                    <PaperButton onClick={() => setReplacing(true)}>Replace</PaperButton>
                </PaperSettingItem>

                <PaperSettingItem
                    title="Delete Bot"
                    description="Remove its slash commands from Discord, take it offline and delete its token"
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
