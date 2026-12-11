// Making a bot: New bot asks which platform, then its setup fills the panel,
// one step at a time, from making the bot on that platform to pasting its
// token. The bot is added once it logs in; Cancel leaves nothing behind.
import { For, Match, Show, Switch, createSignal, onCleanup, type JSX } from "solid-js";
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
import { PLATFORM_LOGO } from "./platformArt";
import styles from "./Setup.module.css";
import { t } from "../lang";

/** A step's screenshot, taken at 2x in each theme, with what it's outlined on. */
interface Shot {
    light: string;
    dark: string;
    alt: () => string;
}

// every setup screenshot, as assets/setup/<platform>/<step>-<theme>.webp
const SHOT_FILES = import.meta.glob<string>("../assets/setup/*/*.webp", { eager: true, import: "default" });

/** A step's screenshot; one that's missing fails when the panel loads. */
function shot(step: string, alt: () => string): Shot {
    const light = SHOT_FILES[`../assets/setup/${step}-light.webp`];
    const dark = SHOT_FILES[`../assets/setup/${step}-dark.webp`];
    if (!light || !dark) throw new Error(`The setup screenshot ${step} is missing`);
    return { light, dark, alt };
}

const DISCORD_SHOTS = {
    newApplication: shot("discord/1-new-application", () => t("setup.discord.makeApplication.alt")),
    create: shot("discord/2-create", () => t("setup.discord.nameIt.alt")),
    botTab: shot("discord/3-bot-tab", () => t("setup.discord.openBotTab.alt")),
    resetToken: shot("discord/4-reset-token", () => t("setup.discord.resetToken.alt")),
    confirm: shot("discord/5-confirm", () => t("setup.discord.confirm.alt")),
    copyToken: shot("discord/6-copy-token", () => t("setup.discord.copyToken.alt")),
    intents: shot("discord/7-intents", () => t("setup.discord.intents.alt")),
    save: shot("discord/8-save", () => t("setup.discord.save.alt")),
};

const TELEGRAM_SHOTS = {
    newbot: shot("telegram/1-newbot", () => t("setup.telegram.message.alt")),
    name: shot("telegram/2-name", () => t("setup.telegram.name.alt")),
    username: shot("telegram/3-username", () => t("setup.telegram.username.alt")),
    token: shot("telegram/4-token", () => t("setup.telegram.token.alt")),
    privacy: shot("telegram/5-privacy", () => t("setup.telegram.privacy.alt")),
};

const PORTAL_URL = "https://discord.com/developers/applications";
const BOTFATHER_URL = "https://t.me/BotFather";

/** What each platform's card says it's good for. */
function tagline(platform: Platform): string {
    switch (platform) {
        case "discord":
            return t("setup.taglines.discord");
        case "telegram":
            return t("setup.taglines.telegram");
        case "slack":
            return t("setup.taglines.slack");
    }
}

/** New bot's first question: which platform the bot is for. */
export function PlatformPicker(props: { open: boolean; onPick: (platform: Platform) => void; onClose: () => void }) {
    return (
        <PaperModal open={props.open} onClose={props.onClose} size="large" title={t("setup.choosePlatform")}>
            {/* three platforms fit one row of narrower cards than Game Server's games */}
            <PaperMediaCardGroup minCardWidth="sidebar">
                <For each={PLATFORMS}>
                    {(platform) => (
                        <PaperMediaCard
                            icon={PLATFORM_LOGO[platform]}
                            title={PLATFORM_INFO[platform].name}
                            description={tagline(platform)}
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
    return <img class={styles.shot} srcset={`${props.shot[paper.resolvedTheme()]} 2x`} alt={props.shot.alt()} />;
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
    // Next was pressed on Slack's app-level token: an empty one says it is needed
    const [appAsked, setAppAsked] = createSignal(false);
    const fields = (only?: "app" | "bot") => (
        <CredentialFields platform={props.platform} credential={add.credential} error={add.error()} asked={only === "app" ? appAsked() : add.asked()} onInput={add.clearError} only={only} />
    );
    const tokenStep = (index: number, body: string, only?: "bot") => (
        <PaperWizardStep index={index} canProceed={Boolean(runsOn()) && !add.busy()}>
            <PaperCenteredInterface size="large">
                <PaperFlex direction="column" gap="full" fullWidth>
                    <PaperFlex direction="column" gap="half" fullWidth>
                        <PaperText preset="title">{t("setup.pasteToken")}</PaperText>
                        <PaperText preset="body">{body}</PaperText>
                    </PaperFlex>
                    {fields(only)}
                    <PaperComputerSelect fullWidth label={t("setup.runsOn")} computers={props.bots.computers()} value={runsOn()} disabled={add.busy()} onValueChange={choose} />
                </PaperFlex>
            </PaperCenteredInterface>
        </PaperWizardStep>
    );
    const [slackName, setSlackName] = createSignal("");
    // Next was pressed on the Slack app's name: an empty one says it is needed
    const [nameAsked, setNameAsked] = createSignal(false);
    // Escape leaves the setup, as Cancel does, unless something open on it took the key first
    const escape = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || e.defaultPrevented || add.busy()) return;
        e.preventDefault();
        props.onCancel();
    };
    document.addEventListener("keydown", escape);
    onCleanup(() => document.removeEventListener("keydown", escape));

    return (
        <PaperFlex direction="column" fullWidth fullHeight>
            <PaperFlex direction="row" align="center" justify="space-between" gap="half" paddingX="double" paddingY="full" fullWidth>
                <PaperText preset="subheader">{t("setup.newBot", { platform: PLATFORM_INFO[props.platform].name })}</PaperText>
                <PaperButton variant="text" size="small" disabled={add.busy()} onClick={props.onCancel}>{t("common.cancel")}</PaperButton>
            </PaperFlex>
            <PaperFlex flex minHeight={0} fullWidth>
                <PaperWizard finishLabel={add.busy() ? t("setup.connecting") : t("setup.addBot")} finishVariant="success" onComplete={() => void add.submit()}>
                    <Switch>
                        <Match when={props.platform === "discord"}>
                            <PaperWizardStep index={0}>
                                <Step title={t("setup.discord.makeApplication.title")} shot={DISCORD_SHOTS.newApplication} action={<OpenButton href={PORTAL_URL}>{t("setup.discord.openPortal")}</OpenButton>}>
                                    {t("setup.discord.makeApplication.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title={t("setup.discord.nameIt.title")} shot={DISCORD_SHOTS.create}>
                                    {t("setup.discord.nameIt.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title={t("setup.discord.openBotTab.title")} shot={DISCORD_SHOTS.botTab}>
                                    {t("setup.discord.openBotTab.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3}>
                                <Step title={t("setup.discord.resetToken.title")} shot={DISCORD_SHOTS.resetToken}>
                                    {t("setup.discord.resetToken.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={4}>
                                <Step title={t("setup.discord.confirm.title")} shot={DISCORD_SHOTS.confirm}>
                                    {t("setup.discord.confirm.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={5}>
                                <Step title={t("setup.discord.copyToken.title")} shot={DISCORD_SHOTS.copyToken}>
                                    {t("setup.discord.copyToken.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={6}>
                                <Step title={t("setup.discord.intents.title")} shot={DISCORD_SHOTS.intents}>
                                    {t("setup.discord.intents.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={7}>
                                <Step title={t("setup.discord.save.title")} shot={DISCORD_SHOTS.save}>
                                    {t("setup.discord.save.body")}
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(8, t("setup.vaultNote"))}
                        </Match>
                        <Match when={props.platform === "telegram"}>
                            <PaperWizardStep index={0}>
                                <Step
                                    title={t("setup.telegram.message.title")}
                                    shot={TELEGRAM_SHOTS.newbot}
                                    action={<OpenButton href={BOTFATHER_URL}>{t("setup.telegram.openBotFather")}</OpenButton>}
                                >
                                    {t("setup.telegram.message.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title={t("setup.telegram.name.title")} shot={TELEGRAM_SHOTS.name}>
                                    {t("setup.telegram.name.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title={t("setup.telegram.username.title")} shot={TELEGRAM_SHOTS.username}>
                                    {t("setup.telegram.username.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3}>
                                <Step title={t("setup.telegram.token.title")} shot={TELEGRAM_SHOTS.token}>
                                    {t("setup.telegram.token.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={4}>
                                <Step title={t("setup.telegram.privacy.title")} shot={TELEGRAM_SHOTS.privacy}>
                                    {t("setup.telegram.privacy.body")}
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(5, t("setup.vaultNote"))}
                        </Match>
                        <Match when={props.platform === "slack"}>
                            <PaperWizardStep index={0} onNext={() => {
                                setNameAsked(true);
                                return Boolean(slackName().trim());
                            }}>
                                <Step
                                    title={t("setup.slack.makeApp.title")}
                                    action={
                                        <PaperFlex direction="column" gap="half" fullWidth>
                                            <PaperInput
                                                fullWidth
                                                autofocus
                                                label={t("setup.slack.makeApp.name")}
                                                maxLength={SLACK_APP_NAME_MAX}
                                                value={slackName()}
                                                error={nameAsked() && !slackName().trim() ? t("setup.slack.makeApp.nameNeeded") : undefined}
                                                onInput={(e) => setSlackName(e.currentTarget.value)}
                                            />
                                            <PaperFlex>
                                                <PaperButton
                                                    size="small"
                                                    variant="outline"
                                                    href={slackName().trim() ? slackCreateAppUrl(slackName()) : undefined}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    onClick={() => {
                                                        if (!slackName().trim()) setNameAsked(true);
                                                    }}
                                                >
                                                    <PaperIcon>open_in_new</PaperIcon>
                                                    {t("setup.slack.makeApp.create")}
                                                </PaperButton>
                                            </PaperFlex>
                                        </PaperFlex>
                                    }
                                >
                                    {t("setup.slack.makeApp.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={1}>
                                <Step title={t("setup.slack.createIt.title")}>
                                    {t("setup.slack.createIt.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={2}>
                                <Step title={t("setup.slack.appToken.title")}>
                                    {t("setup.slack.appToken.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={3} canProceed={!add.busy()} onNext={() => {
                                setAppAsked(true);
                                return Boolean(slackAppId(add.credential.appToken()));
                            }}>
                                <Step title={t("setup.slack.pasteAppToken.title")} action={fields("app")}>
                                    {t("setup.slack.pasteAppToken.body")}
                                </Step>
                            </PaperWizardStep>
                            <PaperWizardStep index={4}>
                                <Step title={t("setup.slack.install.title")}>
                                    {t("setup.slack.install.body")}
                                </Step>
                            </PaperWizardStep>
                            {tokenStep(5, t("setup.slack.pasteBotToken"), "bot")}
                        </Match>
                    </Switch>
                </PaperWizard>
            </PaperFlex>
        </PaperFlex>
    );
}
