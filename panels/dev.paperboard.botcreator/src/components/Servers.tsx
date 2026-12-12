import { createEffect, createSignal, on, Show, For, type JSX } from "solid-js";
import {
    PaperFlex,
    PaperText,
    PaperQuote,
    PaperButton,
    PaperCard,
    PaperEmptyState,
    PaperError,
    PaperIcon,
    PaperBadge,
    PaperInput,
    PaperPageHeader,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperSwatch,
    PaperList,
    PaperListItem,
    PaperListLabel,
    PaperCopyButton,
    PaperPage,
    PaperSlidePage,
    createHostBars,
    usePaperPanel,
    createLatest,
    createRead,
    showError,
    showToast,
} from "@mileniumhq/paperui";
import type { PlacedBot } from "../state";
import { useBot } from "../client";
import { PictureAvatar, pictureIcon } from "../picture";
import {
    channelKindLabel,
    type DiscordChannelKind,
    type GuildChannel,
    type GuildSummary,
} from "../types";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";


const CHANNEL_KIND_ICONS: Record<DiscordChannelKind, string> = {
    text: "tag",
    voice: "volume_up",
    category: "folder",
    announcement: "campaign",
    stage: "mic",
    forum: "forum",
    media: "perm_media",
    other: "drafts",
};

function formatJoined(iso: string | null): string {
    if (!iso) return t("servers.joinUnknown");
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return t("servers.joinUnknown");
    return t("servers.joined", { date: date.toLocaleDateString(currentLanguage()) });
}

function formatCreated(iso: string): string {
    if (!iso) return t("servers.createdUnknown");
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return t("servers.createdUnknown");
    return date.toLocaleDateString(currentLanguage());
}

function roleColor(color: number): string | undefined {
    // 0 is Discord's "no colour": the swatch shows its neutral tone
    if (!color) return undefined;
    return `#${color.toString(16).padStart(6, "0")}`;
}

export default function Servers(props: { bot: () => PlacedBot }) {
    const service = useBot();
    const bot = () => props.bot().id;
    // the bot's servers and its connection are announced with it, kept live
    // in the panel's store and reconciled by server id: a server it joins,
    // leaves or renames shows at once, and a card that didn't change stays
    const guilds = (): readonly GuildSummary[] => props.bot().guilds;
    const connected = () => props.bot().connected;

    // On a phone a server's page slides in over the list and its bar goes
    // back to it; on a computer the page takes the list's place
    const panel = usePaperPanel();
    const compact = () => Boolean(panel?.compact?.());
    const hostBars = createHostBars();
    // the server open now; null while the list is
    const [selectedId, setSelectedId] = createSignal<string | null>(null);
    // the server the page shows: on a phone it keeps showing it while its
    // page slides away, so nothing changes under the person's eyes
    const [shownId, setShownId] = createSignal<string | null>(null);
    // what was read of the open server, reconciled by id on every reload so
    // its rows keep their place; only the newest look at a server lands, so a
    // slow answer for one server never shows on the page of the one chosen after it
    const detailRead = createRead((guildId) => service.calls.getGuildDetail({ bot: bot(), guildId }), { source: selectedId, changed: service.onChanged });
    const detail = () => detailRead.value();
    // the open server's name: as read, or as announced while it is read or couldn't be
    const serverName = () => detail()?.name ?? guilds().find((g) => g.id === shownId())?.name ?? t("servers.loadingServer");

    const [memberQuery, setMemberQuery] = createSignal("");
    // a search is asked by pressing Search: each press is a new one
    const [search, setSearch] = createSignal<{ guildId: string; query: string } | null>(null);
    const membersRead = createRead((asked) => service.calls.searchGuildMembers({ bot: bot(), ...asked }), { source: search });
    const members = () => (membersRead.error() ? undefined : membersRead.value());

    // the channel picked to send to; the server's first until one is picked
    const [pickedChannel, setPickedChannel] = createSignal("");
    const [content, setContent] = createSignal("");
    const [sending, setSending] = createSignal(false);
    // what is wrong with the message to send: said under the message field
    const [missing, setMissing] = createSignal("");

    const textChannels = () =>
        (detail()?.channels ?? []).filter(
            (channel) => channel.kind === "text" || channel.kind === "announcement",
        );
    const channelId = () =>
        textChannels().some((channel) => channel.id === pickedChannel()) ? pickedChannel() : textChannels()[0]?.id ?? "";

    // a message sent from one server's page is never confirmed on another's:
    // sending is an action, not a read
    const sendRead = createLatest();
    const dropSend = () => {
        sendRead.cancel();
        setSending(false);
        setMissing("");
    };

    const selectGuild = (guildId: string) => {
        // a server's page opened again keeps what was typed or found in it
        if (detail()?.id !== guildId) {
            detailRead.set(undefined);
            setSearch(null);
            membersRead.set(undefined);
            setMemberQuery("");
            dropSend();
        }
        setShownId(guildId);
        setSelectedId(guildId);
    };

    // the open server follows what is announced of it: read again when it
    // changes (a rename, a member joining), closed once the bot is no longer in it
    const announced = () => {
        const id = selectedId();
        const guild = id ? guilds().find((g) => g.id === id) : undefined;
        return guild ? JSON.stringify(guild) : null;
    };
    createEffect(on(announced, (now, before) => {
        if (!before) return;
        if (now) void detailRead.reload();
        else closeServer();
    }, { defer: true }));

    // the page is gone: what it showed goes with it
    const clearServer = () => {
        setShownId(null);
        detailRead.set(undefined);
        membersRead.set(undefined);
    };

    const closeServer = () => {
        // an answer still on its way is for a page that is no longer open
        setSelectedId(null);
        setSearch(null);
        dropSend();
        // a phone's page clears once it has slid away (onClosed)
        if (!compact()) clearServer();
    };

    const searchMembers = () => {
        const guildId = selectedId();
        if (guildId) setSearch({ guildId, query: memberQuery() });
    };

    const sendTest = async () => {
        // Enter in the message field while one is on its way: the button is off then too
        if (sending()) return;
        const current = sendRead();
        setMissing("");
        const channel = textChannels().find((c) => c.id === channelId());
        if (!channel) {
            showError(t("servers.sendFailed"), t("servers.pickChannel"));
            return;
        }
        if (!content().trim()) {
            setMissing(t("servers.writeFirst"));
            return;
        }
        setSending(true);
        try {
            await service.calls.sendMessage({
                bot: bot(),
                channel: channel.id,
                content: content().trim(),
            });
            if (current()) showToast({ variant: "success", title: t("servers.sent"), message: t("servers.postedTo", { channel: channel.name }) });
        } catch (err) {
            if (current()) showError(t("servers.sendFailed"), err);
        } finally {
            if (current()) setSending(false);
        }
    };

    // channels by category, each category's in Discord's order; the rows are
    // the store's own channels, so a reload keeps them in place
    const channelsIn = (parentId: string | null) =>
        (detail()?.channels ?? []).filter((c) => c.kind !== "category" && c.parentId === parentId);
    const categories = () =>
        (detail()?.channels ?? []).filter((c) => c.kind === "category" && channelsIn(c.id).length > 0);
    const uncategorized = () => {
        const all = detail()?.channels ?? [];
        const categoryIds = new Set(all.filter((c) => c.kind === "category").map((c) => c.id));
        return all.filter((c) => c.kind !== "category" && (c.parentId === null || !categoryIds.has(c.parentId)));
    };

    // the warnings both pages show above what they list
    const status = (): JSX.Element => (
        <>
            <Show when={!connected()}>
                <PaperQuote variant="warning" icon="cloud_off" title={props.bot().connecting ? t("servers.botConnecting") : t("servers.botOffline")}>
                    {t("servers.appearWhenConnected")}
                </PaperQuote>
            </Show>
        </>
    );

    const channelSection = (title: string, channels: () => GuildChannel[]): JSX.Element => (
        <>
            <PaperListLabel as="h3">{title}</PaperListLabel>
            <For each={channels()}>
                {(channel) => (
                    <PaperListItem value={channel.id} icon={CHANNEL_KIND_ICONS[channel.kind]} description={channelKindLabel(channel.kind)}>
                        {channel.name}
                    </PaperListItem>
                )}
            </For>
        </>
    );

    const server = (): JSX.Element => (
        <>
            <PaperPageHeader
                icon="dns"
                // a server's page is titled by the server, once: its card doesn't say the name again
                title={serverName()}
            >
                {/* on a phone the page's bar goes back to the list, and so does the app's */}
                <Show when={!compact() && !hostBars()}>
                    <PaperButton variant="text" onClick={closeServer}>
                        <PaperIcon>arrow_back</PaperIcon>
                        {t("servers.allServers")}
                    </PaperButton>
                </Show>
                <PaperButton disabled={detailRead.loading()} onClick={() => void detailRead.reload()}>
                    <PaperIcon>refresh</PaperIcon>
                    {t("servers.refresh")}
                </PaperButton>
            </PaperPageHeader>

            {status()}

            {/* above what was read before, or in its place when nothing was */}
            <Show when={detailRead.error()}>
                {(err) => (
                    <PaperError
                        fill={!detail()}
                        title={t("servers.loadFailed")}
                        error={err()}
                        action={{ label: t("common.tryAgain"), disabled: detailRead.loading(), onClick: () => void detailRead.reload() }}
                    />
                )}
            </Show>

            <Show when={detailRead.loading() && !detail() && !detailRead.error()}>
                <PaperCard>
                    <PaperFlex padding="double" center>
                        <PaperText preset="hint">
                            {t("servers.loadingServer")}
                        </PaperText>
                    </PaperFlex>
                </PaperCard>
            </Show>

            <Show when={detail()}>
                {(guild) => (
                    <>
                        <PaperCard>
                            <PaperFlex direction="row" padding="full" gap="full" align="center">
                                <PictureAvatar url={guild().icon} computer={props.bot().computer} fallbackIcon="dns" size="xlarge" />

                                <PaperFlex direction="column" gap="half" flex minWidth={0}>
                                    <PaperFlex direction="row" gap="half" align="center" wrap>
                                        <PaperText preset="hint" family="code">
                                            {guild().id}
                                        </PaperText>
                                        <PaperCopyButton text={guild().id} title={t("servers.copyId")} />
                                    </PaperFlex>
                                    <PaperFlex direction="row" gap="half" wrap>
                                        <PaperBadge>
                                            {t("servers.members", { count: guild().memberCount })}
                                        </PaperBadge>
                                        <PaperBadge>
                                            {t("servers.channels", { count: guild().channels.length })}
                                        </PaperBadge>
                                        <PaperBadge>
                                            {t("servers.roles", { count: guild().roles.length })}
                                        </PaperBadge>
                                        <PaperBadge>
                                            {t("servers.created", { date: formatCreated(guild().createdAt) })}
                                        </PaperBadge>
                                    </PaperFlex>
                                </PaperFlex>
                            </PaperFlex>
                        </PaperCard>

                        <PaperCard>
                            <PaperFlex direction="column" gap="half" padding="full">
                                <PaperText preset="heading">
                                    {t("servers.channelsHeading")}
                                </PaperText>
                                <PaperList selectable={false} standalone scrollable={false}>
                                    <For each={categories()}>
                                        {(category) => channelSection(category.name, () => channelsIn(category.id))}
                                    </For>
                                    <Show when={uncategorized().length > 0}>
                                        {channelSection(t("servers.noCategory"), uncategorized)}
                                    </Show>
                                </PaperList>
                            </PaperFlex>
                        </PaperCard>

                        <PaperCard>
                            <PaperFlex direction="column" gap="half" padding="full">
                                <PaperText preset="heading">
                                    {t("servers.rolesHeading")}
                                </PaperText>
                                <PaperList selectable={false} standalone scrollable={false}>
                                    <For each={guild().roles}>
                                        {(role) => (
                                            <PaperListItem
                                                value={role.id}
                                                icon={<PaperSwatch color={roleColor(role.color)} />}
                                                actions={
                                                    <Show when={role.managed}>
                                                        <PaperBadge variant="primary">{t("servers.managed")}</PaperBadge>
                                                    </Show>
                                                }
                                            >
                                                {role.name}
                                            </PaperListItem>
                                        )}
                                    </For>
                                </PaperList>
                            </PaperFlex>
                        </PaperCard>

                        <PaperCard>
                            <PaperFlex direction="column" gap="half" padding="full">
                                <PaperText preset="heading">
                                    {t("servers.membersHeading")}
                                </PaperText>
                                <PaperFlex direction="row" gap="half" align="center">
                                    <PaperFlex flex minWidth={0}>
                                        <PaperInput
                                            fullWidth
                                            icon="search"
                                            placeholder={t("servers.memberPlaceholder")}
                                            value={memberQuery()}
                                            onInput={(e) =>
                                                setMemberQuery(e.currentTarget.value)
                                            }
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") searchMembers();
                                            }}
                                        />
                                    </PaperFlex>
                                    <PaperButton
                                        disabled={membersRead.loading()}
                                        onClick={searchMembers}>
                                        <PaperIcon>search</PaperIcon>
                                        {membersRead.loading() ? t("servers.searching") : t("servers.search")}
                                    </PaperButton>
                                </PaperFlex>

                                <Show when={search() && membersRead.error()}>
                                    {(err) => (
                                        <PaperError
                                            title={t("servers.searchFailed")}
                                            error={err()}
                                            action={{ label: t("common.tryAgain"), disabled: membersRead.loading(), onClick: () => void membersRead.reload() }}
                                        />
                                    )}
                                </Show>
                                <Show when={members()}>
                                    <Show
                                        when={members()!.length > 0}
                                        fallback={
                                            <PaperText preset="hint">
                                                {t("servers.noMembers")}
                                            </PaperText>
                                        }
                                    >
                                        <PaperList selectable={false} standalone scrollable={false}>
                                            <For each={members()}>
                                                {(member) => (
                                                    <PaperListItem
                                                        value={member.id}
                                                        icon={<PictureAvatar url={member.avatar} computer={props.bot().computer} size="medium" fallbackIcon="person" />}
                                                        description={t("servers.memberLine", { username: member.username, joined: formatJoined(member.joinedAt) })}
                                                        actions={
                                                            <Show when={member.bot}>
                                                                <PaperBadge variant="primary">{t("servers.bot")}</PaperBadge>
                                                            </Show>
                                                        }
                                                    >
                                                        {member.displayName}
                                                    </PaperListItem>
                                                )}
                                            </For>
                                        </PaperList>
                                    </Show>
                                </Show>
                            </PaperFlex>
                        </PaperCard>

                        <Show when={textChannels().length > 0}>
                            <PaperCard>
                                <PaperFlex direction="column" gap="half" padding="full">
                                    <PaperText preset="heading">
                                        {t("servers.sendHeading")}
                                    </PaperText>
                                    <PaperSelectMenu
                                        name="testChannel"
                                        fullWidth
                                        value={channelId()}
                                        onValueChange={(val) => setPickedChannel(String(val))}
                                    >
                                        <For each={textChannels()}>
                                            {(channel) => (
                                                <PaperSelectMenuItem
                                                    value={channel.id}
                                                    icon={CHANNEL_KIND_ICONS[channel.kind]}
                                                >
                                                    #{channel.name}
                                                </PaperSelectMenuItem>
                                            )}
                                        </For>
                                    </PaperSelectMenu>
                                    <PaperFlex direction="row" gap="half" align="start">
                                        <PaperFlex flex minWidth={0}>
                                            <PaperInput
                                                fullWidth
                                                placeholder={t("servers.messagePlaceholder")}
                                                value={content()}
                                                error={missing() || undefined}
                                                onInput={(e) => {
                                                    setMissing("");
                                                    setContent(e.currentTarget.value);
                                                }}
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter") void sendTest();
                                                }}
                                            />
                                        </PaperFlex>
                                        <PaperButton
                                            variant="success"
                                            disabled={sending()}
                                            onClick={() => void sendTest()}>
                                            <PaperIcon>send</PaperIcon>
                                            {sending() ? t("servers.sending") : t("servers.send")}
                                        </PaperButton>
                                    </PaperFlex>
                                </PaperFlex>
                            </PaperCard>
                        </Show>
                    </>
                )}
            </Show>
        </>
    );

    return (
        <>
            {/* on a phone the list stays under the server's page, as it was left */}
            <Show when={compact() || !selectedId()}>
                <PaperPageHeader icon="dns" title={t("servers.title")} subtitle={t("servers.servers", { count: guilds().length })} />

                {status()}

                <Show
                    when={guilds().length > 0}
                    fallback={
                        <Show when={connected()}>
                            <PaperCard>
                                <PaperEmptyState
                                    icon="dns"
                                    title={t("servers.empty.title")}
                                    description={t("servers.empty.description")}
                                />
                            </PaperCard>
                        </Show>
                    }
                >
                    <PaperMediaCardGroup>
                        <For each={guilds()}>
                            {(guild) => (
                                <PaperMediaCard
                                    icon={pictureIcon(guild.icon, "dns", props.bot().computer)}
                                    title={guild.name}
                                    subtitle={t("servers.members", { count: guild.memberCount })}
                                    description={t("servers.channelsAndRoles", { channels: t("servers.channels", { count: guild.channelCount }), roles: t("servers.roles", { count: guild.roleCount }) })}
                                    onClick={() => selectGuild(guild.id)}
                                />
                            )}
                        </For>
                    </PaperMediaCardGroup>
                </Show>
            </Show>
            <PaperSlidePage
                enabled={compact()}
                position="fixed"
                open={selectedId() !== null}
                title={serverName()}
                icon={<PictureAvatar size="small" url={detail()?.icon} computer={props.bot().computer} fallbackIcon="dns" />}
                onBack={closeServer}
                onClosed={clearServer}
            >
                <Show when={shownId()}>
                    <Show when={compact()} fallback={server()}>
                        <PaperFlex direction="column" scrollable="y" fullHeight>
                            <PaperPage>{server()}</PaperPage>
                        </PaperFlex>
                    </Show>
                </Show>
            </PaperSlidePage>
        </>
    );
}

