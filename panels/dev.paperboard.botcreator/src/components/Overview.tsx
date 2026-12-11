import { createEffect, on, Show, For, Index } from "solid-js";
import {
    PaperFlex,
    PaperText,
    PaperError,
    PaperBadge,
    PaperCard,
    PaperGrid,
    PaperButton,
    PaperEmptyState,
    PaperIcon,
    PaperStatTile,
    PaperList,
    PaperListItem,
    PaperCopyButton,
    PaperToggle,
    createPolling,
    createLatest,
    createRead,
    createPaperCompact,
    dismissToast,
    showError,
} from "@mileniumhq/paperui";
import type { PlacedBot } from "../state";
import { useBot } from "../client";
import {
    appendCapped,
    formatDuration,
    RECENT_MESSAGE_CAP,
    type Health,
} from "../types";
import { BotAvatar } from "../picture";
import { PLATFORM_INFO } from "../platforms";
import { BLOCKS_PANEL_ID, createHasBlocks } from "../blocksPresence";
import { t } from "../lang";

const HEALTH_POLL_MS = 10000;

interface OverviewProps {
    bot: () => PlacedBot;
    /** turns the bot on or off; rejects with the reason it couldn't */
    onSetEnabled: (enabled: boolean) => Promise<unknown>;
}

export default function Overview(props: OverviewProps) {
    const service = useBot();
    // the bot's name, avatar and connection are the service's, kept live
    const connected = () => props.bot().connected;
    // the bot's tag and the messages its session last received, oldest
    // first; reconciled by message id, so a reread keeps the rows already
    // shown. Each message the service emits shows at once, and joins a read
    // still out too: its snapshot may have been taken before it
    const info = createRead(
        () => service.calls.getBotInfo({ bot: props.bot().id }).then(({ tag, recentMessages }) => ({ tag, recentMessages })),
        {
            key: "messageId",
            // what was heard while the bot's computer was away was not heard here
            changed: service.onChanged,
            follow: (land) =>
                service.events.message(({ bot, ...heard }) => {
                    if (bot !== props.bot().id) return;
                    // heard before the first read answered: no tag is known yet
                    land(({ tag, recentMessages } = { tag: "", recentMessages: [] }) =>
                        recentMessages.some((m) => m.messageId === heard.messageId)
                            ? { tag, recentMessages }
                            : { tag, recentMessages: appendCapped(recentMessages, heard, RECENT_MESSAGE_CAP) },
                    );
                }),
        },
    );
    const tag = () => info.value()?.tag ?? "";
    const recent = () => info.value()?.recentMessages ?? [];
    // asked of the bot's computer while it can be reached
    const hasBlocks = createHasBlocks(() => (props.bot().away ? undefined : props.bot().computer));
    // three tiles across, two on a phone
    const compact = createPaperCompact();
    // the last good reading stays on screen under the newest failure, which
    // stands through the polls that fail the same way
    const health = createRead(() => service.calls.getHealth({ bot: props.bot().id }), { changed: service.onChanged });
    // a computer that's away has nothing to say; once it's back it is read again
    createPolling(() => (props.bot().away ? undefined : health.reload()), HEALTH_POLL_MS);

    // a bot that comes online has a tag and a fresh session to show
    createEffect(on(connected, (now, before) => {
        if (now && before === false) {
            void info.reload();
            void health.reload();
        }
    }, { defer: true }));

    // only the newest flip may say it failed, and the next flip takes back
    // what the last one said
    const flipped = createLatest();
    let flipToast: string | undefined;
    const setEnabled = async (enabled: boolean) => {
        const current = flipped();
        if (flipToast) dismissToast(flipToast);
        flipToast = undefined;
        try {
            await props.onSetEnabled(enabled);
        } catch (err) {
            if (current()) flipToast = showError(t("overview.toggleFailed"), err);
        }
    };

    const uptimeText = () => {
        const h = health.value();
        if (!h || !h.connected) return "—";
        return formatDuration(h.uptimeMs);
    };

    return (
        <>
            {/* a connection that failed, or blocks that couldn't be added to Blocks */}
            <Show when={props.bot().lastError}>
                {(why) => <PaperError title={t("overview.runFailed")} error={why()} />}
            </Show>
            <Show when={info.error()}>
                {(err) => (
                    <PaperError
                        title={t("overview.detailsFailed")}
                        error={err()}
                        action={{ label: t("common.tryAgain"), disabled: info.loading(), onClick: () => void info.reload() }}
                    />
                )}
            </Show>
            <PaperCard>
                <PaperFlex direction="row" padding="full" gap="full" align="center">
                    <BotAvatar bot={props.bot()} size="xlarge" />
                    <PaperFlex direction="column" gap="onefourth" flex minWidth={0}>
                        {/* the switch shares the name's line, so the id below gets the card's width */}
                        <PaperFlex direction="row" gap="half" align="center">
                            <PaperFlex direction="row" gap="half" align="baseline" wrap flex minWidth={0}>
                                <PaperText preset="title" breakWord>{props.bot().name}</PaperText>
                                <Show when={tag() && tag() !== `@${props.bot().name}`}>
                                    <PaperText preset="hint" breakWord>{tag()}</PaperText>
                                </Show>
                                <PaperBadge variant={connected() ? "success" : props.bot().connecting ? "warning" : props.bot().enabled ? "danger" : "monochrome"}>
                                    {connected() ? t("common.online") : props.bot().connecting ? t("overview.status.connecting") : t("overview.status.offline")}
                                </PaperBadge>
                            </PaperFlex>
                            <PaperToggle
                                checked={props.bot().enabled}
                                aria-label={t("common.botIsOn", { name: props.bot().name })}
                                title={props.bot().enabled ? t("common.runsWhilePaperboard") : t("common.off")}
                                // the switch flips once saved; its thump waits for the bot to be on or off
                                onChange={setEnabled}
                            />
                        </PaperFlex>
                        <Show when={props.bot().applicationId}>
                            {(appId) => (
                                <PaperFlex direction="row" gap="half" align="center">
                                    <PaperText preset="hint" family="code" breakWord>{appId()}</PaperText>
                                    <PaperCopyButton text={appId()} title={t("overview.copyId", { platform: PLATFORM_INFO[props.bot().platform].name })} />
                                </PaperFlex>
                            )}
                        </Show>
                    </PaperFlex>
                </PaperFlex>
            </PaperCard>

            <Show when={health.error()}>
                {(err) => (
                    <PaperError
                        title={t("overview.healthFailed")}
                        error={err()}
                        action={{ label: t("common.tryAgain"), disabled: health.loading(), onClick: () => void health.reload() }}
                    />
                )}
            </Show>
            <Show when={health.value()} fallback={<Show when={!health.error()}><PaperText preset="hint">{t("overview.checking")}</PaperText></Show>}>
                {(h) => (
                    // whether it's connected is the badge's to say; by position, so each poll keeps the tiles
                    <PaperGrid columns={compact() ? 2 : 3}>
                        <PaperStatTile icon="timer" label={t("overview.uptime")} value={uptimeText()} />
                        <PaperStatTile icon="terminal" label={t("overview.commandsUsed")} value={String(h().commandsReceived)} />
                        <Index each={h().details}>
                            {(row) => <PaperStatTile icon={row().icon} label={row().label} value={row().value} />}
                        </Index>
                    </PaperGrid>
                )}
            </Show>

            {/* a bot does what its project in Blocks says: without Blocks on its computer it does nothing */}
            <Show when={hasBlocks() === false}>
                <PaperEmptyState icon="widgets" title={t("overview.needsBlocks.title")} description={t("overview.needsBlocks.description")}>
                    <PaperButton variant="primary" href={`paperboard://library/${BLOCKS_PANEL_ID}`}>
                        <PaperIcon>download</PaperIcon>
                        {t("overview.needsBlocks.get")}
                    </PaperButton>
                </PaperEmptyState>
            </Show>

            <Show when={recent().length > 0}>
                <PaperCard>
                    <PaperFlex direction="column" gap="half" padding="full">
                        <PaperText preset="heading">{t("overview.recent")}</PaperText>
                        <PaperList selectable={false} standalone scrollable={false}>
                            <For each={recent()}>
                                {(msg) => (
                                    <PaperListItem value={msg.messageId} icon="chat" description={msg.content || t("overview.noText")}>
                                        {msg.author}
                                    </PaperListItem>
                                )}
                            </For>
                        </PaperList>
                    </PaperFlex>
                </PaperCard>
            </Show>
        </>
    );
}
