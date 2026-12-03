// Making a bot: New bot asks which platform, then its setup fills the panel,
// one step at a time, from making the bot on that platform to pasting its
// token. The bot is added once it logs in; Cancel leaves nothing behind.
import { For, Match, Switch, createSignal, type JSX } from "solid-js";
import {
    PaperButton,
    PaperCenteredInterface,
    PaperComputerSelect,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperModal,
    PaperText,
    PaperWizard,
    PaperWizardStep,
} from "@mileniumhq/paperui";
import { PLATFORMS, PLATFORM_INFO, slackAppId, type Platform } from "../platforms";
import { SLACK_APP_NAME_MAX, slackCreateAppUrl } from "../slackManifest";
import { CredentialFields, addOn, createAddBot } from "./BotDialogs";
import { createRunsOn, type BotRef, type BotsState } from "../state";
import { PLATFORM_ART } from "./platformArt";
import createApplication from "../assets/portal/1-create-application.webp";
import botTab from "../assets/portal/2-bot-tab.webp";
import resetToken from "../assets/portal/3-reset-token.webp";
import intents from "../assets/portal/4-privileged-intents.webp";
import styles from "./Setup.module.css";

const PORTAL_URL = "https://discord.com/developers/applications";
const BOTFATHER_URL = "https://t.me/BotFather";

/** What each platform's card says it's good for. */
const TAGLINES: Record<Platform, string> = {
    discord: "Slash commands, buttons and moderation for your servers",
    telegram: "A bot anyone can message, and add to groups and channels",
    slack: "Commands, buttons and replies in your workspace's channels",
};

/** New bot's first question: which platform the bot is for. */
export function PlatformPicker(props: { open: boolean; onPick: (platform: Platform) => void; onClose: () => void }) {
    return (
        <PaperModal open={props.open} onClose={props.onClose} size="large" title="Choose a platform">
            {/* three platforms fit one row of narrower cards than Game Server's games */}
            <PaperMediaCardGroup minCardWidth="sidebar">
                <For each={PLATFORMS}>
                    {(platform) => (
                        <PaperMediaCard
                            banner={PLATFORM_ART[platform].banner}
                            bannerAlt={`${PLATFORM_INFO[platform].name} logo`}
                            title={PLATFORM_INFO[platform].name}
                            description={TAGLINES[platform]}
                            onClick={() => props.onPick(platform)}
                        />
                    )}
                </For>
            </PaperMediaCardGroup>
        </PaperModal>
    );
}

function Step(props: { title: string; shot?: string; alt?: string; children: JSX.Element; action?: JSX.Element }) {
    return (
        <PaperCenteredInterface size="large">
            <PaperFlex direction="column" gap="full" fullWidth align="center">
                <PaperFlex direction="column" gap="half" fullWidth>
                    <PaperText preset="title">{props.title}</PaperText>
                    <PaperText preset="body">{props.children}</PaperText>
                    {props.action}
                </PaperFlex>
                {props.shot && <img class={styles.shot} src={props.shot} alt={props.alt ?? ""} />}
            </PaperFlex>
        </PaperCenteredInterface>
    );
}

function OpenButton(props: { href: string; children: JSX.Element }) {
    return (
        <PaperFlex>
            <PaperButton size="small" variant="outline" href={props.href} target="_blank" rel="noreferrer">
                <PaperIcon>open_in_new</PaperIcon>
                {props.children}
            </PaperButton>
        </PaperFlex>
    );
}

/** A platform's setup, filling the panel until the bot is added or it's cancelled. */
export default function Setup(props: {
    platform: Platform;
    bots: BotsState;
    onAdded: (bot: BotRef) => void;
    onCancel: () => void;
}) {
    const { runsOn, choose } = createRunsOn(props.bots);
    const add = createAddBot(() => props.platform, (platform, credential) => addOn(props.bots, platform, credential, runsOn()), props.onAdded);
    const fields = (only?: "app" | "bot") => (
        <CredentialFields platform={props.platform} credential={add.credential} error={add.error()} onInput={add.clearError} only={only} />
    );
    const tokenStep = (index: number, body: string, only?: "bot") => (
        <PaperWizardStep index={index} canProceed={Boolean(add.credential.id() && runsOn()) && !add.busy()}>
            <PaperCenteredInterface size="large">
                <PaperFlex direction="column" gap="full" fullWidth>
                    <PaperFlex direction="column" gap="half" fullWidth>
                        <PaperText preset="title">Paste the token</PaperText>
                        <PaperText preset="body">{body}</PaperText>
                    </PaperFlex>
                    {fields(only)}
                    <PaperComputerSelect fullWidth label="Runs on" computers={props.bots.computers()} value={runsOn()} disabled={add.busy()} onValueChange={choose} />
                </PaperFlex>
            </PaperCenteredInterface>
        </PaperWizardStep>
    );
    const [slackName, setSlackName] = createSignal("");

    return (
        <PaperFlex direction="column" fullWidth fullHeight>
            <PaperFlex direction="row" align="center" justify="space-between" gap="half" paddingX="double" paddingY="full" fullWidth>
                <PaperText preset="subheader">New {PLATFORM_INFO[props.platform].name} bot</PaperText>
                <PaperButton variant="text" size="small" disabled={add.busy()} onClick={props.onCancel}>Cancel</PaperButton>
            </PaperFlex>
            <PaperFlex flex minHeight={0} fullWidth>
                <PaperWizard finishLabel={add.busy() ? "Connecting…" : "Add bot"} finishVariant="success" onComplete={() => void add.submit()}>
                    <Switch>
                        <Match when={props.platform === "discord"}>
                            <PaperWizardStep index={0}>
                                <Step
                                    title="Make an application"
                                    shot={createApplication}
                                    alt="The Discord Developer Portal's Create an Application dialog"
                                    action={<OpenButton href={PORTAL_URL}>Open the Developer Portal</OpenButton>}
                                >
                                    Each bot is its own Discord application. In the Developer Portal, choose New Application, name it and press Create.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title="Open the Bot tab" shot={botTab} alt="The Developer Portal's sidebar with Bot below OAuth2">
                                    Choose Bot in the sidebar of your application's settings.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title="Reset the token" shot={resetToken} alt="The Bot tab's token section with the Reset Token button">
                                    Press Reset Token, confirm, and copy the token. Discord shows it only once.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3}>
                                <Step title="Turn on the intents" shot={intents} alt="The Privileged Gateway Intents switches for server members and message content">
                                    Under Privileged Gateway Intents, switch on Server Members and Message Content, so message and member flows get their events.
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(4, "It's kept in Paperboard's vault, not in the bot's files.")}
                        </Match>
                        <Match when={props.platform === "telegram"}>
                            <PaperWizardStep index={0}>
                                <Step title="Message BotFather" action={<OpenButton href={BOTFATHER_URL}>Open BotFather</OpenButton>}>
                                    BotFather is Telegram's bot for making bots. Send it /newbot, then pick a name and a username that ends in "bot". It answers with the bot's token.
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(1, "It's kept in Paperboard's vault, not in the bot's files. In groups, a bot only hears commands and replies to it until you send BotFather /setprivacy and choose Disable.")}
                        </Match>
                        <Match when={props.platform === "slack"}>
                            <PaperWizardStep index={0} canProceed={Boolean(slackName().trim())}>
                                <Step
                                    title="Make the app"
                                    action={
                                        <PaperFlex direction="column" gap="half" fullWidth>
                                            <PaperInput fullWidth autofocus label="Name" maxLength={SLACK_APP_NAME_MAX} value={slackName()} onInput={(e) => setSlackName(e.currentTarget.value)} />
                                            <PaperFlex>
                                                <PaperButton size="small" variant="outline" disabled={!slackName().trim()} href={slackName().trim() ? slackCreateAppUrl(slackName()) : undefined} target="_blank" rel="noreferrer">
                                                    <PaperIcon>open_in_new</PaperIcon>
                                                    Create the app in Slack
                                                </PaperButton>
                                            </PaperFlex>
                                        </PaperFlex>
                                    }
                                >
                                    Each bot is its own Slack app. Name it, then Slack opens with everything it needs filled in: pick your workspace, choose Next, then Create.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1} canProceed={Boolean(slackAppId(add.credential.appToken())) && !add.busy()}>
                                <Step title="Make an app-level token" action={fields("app")}>
                                    In the app's Basic Information, under App-Level Tokens, choose Generate Token and Scopes. Name it, add the connections:write scope and Generate, then copy the token.
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(2, "Open Install App in the sidebar, choose Install to Workspace and Allow, then copy the Bot User OAuth Token. Both are kept in Paperboard's vault.", "bot")}
                        </Match>
                    </Switch>
                </PaperWizard>
            </PaperFlex>
        </PaperFlex>
    );
}
