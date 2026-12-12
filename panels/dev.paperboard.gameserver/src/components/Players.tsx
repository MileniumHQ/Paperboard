import { createMemo, createSignal, For, Show } from "solid-js";
import { useServer } from "../lib/server";
import { PaperBadge, PaperButton, PaperError, PaperFlex, PaperIcon, PaperPageHeader, PaperSelectMenu, PaperSelectMenuItem, showError } from "@mileniumhq/paperui";
import { gamertagOf, isFloodgateUuid, type BedrockNaming } from "../core/bedrock";
import { errorMessage } from "../lib/failure";
import { createSaves } from "../lib/saves";
import PlayerHead from "./PlayerHead";
import PlayerRoster, { statusColor } from "./PlayerRoster";
import { createPlayers, type PlayerInfo } from "./players/state";
import { formatPlaytime, playtimeSeconds, SORT_KEYS, sortLabel, sortPlayers, type SortKey } from "./players/leaderboard";
import PlayerInspector, { canEditLists } from "./players/PlayerInspector";
import { DeleteDataDialog, ReasonActionDialog, WhitelistDialog } from "./players/PlayerDialogs";
import { t } from "../lang";

/** a Bedrock player: a Floodgate uuid, or a name with Floodgate's prefix */
function isBedrockPlayer(player: PlayerInfo, naming: BedrockNaming | null): boolean {
    return (player.uuid !== null && isFloodgateUuid(player.uuid)) || gamertagOf(player.name, naming) !== null;
}

export default function Players() {
    const { onlinePlayerNames, serverStatus } = useServer();
    const roster = createPlayers();
    const [showOnline, setShowOnline] = createSignal(true);
    const [showWhitelisted, setShowWhitelisted] = createSignal(true);
    const [showOp, setShowOp] = createSignal(true);
    const [searchQuery, setSearchQuery] = createSignal("");
    const [sortBy, setSortBy] = createSignal<SortKey>("playtime");
    const [actionModal, setActionModal] = createSignal<"kick" | "ban" | null>(null);
    const [deleteConfirmOpen, setDeleteConfirmOpen] = createSignal(false);
    const [whitelistOpen, setWhitelistOpen] = createSignal(false);

    const isPlayerOn = (name: string) => onlinePlayerNames().has(name.toLowerCase());

    // Unflagged players are always shown so offline ones don't vanish
    const visiblePlayers = createMemo(() => {
        const query = searchQuery().trim().toLowerCase();
        return roster.all().filter((player) => {
            if (query && !player.name.toLowerCase().includes(query)) return false;
            const isOn = isPlayerOn(player.name);
            if (isOn && showOnline()) return true;
            if (player.whitelisted && showWhitelisted()) return true;
            if (player.op && showOp()) return true;
            return !isOn && !player.whitelisted && !player.op;
        });
    });

    const sortedPlayers = createMemo(() => sortPlayers(visiblePlayers(), sortBy()));
    const onlineSorted = createMemo(() => sortedPlayers().filter((p) => isPlayerOn(p.name)));
    const offlineSorted = createMemo(() => sortedPlayers().filter((p) => !isPlayerOn(p.name)));
    const sections = createMemo(() => [
        { label: t("players.sectionOnline"), players: onlineSorted() },
        { label: t("players.sectionOffline"), players: offlineSorted() },
    ]);

    const onlineCount = () => roster.all().filter((p) => isPlayerOn(p.name)).length;
    const whitelistedCount = () => roster.all().filter((p) => p.whitelisted).length;
    const opCount = () => roster.all().filter((p) => p.op).length;

    // op and whitelist switches flip at once and save in the order pressed
    // (lib/saves); a refusal is quoted and the switch shows what is stored
    const saves = createSaves({
        failed: (err) => showError(t("players.permissionFailedTitle"), errorMessage(err)),
    });

    // a player with no playtime in this world has not joined it, said as the other games say it
    const rowText = (player: PlayerInfo) => {
        const seconds = playtimeSeconds(player);
        if (isPlayerOn(player.name)) return seconds === undefined ? t("players.playing") : t("players.playingFor", { playtime: formatPlaytime(seconds) });
        return seconds === undefined ? t("players.notSeenYet") : t("players.played", { playtime: formatPlaytime(seconds) });
    };

    return (
        <>
            <PaperPageHeader
                icon="group"
                title={t("players.title")}
            >
                <PaperFlex minWidth="field">
                    <PaperSelectMenu
                        name="playersSort"
                        value={sortBy()}
                        onValueChange={(val) => setSortBy(String(val) as SortKey)}
                    >
                        <For each={SORT_KEYS}>
                            {(key) => (
                                <PaperSelectMenuItem value={key}>
                                    {sortLabel(key)}
                                </PaperSelectMenuItem>
                            )}
                        </For>
                    </PaperSelectMenu>
                </PaperFlex>
                <PaperButton
                    variant="primary"
                    disabled={!canEditLists(serverStatus())}
                    onClick={() => setWhitelistOpen(true)}
                >
                    <PaperIcon>how_to_reg</PaperIcon>{t("players.whitelist")}
                </PaperButton>
            </PaperPageHeader>

            {/* what couldn't be read stands above the players read before */}
            <Show when={roster.error()}>
                {(err) => <PaperError title={t("players.loadFailedTitle")} error={err()} action={{ label: t("players.tryAgain"), disabled: roster.loading(), onClick: () => void roster.reload() }} />}
            </Show>
            <Show when={roster.statsError()}>
                {(err) => <PaperError title={t("players.statsFailedTitle")} error={err()} action={{ label: t("players.tryAgain"), disabled: roster.loading(), onClick: () => void roster.reload() }} />}
            </Show>
            <Show when={roster.onlineError()}>
                {(err) => <PaperError title={t("players.onlineFailedTitle")} error={err()} action={{ label: t("players.tryAgain"), onClick: () => void roster.askOnline() }} />}
            </Show>

            <PlayerRoster
                search={searchQuery()}
                total={roster.all().length}
                onSearch={setSearchQuery}
                filters={[
                    { label: t("players.filterOnline"), count: onlineCount(), selected: showOnline(), onToggle: () => setShowOnline((v) => !v) },
                    { label: t("players.filterWhitelisted"), count: whitelistedCount(), selected: showWhitelisted(), onToggle: () => setShowWhitelisted((v) => !v) },
                    { label: t("players.filterOp"), count: opCount(), selected: showOp(), onToggle: () => setShowOp((v) => !v) },
                ]}
                sections={sections()}
                icon={(player) => <PlayerHead name={player.name} uuid={player.uuid ?? undefined} size="medium" />}
                description={rowText}
                badges={(player) => (
                    <>
                        <Show when={player.op}>
                            <PaperBadge variant="primary">{t("players.badgeOp")}</PaperBadge>
                        </Show>
                        <Show when={player.whitelisted}>
                            <PaperBadge>{t("players.badgeWhitelisted")}</PaperBadge>
                        </Show>
                        <Show when={player.banned}>
                            <PaperBadge variant="danger">{t("players.badgeBanned")}</PaperBadge>
                        </Show>
                    </>
                )}
                status={(player) => statusColor(isPlayerOn(player.name), player.banned)}
                open={roster.openPlayer()?.name}
                onOpen={roster.setOpenName}
            >
                <PlayerInspector
                    player={roster.openPlayer()}
                    bedrock={roster.openPlayer() ? isBedrockPlayer(roster.openPlayer()!, roster.bedrock()) : false}
                    flag={(field) => {
                        // the player it was made for, even once another is open
                        const name = roster.openPlayer()!.name;
                        return saves.setting(
                            `${field}:${name}`,
                            () => roster.find(name)?.[field] ?? false,
                            (value) => roster.setFlag(name, field, value),
                        );
                    }}
                    onAction={setActionModal}
                    onDeleteRequest={() => setDeleteConfirmOpen(true)}
                    onPardon={async () => {
                        const player = roster.openPlayer();
                        if (player) await roster.setBanned(player.name, false);
                    }}
                    onKill={() => {
                        const player = roster.openPlayer();
                        if (player) void roster.kill(player.name);
                    }}
                />
            </PlayerRoster>

            <ReasonActionDialog
                open={actionModal() !== null}
                title={
                    actionModal() === "ban"
                        ? t("players.banTitle", { name: roster.openPlayer()?.name ?? t("players.playerFallback") })
                        : t("players.kickTitle", { name: roster.openPlayer()?.name ?? t("players.playerFallback") })
                }
                confirmLabel={actionModal() === "ban" ? t("players.ban") : t("players.kick")}
                onClose={() => setActionModal(null)}
                onSubmit={async (reason) => {
                    const player = roster.openPlayer();
                    if (!player) throw new Error("No player is open");
                    const done = actionModal() === "ban" ? await roster.setBanned(player.name, true, reason) : await roster.kick(player.name, reason);
                    // closed either way: a failure is quoted on the page, under it
                    setActionModal(null);
                    return done;
                }}
            />

            <DeleteDataDialog
                open={deleteConfirmOpen()}
                player={roster.openPlayer()?.name}
                onClose={() => setDeleteConfirmOpen(false)}
                onDelete={() => {
                    setDeleteConfirmOpen(false);
                    void roster.deleteOpenData();
                }}
            />

            <WhitelistDialog
                open={whitelistOpen()}
                onClose={() => setWhitelistOpen(false)}
                bedrock={roster.bedrock()}
                disabled={!canEditLists(serverStatus())}
                onAdd={roster.whitelistName}
            />
        </>
    );
}
