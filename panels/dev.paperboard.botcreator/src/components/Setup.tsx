// Making a bot: New bot asks which platform, then its setup fills the panel,
// one step at a time, from making the bot on that platform to pasting its
// token. The bot is added once it logs in; Cancel leaves nothing behind.
import { For, Match, Show, Switch, createSignal, type JSX } from "solid-js";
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
    usePaper,
} from "@mileniumhq/paperui";
import { PLATFORMS, PLATFORM_INFO, slackAppId, type Platform } from "../platforms";
import { SLACK_APP_NAME_MAX, slackCreateAppUrl } from "../slackManifest";
import { CredentialFields, addOn, createAddBot } from "./BotDialogs";
import { createRunsOn, type BotRef, type BotsState } from "../state";
import { PLATFORM_ART } from "./platformArt";
import styles from "./Setup.module.css";

/** A step's screenshot, taken at 2x in each theme, with what it's outlined on. */
interface Shot {
    light: string;
    dark: string;
    alt: string;
}

// every setup screenshot, as assets/setup/<platform>/<step>-<theme>.webp, or
// <step>.webp for a site that looks the same in both themes
const SHOT_FILES = import.meta.glob<string>("../assets/setup/*/*.webp", { eager: true, import: "default" });

/** A step's screenshot; one that's missing fails when the panel loads. */
function shot(step: string, alt: string): Shot {
    const file = (name: string) => SHOT_FILES[`../assets/setup/${name}.webp`];
    const both = file(step);
    if (both) return { light: both, dark: both, alt };
    const light = file(`${step}-light`);
    const dark = file(`${step}-dark`);
    if (!light || !dark) throw new Error(`The setup screenshot ${step} is missing`);
    return { light, dark, alt };
}

const DISCORD_SHOTS = {
    newApplication: shot("discord/1-new-application", "The Developer Portal's Applications page with New Application outlined"),
    create: shot("discord/2-create", "The Create a new app dialog named Infinibot, with Create outlined"),
    botTab: shot("discord/3-bot-tab", "The application's sidebar with Bot outlined"),
    resetToken: shot("discord/4-reset-token", "The Bot page's token section with Reset Token outlined"),
    confirm: shot("discord/5-confirm", "The Reset Bot's Token dialog with Yes, do it! outlined"),
    copyToken: shot("discord/6-copy-token", "The new token with Copy outlined"),
    intents: shot("discord/7-intents", "The Privileged Gateway Intents with Server Members and Message Content outlined"),
    save: shot("discord/8-save", "Both intents switched on, with Save Changes outlined"),
};

const SLACK_SHOTS = {
    workspace: shot("slack/1-workspace", "Slack's Create from a manifest dialog with the workspace and Next outlined"),
    create: shot("slack/2-create", "Slack's Review your app step with Create outlined"),
    appToken: shot("slack/3-app-token", "Basic Information's App-Level Tokens with Generate Token and Scopes outlined"),
    generate: shot("slack/4-generate", "The Generate an app-level token dialog with its name, the connections:write scope and Generate outlined"),
    copyAppToken: shot("slack/5-copy-app-token", "The new app-level token with Copy outlined"),
    install: shot("slack/6-install", "Install App in the sidebar with Install to the workspace outlined"),
    allow: shot("slack/7-allow", "Slack asking to allow Infinibot, with Allow outlined"),
    botToken: shot("slack/8-bot-token", "The Bot User OAuth Token with Copy outlined"),
};

const TELEGRAM_SHOTS = {
    newbot: shot("telegram/1-newbot", "BotFather's chat with /newbot typed and the send button outlined"),
    name: shot("telegram/2-name", "BotFather asking for a name, with Infinibot typed"),
    username: shot("telegram/3-username", "BotFather asking for a username, with infinibot_fans_bot typed"),
    token: shot("telegram/4-token", "BotFather's Done message with the bot's token outlined"),
    privacy: shot("telegram/5-privacy", "BotFather's /setprivacy flow with Disable typed"),
};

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

/** A screenshot in the app's theme, drawn at the size it was taken. */
function ShotImage(props: { shot: Shot }) {
    const paper = usePaper();
    if (!paper) throw new Error("Setup isn't inside a PaperProvider, so its theme isn't known");
    return <img class={styles.shot} srcset={`${props.shot[paper.resolvedTheme()]} 2x`} alt={props.shot.alt} />;
}

function Step(props: { title: string; shot?: Shot; children: JSX.Element; action?: JSX.Element }) {
    return (
        <PaperCenteredInterface size="large">
            <PaperFlex direction="column" gap="full" fullWidth align="center">
                <PaperFlex direction="column" gap="half" fullWidth>
                    <PaperText preset="title">{props.title}</PaperText>
                    <PaperText preset="body">{props.children}</PaperText>
                    {props.action}
                </PaperFlex>
                <Show when={props.shot}>{(shot) => <ShotImage shot={shot()} />}</Show>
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
    const tokenStep = (index: number, body: string, only?: "bot", shot?: Shot) => (
        <PaperWizardStep index={index} canProceed={Boolean(add.credential.id() && runsOn()) && !add.busy()}>
            <PaperCenteredInterface size="large">
                <PaperFlex direction="column" gap="full" fullWidth>
                    <PaperFlex direction="column" gap="half" fullWidth>
                        <PaperText preset="title">Paste the token</PaperText>
                        <PaperText preset="body">{body}</PaperText>
                    </PaperFlex>
                    {fields(only)}
                    <PaperComputerSelect fullWidth label="Runs on" computers={props.bots.computers()} value={runsOn()} disabled={add.busy()} onValueChange={choose} />
                    {shot && <ShotImage shot={shot} />}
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
                                <Step title="Make an application" shot={DISCORD_SHOTS.newApplication} action={<OpenButton href={PORTAL_URL}>Open the Developer Portal</OpenButton>}>
                                    Each bot is its own Discord application. In the Developer Portal, choose New Application.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title="Name it" shot={DISCORD_SHOTS.create}>
                                    Give it the name people will see, agree to the terms and press Create.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title="Open the Bot tab" shot={DISCORD_SHOTS.botTab}>
                                    Choose Bot in the application's sidebar.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3}>
                                <Step title="Reset the token" shot={DISCORD_SHOTS.resetToken}>
                                    Under Token, press Reset Token.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={4}>
                                <Step title="Confirm" shot={DISCORD_SHOTS.confirm}>
                                    Press Yes, do it! If Discord asks, enter your password.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={5}>
                                <Step title="Copy the token" shot={DISCORD_SHOTS.copyToken}>
                                    Press Copy. Discord shows the token only once, so keep it until the last step.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={6}>
                                <Step title="Turn on the intents" shot={DISCORD_SHOTS.intents}>
                                    Under Privileged Gateway Intents, switch on Server Members and Message Content, so message and member flows get their events.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={7}>
                                <Step title="Save" shot={DISCORD_SHOTS.save}>
                                    Press Save Changes.
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(8, "It's kept in Paperboard's vault, not in the bot's files.")}
                        </Match>
                        <Match when={props.platform === "telegram"}>
                            <PaperWizardStep index={0}>
                                <Step
                                    title="Message BotFather"
                                    shot={TELEGRAM_SHOTS.newbot}
                                    action={<OpenButton href={BOTFATHER_URL}>Open BotFather</OpenButton>}
                                >
                                    BotFather is Telegram's bot for making bots. Send it /newbot.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title="Name the bot" shot={TELEGRAM_SHOTS.name}>
                                    Send BotFather the name people will see, like Infinibot.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title="Pick a username" shot={TELEGRAM_SHOTS.username}>
                                    Send it a username that ends in "bot". It has to be one nobody else has taken.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3}>
                                <Step title="Copy the token" shot={TELEGRAM_SHOTS.token}>
                                    BotFather answers with the bot's token. Click it to copy it.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={4}>
                                <Step title="Let it hear groups" shot={TELEGRAM_SHOTS.privacy}>
                                    In groups, a bot only hears commands and replies to it. To let it hear every message, send BotFather /setprivacy, choose the bot, then send Disable. You can skip this.
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(5, "It's kept in Paperboard's vault, not in the bot's files.")}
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
                                    Each bot is its own Slack app. Name it, and Slack opens with everything it needs filled in.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title="Pick the workspace" shot={SLACK_SHOTS.workspace}>
                                    Choose the workspace the bot joins, then press Next.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title="Create it" shot={SLACK_SHOTS.create}>
                                    Press Create.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3}>
                                <Step title="Make an app-level token" shot={SLACK_SHOTS.appToken}>
                                    In Basic Information, under App-Level Tokens, press Generate Token and Scopes.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={4}>
                                <Step title="Name the token" shot={SLACK_SHOTS.generate}>
                                    Name it, press Add Scope and choose connections:write, then press Generate.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={5} canProceed={Boolean(slackAppId(add.credential.appToken())) && !add.busy()}>
                                <Step title="Paste the app-level token" shot={SLACK_SHOTS.copyAppToken} action={fields("app")}>
                                    Press Copy and paste it here. It's kept in Paperboard's vault.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={6}>
                                <Step title="Install the app" shot={SLACK_SHOTS.install}>
                                    Choose Install App in the sidebar, then press Install to your workspace.
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={7}>
                                <Step title="Allow it" shot={SLACK_SHOTS.allow}>
                                    Press Allow.
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(8, "Copy the Bot User OAuth Token and paste it here. It's kept in Paperboard's vault too.", "bot", SLACK_SHOTS.botToken)}
                        </Match>
                    </Switch>
                </PaperWizard>
            </PaperFlex>
        </PaperFlex>
    );
}
