// The first thing Bot Creator shows: every bot as a card, whether it is
// online and how many servers it is in, and a way to add another. Each bot
// runs on its own, with its own token, commands and Blocks project.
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
import { DeleteBotModal, NewBotModal, ReplaceTokenModal } from "./BotDialogs";
import { PANEL_NAME, type BotRef, type BotsComputer, type BotsState, type PlacedBot } from "../state";
import { count } from "../types";
import { pictureIcon } from "../picture";

/** "3 servers" for a bot online, or why it isn't, as its card says it. */
function botStatusText(bot: PlacedBot): string {
    if (bot.connected) return count(bot.guildCount, "server");
    if (!bot.hasToken) return "Needs a token";
    if (bot.connecting) return "Connecting…";
    return bot.enabled ? "Offline" : "Off";
}

export default function BotsHome(props: { bots: BotsState; onOpen: (bot: BotRef) => void }) {
    const [adding, setAdding] = createSignal(false);
    const reading = createAction();
    const several = () => props.bots.computers().length > 1;
    const unlisted = (): PaperComputerNotesProps<BotsComputer> => ({
        computers: props.bots.computers(),
        panel: PANEL_NAME,
        what: "bots",
        problem: (computer) => computer.state?.botsError,
        onRetry: ({ id }) => void reading.run("Couldn't read the saved bots", () => props.bots.readAgain(id)),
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
            if (flips.get(bot.key) === mine) mine.toast = showError(enabled ? `${bot.name} didn't come online` : `${bot.name} didn't go offline`, err);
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

    const newBot = () => (
        <PaperEffect variant="success">
            <PaperButton variant="success" disabled={!props.bots.answered()} onClick={() => setAdding(true)}>
                <PaperIcon>add</PaperIcon>
                New bot
            </PaperButton>
        </PaperEffect>
    );

    return (
        <PaperFlex fullWidth fullHeight overflowY="auto">
            <PaperPage width="wide">
                <PaperPageHeader icon="smart_toy" title="Bots">
                    {newBot()}
                </PaperPageHeader>
                <PaperComputerNotes {...unlisted()} />
                <Show when={props.bots.loaded()} fallback={<PaperLoader loaderStatus="indeterminate" label="Loading bots" />}>
                    <Show
                        when={props.bots.list().length > 0}
                        fallback={
                            // a list that couldn't be read, or wasn't yet, is not an empty one
                            <Show when={props.bots.answered() && !asking() && !computerNotes(unlisted()).some((note) => note.failed)}>
                                <PaperEmptyState icon="smart_toy" title="No bots yet" description="All a bot needs is a token from the Discord Developer Portal. Then decide what it does in Blocks." />
                            </Show>
                        }
                    >
                        <PaperMediaCardGroup minCardWidth="card-min">
                            <For each={props.bots.list()}>
                                {(bot) => (
                                    <PaperMediaCard
                                        effect={false}
                                        icon={pictureIcon(bot.avatar, "smart_toy")}
                                        // with one computer, nothing says which one anything is on
                                        overline={several() ? bot.computerName : undefined}
                                        overlineIcon={bot.computerIcon}
                                        // as it was last seen: nothing can be asked of it until its computer is back
                                        disabled={bot.away}
                                        title={bot.name}
                                        subtitle={botStatusText(bot)}
                                        description={bot.away ? computerAway(props.bots.computer(bot.computer), PANEL_NAME)?.title : bot.connected ? undefined : bot.lastError ?? undefined}
                                        badge={
                                            bot.away
                                                ? <PaperBadge>Unreachable</PaperBadge>
                                                : bot.connected
                                                ? <PaperBadge variant="success">Online</PaperBadge>
                                                : bot.enabled && bot.lastError ? <PaperBadge variant="danger">Error</PaperBadge> : undefined
                                        }
                                        onClick={() => props.onOpen(bot)}
                                        footerLeft={
                                            <PaperToggle
                                                checked={bot.enabled}
                                                disabled={!bot.hasToken || bot.away}
                                                aria-label={`${bot.name} is on`}
                                                title={bot.enabled ? "On: runs while Paperboard does" : "Off"}
                                                onChange={(enabled) => setEnabled(bot, enabled)}
                                            />
                                        }
                                        footerRight={
                                            <PaperButton
                                                icon
                                                variant="text"
                                                disabled={bot.away}
                                                title="More"
                                                aria-label={`More for ${bot.name}`}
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
                <PaperContextMenuItem icon="open_in_new" onClick={fromMenu(props.onOpen)}>Open</PaperContextMenuItem>
                <PaperContextMenuItem icon="key" onClick={fromMenu(setReplacing)}>Replace token</PaperContextMenuItem>
                <PaperSeparator role="separator" />
                <PaperContextMenuItem icon="delete" danger onClick={fromMenu(setDeleting)}>Delete</PaperContextMenuItem>
            </PaperContextMenu>
            <NewBotModal open={adding()} bots={props.bots} onAdded={props.onOpen} onClose={() => setAdding(false)} />
            <ReplaceTokenModal bot={replacing()} onReplace={props.bots.replaceToken} onClose={() => setReplacing(null)} />
            <DeleteBotModal bot={deleting()} onDelete={props.bots.remove} onClose={() => setDeleting(null)} />
        </PaperFlex>
    );
}
