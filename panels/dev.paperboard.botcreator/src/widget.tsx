// Home widgets for Bot Creator. One page draws every widget; the shell says
// which one this frame shows. Both read the panel's own service through its
// own calls, poll only while the widget can be seen, and show a
// failed read as a failure with Retry, never as an empty or offline bot.
// Layout comes from PaperWidget so these line up with every other widget.
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import "./widget.css";
import { render } from "solid-js/web";
import { createEffect, createMemo, createSignal, on, onCleanup, Show, type JSX } from "solid-js";
import {
    PaperButton,
    PaperChart,
    PaperIcon,
    PaperProvider,
    PaperWidget,
    PaperWidgetDot,
    PaperWidgetMessage,
    PaperWidgetStat,
    createPolling,
    createRead,
} from "@mileniumhq/paperui";
import { defineWidgets, type WidgetContext, errorMessage } from "@mileniumhq/paperapi";
import { botCreator } from "./client";
import type { CommandActivity } from "./commandActivity";
import type { BotWidgetStatus } from "./session";
import { BotAvatar } from "./picture";
import { placeCount, placeNoun } from "./platforms";
import { t } from "./lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const STATUS_POLL_MS = 15_000;
const ACTIVITY_POLL_MS = 60_000;

// reads the service now and every `ms` while the widget is visible; nothing
// runs while Home is hidden or the widget is scrolled away. A read that
// says what the last one said changes nothing on screen.
function createPolledRead<T>(widget: WidgetContext, ms: number, read: () => Promise<T>) {
    const [visible, setVisible] = createSignal(widget.visible());
    onCleanup(widget.onVisibilityChange(setVisible));
    const polled = createRead(read, { source: visible });
    createEffect(on(visible, (shown) => shown && createPolling(polled.reload, ms)));
    // a failed read is shown as the failure, never as the last answer
    const ready = () => (polled.error() ? null : polled.value() ?? null);
    return { ready, failed: polled.error, refresh: polled.reload };
}

function createSize(widget: WidgetContext) {
    const [size, setSize] = createSignal(widget.size());
    onCleanup(widget.onResize(setSize));
    return size;
}

// the bot chosen in the gallery; the service refuses a widget with none
const chosenBot = (widget: WidgetContext) => ({ bot: widget.options.bot ?? "" });

const readStatus = (widget: WidgetContext): Promise<BotWidgetStatus> => botCreator.calls.getWidgetStatus(chosenBot(widget));
const readActivity = (widget: WidgetContext): Promise<CommandActivity> => botCreator.calls.getCommandActivity(chosenBot(widget));

// the header's way out: a compact icon button, the same in every state
function HeaderButton(props: { icon: string; label: string; onClick: () => void; disabled?: boolean }) {
    return (
        <PaperButton size="tiny" variant="text" icon aria-label={props.label} title={props.label} disabled={props.disabled} onClick={props.onClick}>
            <PaperIcon>{props.icon}</PaperIcon>
        </PaperButton>
    );
}

function BotStatus(props: { widget: WidgetContext }) {
    const size = createSize(props.widget);
    const wide = () => size().w > 1;
    const { ready, failed, refresh } = createPolledRead(props.widget, STATUS_POLL_MS, () => readStatus(props.widget));
    const [connecting, setConnecting] = createSignal(false);
    // why the last Connect press failed, until the bot is seen online
    const [connectError, setConnectError] = createSignal<string | null>(null);
    createEffect(on(() => ready()?.connected, (connected) => {
        if (connected) setConnectError(null);
    }));
    const open = () => props.widget.openPanel();

    // the service owns the session: the widget asks it to connect the vault
    // token, then shows whatever status the service reports afterwards
    const reconnect = async () => {
        setConnecting(true);
        setConnectError(null);
        try {
            await botCreator.calls.connectBot(chosenBot(props.widget));
        } catch (err) {
            setConnectError(errorMessage(err));
        } finally {
            setConnecting(false);
            await refresh();
        }
    };

    // a 2x1 puts its way out in the header; a 1x1 has no room beside the
    // bot's name, so its way out sits in the message instead. The button is
    // built from the one thing that decides it, so a status that changes
    // (a server joined) keeps the same button.
    const actionKind = createMemo<"retry" | "connect" | "open" | null>(() => {
        if (!wide()) return null;
        if (failed()) return "retry";
        const status = ready();
        if (!status) return null;
        return !status.connected && status.configured ? "connect" : "open";
    });
    const action = createMemo((): JSX.Element => {
        switch (actionKind()) {
            case "retry":
                return <HeaderButton icon="refresh" label={t("widget.retry")} onClick={() => void refresh()} />;
            case "connect":
                return <HeaderButton icon="power_settings_new" label={connecting() ? t("widget.connecting") : t("widget.connectBot")} disabled={connecting()} onClick={() => void reconnect()} />;
            case "open":
                return <HeaderButton icon="open_in_new" label={t("widget.openBotCreator")} onClick={open} />;
            default:
                return undefined;
        }
    });

    const connectButton = () => (
        <PaperButton size="tiny" disabled={connecting()} onClick={() => void reconnect()}>
            {connecting() ? t("widget.connecting") : t("widget.connect")}
        </PaperButton>
    );

    // the bot's own avatar is its kind icon, drawn at the header's icon size;
    // it is built once a status is in, and follows the polls from there
    const hasStatus = createMemo(() => Boolean(ready()));
    const icon = createMemo((): JSX.Element | string => {
        // a 1x1 gives the room to the bot's name instead
        if (!wide()) return undefined;
        return hasStatus() ? <BotAvatar class="bc-header-avatar" bot={ready() ?? undefined} alt="" /> : "smart_toy";
    });

    return (
        <PaperWidget
            title={ready()?.name ?? t("widget.status.title")}
            icon={icon()}
            action={action()}
            // a 1x1 has no room for a header button, so an online bot's tile opens its panel
            onPress={!wide() && !failed() && ready()?.connected ? open : undefined}
            pressLabel={t("widget.openBotCreator")}
        >
            <Show
                when={!failed()}
                fallback={
                    <PaperWidgetMessage tone="danger" title={t("widget.status.loadFailed")} description={wide() ? failed() ?? undefined : undefined}>
                        <Show when={!wide()}>
                            <PaperButton size="tiny" onClick={() => void refresh()}>{t("widget.retry")}</PaperButton>
                        </Show>
                    </PaperWidgetMessage>
                }
            >
                <Show when={ready()} fallback={<PaperWidgetMessage title={t("widget.loading")} />}>
                    {(status) => (
                        <Show
                            when={status().connected}
                            fallback={
                                <Show
                                    when={!connectError()}
                                    fallback={
                                        <PaperWidgetMessage
                                            tone="danger"
                                            title={t("widget.status.connectFailed")}
                                            description={wide() ? connectError() ?? undefined : undefined}
                                        >
                                            <Show when={!wide()}>{connectButton()}</Show>
                                        </PaperWidgetMessage>
                                    }
                                >
                                    <Show
                                        when={status().configured}
                                        fallback={
                                            <PaperWidgetMessage
                                                tone="warning"
                                                title={wide() ? t("widget.status.noTokenWide") : t("widget.status.noToken")}
                                                description={wide() ? t("widget.status.replaceInBotCreator") : undefined}
                                            >
                                                <Show when={!wide()}>
                                                    <PaperButton size="tiny" onClick={open}>{t("widget.status.open")}</PaperButton>
                                                </Show>
                                            </PaperWidgetMessage>
                                        }
                                    >
                                        <PaperWidgetMessage
                                            title={wide() ? t("widget.status.notConnected") : t("widget.status.offline")}
                                            description={wide() ? status().lastError ?? t("widget.status.connectToBringOnline") : undefined}
                                        >
                                            <Show when={!wide()}>{connectButton()}</Show>
                                        </PaperWidgetMessage>
                                    </Show>
                                </Show>
                            }
                        >
                            {/* online reads as the success tone; the 2x1 also says it with a dot */}
                            {/* Telegram can't list a bot's chats: it says it's online instead of a count */}
                            <Show
                                when={placeCount(status().platform, status().guildCount)}
                                fallback={<PaperWidgetMessage title={t("widget.status.online")} description={wide() ? t("widget.status.running", { name: status().name }) : undefined} />}
                            >
                                {(places) => (
                                    <PaperWidgetStat
                                        value={status().guildCount.toLocaleString(currentLanguage())}
                                        caption={
                                            wide()
                                                ? t.parts("widget.status.caption", { noun: placeNoun(status().platform, status().guildCount), dot: <PaperWidgetDot tone="success" /> })
                                                : placeNoun(status().platform, status().guildCount)
                                        }
                                        tone="success"
                                        aria-label={t("widget.status.onlineIn", { name: status().name, places: places() })}
                                    />
                                )}
                            </Show>
                        </Show>
                    )}
                </Show>
            </Show>
        </PaperWidget>
    );
}

function formatHour(ms: number): string {
    return new Date(ms).toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit" });
}

function CommandActivityWidget(props: { widget: WidgetContext }) {
    const { ready, failed, refresh } = createPolledRead(props.widget, ACTIVITY_POLL_MS, () => readActivity(props.widget));

    // hours before recording began were not observed: they are left off the
    // chart rather than drawn as quiet hours
    const observed = (a: CommandActivity) => {
        const firstStart = a.currentBucketStart - (a.counts.length - 1) * a.bucketMs;
        return a.counts.filter((_, i) => firstStart + (i + 1) * a.bucketMs > a.since);
    };
    const fullDay = (a: CommandActivity) => observed(a).length === a.counts.length;

    return (
        <PaperWidget
            title={t("widget.commands.title")}
            icon="bar_chart"
            detail={ready() ? ready()!.total.toLocaleString(currentLanguage()) : undefined}
            footer={
                <Show when={ready()}>
                    {(a) => (
                        <>
                            <span aria-hidden="true">{fullDay(a()) ? t("widget.commands.dayAgo") : t("widget.commands.since", { time: formatHour(a().since) })}</span>
                            <span aria-hidden="true">{t("widget.commands.now")}</span>
                        </>
                    )}
                </Show>
            }
        >
            <Show
                when={!failed()}
                fallback={
                    <PaperWidgetMessage tone="danger" title={t("widget.commands.loadFailed")} description={failed() ?? undefined}>
                        <PaperButton size="tiny" onClick={() => void refresh()}>{t("widget.retry")}</PaperButton>
                    </PaperWidgetMessage>
                }
            >
                <Show when={ready()} fallback={<PaperWidgetMessage title={t("widget.loading")} />}>
                    {(a) => (
                        <PaperChart
                            type="line"
                            class="bc-chart"
                            label={fullDay(a()) ? t("widget.commands.chartLabelDay") : t("widget.commands.chartLabelSince", { time: formatHour(a().since) })}
                            series={[{ label: t("widget.commands.thisHour"), values: observed(a()), detail: t("widget.commands.thisHourDetail", { count: a().counts[a().counts.length - 1] ?? 0 }) }]}
                            min={0}
                            max={Math.max(1, ...a().counts)}
                            span={a().counts.length}
                            fill
                        />
                    )}
                </Show>
            </Show>
        </PaperWidget>
    );
}

function mount(root: HTMLElement, view: () => JSX.Element): () => void {
    return render(
        () => (
            <PaperProvider fullWidth fullHeight class="bc-widget">
                {view()}
            </PaperProvider>
        ),
        root,
    );
}

defineWidgets({
    "bot-status": (root, widget) => mount(root, () => <BotStatus widget={widget} />),
    "command-activity": (root, widget) => mount(root, () => <CommandActivityWidget widget={widget} />),
});
