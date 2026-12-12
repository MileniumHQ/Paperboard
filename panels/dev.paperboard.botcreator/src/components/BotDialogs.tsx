// A bot's token, typed in to add the bot or replace its token, and deleting
// a bot: the same from the home screen and the bot's own pages. Each stays
// open until the service has answered, and on an error: a token's is said
// under the token, a delete's in a toast.
import { createEffect, createSignal, on, Show } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperModal, PaperQuote, PaperText, showError } from "@mileniumhq/paperui";
import type { DeleteBotResult } from "../bots";
import { keyOf, type BotRef, type BotsState } from "../state";
import { credentialId, isSlackBotToken, PLATFORM_INFO, slackAppId, slackCredential, type Platform } from "../platforms";
import { errorMessage } from "@mileniumhq/paperapi";
import { createHasBlocks } from "../blocksPresence";
import { t } from "../lang";

/** What a platform's token looks like, said when what was typed isn't one. */
function notAToken(platform: Exclude<Platform, "slack">): string {
    switch (platform) {
        case "discord":
            return t("credentials.notToken.discord");
        case "telegram":
            return t("credentials.notToken.telegram");
    }
}

/**
 * A bot's credential as it is typed in: one token, or Slack's two. `value`
 * is the credential the vault keeps, "" until every field holds one.
 */
export function createCredential(platform: () => Platform) {
    const [token, setToken] = createSignal("");
    const [appToken, setAppToken] = createSignal("");
    const value = () => (platform() === "slack" ? (slackAppId(appToken()) && isSlackBotToken(token()) ? slackCredential({ app: appToken(), bot: token() }) : "") : token().trim());
    const id = () => (value() ? credentialId(platform(), value()) : null);
    const reset = () => {
        setToken("");
        setAppToken("");
    };
    return { token, setToken, appToken, setAppToken, value, id, reset };
}
export type Credential = ReturnType<typeof createCredential>;

/**
 * The token fields and what they say about what's typed in: that it isn't a
 * token, that it names another bot, or `error`, why the service refused it.
 * A setup that asks for Slack's two tokens one at a time shows `only` one.
 */
export function CredentialFields(props: {
    platform: Platform;
    credential: Credential;
    expectedId?: string;
    error?: string | null;
    onInput?: () => void;
    only?: "app" | "bot";
    /** going on was asked for: an empty field says it is needed */
    asked?: boolean;
}) {
    const c = () => props.credential;
    const otherBot = () => {
        const id = c().id();
        return id && props.expectedId && props.expectedId !== id ? t("credentials.otherBot", { id, expected: props.expectedId }) : null;
    };
    const tokenProblem = () => {
        const typed = c().token().trim();
        if (!typed) return props.asked ? t("credentials.pasteBotToken") : null;
        if (props.platform === "slack") return isSlackBotToken(typed) ? null : t("credentials.notSlackBotToken");
        return c().id() ? null : notAToken(props.platform);
    };
    const appTokenProblem = () => {
        const typed = c().appToken().trim();
        if (!typed) return props.asked ? t("credentials.pasteAppToken") : null;
        return slackAppId(typed) ? null : t("credentials.notAppToken");
    };
    const type = (set: (value: string) => void) => (e: { currentTarget: HTMLInputElement }) => {
        set(e.currentTarget.value);
        props.onInput?.();
    };
    return (
        <PaperFlex direction="column" gap="half">
            <Show when={props.platform === "slack" && props.only !== "bot"}>
                <PaperInput fullWidth autofocus type="password" label={t("credentials.appToken")} value={c().appToken()} error={appTokenProblem() ?? undefined} onInput={type(c().setAppToken)} />
            </Show>
            <Show when={props.only !== "app"}>
                <PaperInput
                    fullWidth
                    autofocus={props.platform !== "slack" || props.only === "bot"}
                    type="password"
                    label={t("credentials.botToken")}
                    value={c().token()}
                    error={(tokenProblem() ?? otherBot() ?? props.error) || undefined}
                    onInput={type(c().setToken)}
                />
            </Show>
        </PaperFlex>
    );
}

/**
 * A bot added from a credential typed in: the add, whose refusal the fields
 * say. Every platform's setup adds its bot this way.
 */
export function createAddBot(platform: () => Platform, onAdd: (platform: Platform, credential: string) => Promise<BotRef>, onAdded: (bot: BotRef) => void) {
    const credential = createCredential(platform);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal<string | null>(null);
    // Add was pressed: the fields say what is still missing
    const [asked, setAsked] = createSignal(false);
    const submit = async () => {
        if (busy()) return;
        setAsked(true);
        if (!credential.id()) return;
        setBusy(true);
        setError(null);
        try {
            onAdded(await onAdd(platform(), credential.value()));
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    };
    return { credential, busy, error, asked, clearError: () => setError(null), submit };
}

/** Adds a bot on the computer chosen for it. */
export async function addOn(bots: BotsState, platform: Platform, credential: string, computer: string | undefined): Promise<BotRef> {
    if (computer === undefined) throw new Error(t("credentials.noComputer"));
    return bots.add(platform, credential, computer);
}

export function ReplaceTokenModal(props: {
    /** the bot whose token is replaced; closed when null */
    bot: (BotRef & { name: string; platform: Platform; applicationId: string }) | null;
    onReplace: (bot: BotRef, credential: string) => Promise<unknown>;
    onClose: () => void;
}) {
    const platform = () => props.bot?.platform ?? "discord";
    const credential = createCredential(platform);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal<string | null>(null);
    // Replace was pressed: the fields say what is still missing
    const [asked, setAsked] = createSignal(false);
    // what was asked can't be taken back: the dialog stays for its answer
    const close = () => {
        if (!busy()) props.onClose();
    };
    // a token for another bot would quietly turn this bot into that one
    const fits = () => Boolean(credential.id()) && (!props.bot?.applicationId || credential.id() === props.bot.applicationId);
    // opened for a bot, it starts empty: a change to the bot while it is open keeps what was typed
    createEffect(on(() => props.bot && keyOf(props.bot), (id) => {
        if (!id) return;
        credential.reset();
        setError(null);
        setAsked(false);
        setBusy(false);
    }));
    const submit = async () => {
        const bot = props.bot;
        if (!bot || busy()) return;
        setAsked(true);
        if (!fits()) return;
        setBusy(true);
        setError(null);
        try {
            await props.onReplace({ id: bot.id, computer: bot.computer }, credential.value());
            props.onClose();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(false);
        }
    };
    const where = (): string => {
        switch (platform()) {
            case "discord":
                return t("replaceToken.discord");
            case "telegram":
                return t("replaceToken.telegram");
            case "slack":
                return t("replaceToken.slack");
        }
    };
    return (
        <PaperModal
            open={Boolean(props.bot)}
            onClose={close}
            title={platform() === "slack" ? t("replaceToken.titleMany") : t("replaceToken.titleOne")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" disabled={busy()} onClick={close}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="primary" disabled={busy()} onClick={() => void submit()}>{t("common.replace")}</PaperButton>
                </PaperFlex>
            }
        >
            <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="text">{t("replaceToken.intro", { where: where() })}</PaperText>
                    <CredentialFields platform={platform()} credential={credential} expectedId={props.bot?.applicationId || undefined} error={error()} asked={asked()} onInput={() => setError(null)} />
                </PaperFlex>
            </form>
        </PaperModal>
    );
}

export function DeleteBotModal(props: {
    bot: (BotRef & { name: string; platform: Platform; hasToken: boolean; commands: readonly unknown[] }) | null;
    onDelete: (bot: BotRef, anyway: boolean) => Promise<DeleteBotResult>;
    onClose: () => void;
}) {
    const [busy, setBusy] = createSignal(false);
    // its platform kept its commands: Delete anyway removes the bot regardless
    const [refused, setRefused] = createSignal(false);
    const platformName = () => PLATFORM_INFO[props.bot?.platform ?? "discord"].name;
    // what was asked can't be taken back: the dialog stays for its answer
    const close = () => {
        if (!busy()) props.onClose();
    };
    createEffect(on(() => props.bot && keyOf(props.bot), (id) => {
        if (!id) return;
        setRefused(false);
        setBusy(false);
    }));
    const confirm = async () => {
        const bot = props.bot;
        if (!bot || busy()) return;
        const anyway = refused();
        setBusy(true);
        try {
            const result = await props.onDelete({ id: bot.id, computer: bot.computer }, anyway);
            if ("refused" in result) setRefused(true);
            else props.onClose();
        } catch (err) {
            showError(t("deleteBot.failed", { name: bot.name }), err);
        } finally {
            setBusy(false);
        }
    };
    // Slack's commands live in the app's settings, which Bot Creator can't change
    const clearsCommands = () => props.bot?.hasToken && props.bot.commands.length > 0 && props.bot.platform !== "slack";
    // the flows built on its blocks stay in Blocks, but have no bot to run them
    const hasBlocks = createHasBlocks(() => props.bot?.computer);
    return (
        <PaperModal
            open={Boolean(props.bot)}
            onClose={close}
            title={t("deleteBot.title")}
            size="small"
            footer={
                <PaperFlex direction="row" gap="half" justify="end" fullWidth>
                    <PaperButton variant="text" disabled={busy()} onClick={close}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="danger" disabled={busy()} onClick={() => void confirm()}>
                        {refused() ? t("deleteBot.anyway") : t("common.delete")}
                    </PaperButton>
                </PaperFlex>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperText preset="text">
                    {clearsCommands()
                        ? t("deleteBot.withCommands", { name: props.bot?.name ?? "", platform: platformName() })
                        : t("deleteBot.plain", { name: props.bot?.name ?? "" })}
                    {hasBlocks() ? ` ${t("deleteBot.blocksStop")}` : ""}
                </PaperText>
                <Show when={refused()}>
                    <PaperQuote variant="warning" icon="cloud_off" title={t("deleteBot.keptTitle", { platform: platformName() })} role="alert">
                        {t("deleteBot.keptBody", { platform: platformName() })}
                    </PaperQuote>
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
