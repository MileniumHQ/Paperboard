// The first thing Bot Creator shows: every bot as a card, whether it is
// online and where it is, and a way to add another. Each bot runs on its
// own, with its own platform, token, commands and Blocks project.
import { createEffect, createSignal, For, on, Show } from "solid-js";
import {
    PaperBadge,
    PaperButton,
    PaperComputerNotes,
    PaperContextMenu,
    PaperContextMenuItem,
    PaperEffect,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperLoader,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperPage,
    PaperPageHeader,
    PaperSeparator,
    PaperToggle,
    computerAway,
    computerNotes,
    createAction,
    dismissToast,
    showError,
    useContextMenuState,
    type PaperComputerNotesProps,
} from "@mileniumhq/paperui";
import { DeleteBotModal, ReplaceTokenModal } from "./BotDialogs";
import { PlatformPicker } from "./Setup";
import { PANEL_NAME, type BotRef, type BotsComputer, type BotsState, type PlacedBot } from "../state";
import { botImage } from "../picture";
import { PLATFORM_INFO, placeCount, type Platform } from "../platforms";
import { t } from "../lang";

/** "Discord · 3 servers" for a bot online, or why it isn't, as its card says it. */
function botStatusText(bot: PlacedBot): string {
    const state = botState(bot);
    return state ? t("home.status.platformState", { platform: PLATFORM_INFO[bot.platform].name, state }) : PLATFORM_INFO[bot.platform].name;
}

// null for a bot online on a platform that can't list where it is: the badge says Online
function botState(bot: PlacedBot): string | null {
    if (bot.connected) return placeCount(bot.platform, bot.guildCount);
    if (!bot.hasToken) return t("home.status.needsToken");
    if (bot.connecting) return t("home.status.connecting");
    return bot.enabled ? t("home.status.offline") : t("home.status.off");
}

export default function BotsHome(props: { bots: BotsState; onOpen: (bot: BotRef) => void; onNew: (platform: Platform) => void }) {
    const [picking, setPicking] = createSignal(false);
    const reading = createAction();
    const several = () => props.bots.computers().length > 1;
    const unlisted = (): PaperComputerNotesProps<BotsComputer> => ({
        computers: props.bots.computers(),
        panel: PANEL_NAME,
        what: "bots",
        problem: (computer) => computer.state?.botsError,
        onRetry: ({ id }) => void reading.run(t("home.couldntRead"), () => props.bots.readAgain(id)),
        listed: (computer) => Boolean(computer.state?.bots.length),
    });
    // a switch flips once saved; its thump waits for the bot to be on or off.
    // Only the newest flip of a bot may say it failed, and the next flip
    // takes back what the last one said
    const flips = new Map<string, { flip: number; toast?: string }>();
    const setEnabled = async (bot: PlacedBot, enabled: boolean) => {
        const before = flips.get(bot.key);
        if (before?.toast) dismissToast(before.toast);
        const mine = { flip: (before?.flip ?? 0) + 1 } as { flip: number; toast?: string };
        flips.set(bot.key, mine);
        try {
            await props.bots.setEnabled(bot, enabled);
        } catch (err) {
            if (flips.get(bot.key) === mine) mine.toast = showError(enabled ? t("home.cameOnlineFailed", { name: bot.name }) : t("home.wentOfflineFailed", { name: bot.name }), err);
        }
    };

    const menu = useContextMenuState("below-right");
    const [menuFor, setMenuFor] = createSignal<PlacedBot | null>(null);
    const [replacing, setReplacing] = createSignal<PlacedBot | null>(null);
    const [deleting, setDeleting] = createSignal<PlacedBot | null>(null);
    // a dialog about a bot that is gone (deleted in another window, its computer unpaired) goes with it
    const isGone = (bot: PlacedBot | null) => bot !== null && !props.bots.find(bot.key);
    createEffect(on(() => isGone(replacing()), (gone) => gone && setReplacing(null)));
    createEffect(on(() => isGone(deleting()), (gone) => gone && setDeleting(null)));
    const fromMenu = (act: (bot: PlacedBot) => void) => () => {
        const bot = menuFor();
        menu.close();
        if (bot) act(bot);
    };

    // a computer that hasn't answered yet may have some
    const asking = () => props.bots.computers().some((computer) => computer.status === "connecting" && !computer.error && !computer.state);
    // shown as last seen: nothing is asked of it until its computer says it is so
    const held = (bot: PlacedBot) => bot.away || bot.unconfirmed;
    // the menu's bot, held or gone
    const menuHeld = () => {
        const bot = menuFor();
        return !bot || held(bot);
    };
    const emptyShown = () => props.bots.list().length === 0 && props.bots.answered() && !asking() && computerNotes(unlisted()).length === 0;

    const newBot = () => (
        <PaperEffect variant="success">
            <PaperButton variant="success" disabled={!props.bots.answered()} onClick={() => setPicking(true)}>
                <PaperIcon>add</PaperIcon>
                {t("home.newBot")}
            </PaperButton>
        </PaperEffect>
    );

    return (
        <PaperFlex fullWidth fullHeight overflowY="auto">
            <PaperPage width="wide">
                <PaperPageHeader icon="smart_toy" title={t("home.title")}>
                    {/* an empty page offers this in its empty state instead */}
                    <Show when={!emptyShown()}>{newBot()}</Show>
                </PaperPageHeader>
                <PaperComputerNotes {...unlisted()} />
                <Show when={props.bots.loaded()} fallback={<PaperLoader loaderStatus="indeterminate" label={t("home.loading")} />}>
                    <Show
                        when={props.bots.list().length > 0}
                        fallback={
                            // a list that couldn't be read, or wasn't yet, is not an empty one
                            <Show when={emptyShown()}>
                                <PaperEmptyState icon="smart_toy" title={t("home.empty.title")} description={t("home.empty.description")}>
                                    {newBot()}
                                </PaperEmptyState>
                            </Show>
                        }
                    >
                        <PaperMediaCardGroup minCardWidth="card-min">
                            <For each={props.bots.list()}>
                                {(bot) => (
                                    <PaperMediaCard
                                        effect={false}
                                        icon={botImage(bot)}
                                        // with one computer, nothing says which one anything is on
                                        overline={several() ? bot.computerName : undefined}
                                        overlineIcon={<PaperIcon symbol={bot.computerIcon} />}
                                        // as it was last seen: nothing can be asked of it until its computer is back
                                        disabled={held(bot)}
                                        interactive={!held(bot)}
                                        title={bot.name}
                                        subtitle={botStatusText(bot)}
                                        description={bot.away ? computerAway(props.bots.computer(bot.computer), PANEL_NAME)?.title : held(bot) || bot.connected ? undefined : bot.lastError ?? undefined}
                                        badge={
                                            <Show when={!held(bot)} fallback={<PaperBadge>{bot.away ? t("home.badge.unreachable") : t("home.badge.connecting")}</PaperBadge>}>
                                                {bot.connected
                                                    ? <PaperBadge variant="success">{t("common.online")}</PaperBadge>
                                                    : bot.enabled && bot.lastError ? <PaperBadge variant="danger">{t("home.badge.error")}</PaperBadge> : undefined}
                                            </Show>
                                        }
                                        onClick={() => { if (!held(bot)) props.onOpen(bot); }}
                                        footerLeft={
                                            <PaperToggle
                                                checked={bot.enabled}
                                                disabled={!bot.hasToken || held(bot)}
                                                aria-label={t("common.botIsOn", { name: bot.name })}
                                                title={bot.enabled ? t("common.runsWhilePaperboard") : t("common.off")}
                                                onChange={(enabled) => setEnabled(bot, enabled)}
                                            />
                                        }
                                        footerRight={
                                            <PaperButton
                                                icon
                                                variant="text"
                                                disabled={held(bot)}
                                                title={t("home.more")}
                                                aria-label={t("home.moreFor", { name: bot.name })}
                                                onClick={(e) => {
                                                    setMenuFor(bot);
                                                    menu.openBelow(e, { align: "right" });
                                                }}
                                            >
                                                <PaperIcon>more_vert</PaperIcon>
                                            </PaperButton>
                                        }
                                    />
                                )}
                            </For>
                        </PaperMediaCardGroup>
                    </Show>
                </Show>
            </PaperPage>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <PaperContextMenuItem icon="open_in_new" disabled={menuHeld()} onClick={fromMenu(props.onOpen)}>{t("common.open")}</PaperContextMenuItem>
                <PaperContextMenuItem icon="key" disabled={menuHeld()} onClick={fromMenu(setReplacing)}>{t("home.menu.replaceToken")}</PaperContextMenuItem>
                <PaperSeparator role="separator" />
                <PaperContextMenuItem icon="delete" danger disabled={menuHeld()} onClick={fromMenu(setDeleting)}>{t("common.delete")}</PaperContextMenuItem>
            </PaperContextMenu>
            <PlatformPicker
                open={picking()}
                onClose={() => setPicking(false)}
                onPick={(platform) => {
                    setPicking(false);
                    props.onNew(platform);
                }}
            />
            <ReplaceTokenModal bot={replacing()} onReplace={props.bots.replaceToken} onClose={() => setReplacing(null)} />
            <DeleteBotModal bot={deleting()} onDelete={props.bots.remove} onClose={() => setDeleting(null)} />
        </PaperFlex>
    );
}
