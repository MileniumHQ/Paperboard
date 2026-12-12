import { createMemo, createSignal, on, Show, untrack, type JSX } from "solid-js";
import {
    PaperBadge,
    PaperButton,
    PaperCopyButton,
    PaperEmptyState,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperModal,
    PaperPageHeader,
    PaperSeparator,
    PaperTable,
    PaperText,
    type PaperAvatarSize,
    keepUnchanged,
    createRead,
    showError,
} from "@mileniumhq/paperui";
import PlayerRoster, { statusColor } from "./PlayerRoster";
import { createSaves } from "../lib/saves";
import { useServer } from "../lib/server";
import { errorMessage } from "../lib/failure";
import { t } from "../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

/** What every game's roster knows about a player. */
export interface RosterPlayer {
    /** what the roster shows; two players never share one */
    name: string;
    online: boolean;
    banned: boolean;
    lastSeen?: number;
}

/**
 * A roster's loading and moderation: `read` asks the game for its roster,
 * again whenever who is online or the server's status changes, and the
 * newest answer is the one kept, each player matched by name. An action
 * that fails is a toast that names the player it failed for.
 */
export function createRosterState<R>(read: () => Promise<R>) {
    const { onlinePlayerNames, serverStatus, onChanged } = useServer();
    // joins, leaves and kicks change who is online, and a stopped server changes who can be moderated
    const roster = createRead(read, {
        source: () => [onlinePlayerNames(), serverStatus()],
        changed: onChanged,
        key: "name",
        message: errorMessage,
    });
    const reload = roster.reload;
    const [busy, setBusy] = createSignal(false);

    const fail = (title: string, err: unknown) => showError(title, errorMessage(err));
    // a player's switch, such as SourceMod admin: it flips at once and saves
    // in turn with the moderation actions; a failure is titled by its setting
    const titles = new Map<string, (value: boolean) => string>();
    const saves = createSaves({
        failed: (err, key, value) => fail(titles.get(key)!(value as boolean), err),
    });

    /**
     * Runs a moderation action, then reads the roster again; `failure` titles
     * the toast when it fails. The controls stay busy until the roster that
     * shows the action's result has landed, so none comes back showing the
     * value from before it.
     */
    const run = async (failure: string, work: () => Promise<unknown>): Promise<boolean> => {
        setBusy(true);
        try {
            await saves.run(work);
        } catch (err) {
            fail(failure, err);
            setBusy(false);
            return false;
        }
        try {
            await reload();
        } finally {
            setBusy(false);
        }
        return true;
    };

    return {
        /** the game's roster as last read; undefined until the first answer */
        roster: roster.value,
        /** why the newest read failed, until one goes through; the players read before stay */
        error: roster.error,
        /** the roster was never read, and the last read failed: the page has no players to show */
        failed: () => roster.value() === undefined && roster.error() !== null,
        reloading: roster.loading,
        reload,
        busy,
        run,
        /**
         * A switch about a player, made in the section that shows it. `key`
         * tells it from every other, `failure` titles the toast when saving
         * `value` fails, `stored` is what the roster says, and `write` saves
         * a value; the roster is read again once it lands.
         */
        setting(key: string, failure: (value: boolean) => string, stored: () => boolean, write: (value: boolean) => Promise<unknown>) {
            titles.set(key, failure);
            return saves.setting(key, stored, async (value) => {
                await write(value);
                await reload();
            });
        },
    };
}
export type RosterState = ReturnType<typeof createRosterState>;

const lastSeenText = (at: number | undefined) => (at ? t("gameRoster.lastSeenAt", { date: new Date(at).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" }) }) : t("gameRoster.notSeen"));

/** One row of a player's Details with a value to copy, in the monospace the ids and addresses use. */
export function CopyRow(props: { label: string; value: string }) {
    return (
        <tr>
            <th>{props.label}</th>
            <td>
                <PaperFlex direction="row" gap="half" align="center">
                    <PaperText family="code" size={2}>{props.value}</PaperText>
                    <PaperCopyButton text={props.value} />
                </PaperFlex>
            </td>
        </tr>
    );
}

/** What kicking and banning mean in a game. */
export interface RosterModeration<T> {
    /** left out by a game whose server can't disconnect a player short of banning them (Valheim): there is no Kick */
    kick?(player: T): Promise<unknown>;
    ban(player: T): Promise<unknown>;
    unban(player: T): Promise<unknown>;
    /** the ban dialog's words: what the ban is bound to */
    banNote: string;
    /** how soon a ban removes a player who is on, for a game that doesn't do it at once */
    removal?: string;
    /** a game that bans only through its running server says so; Ban and Unban wait for it */
    needsServer?: string;
    /** false for a player the game cannot ban, such as a bot */
    canBan?(player: T): boolean;
}

/**
 * Players for a game with no roster of its own to manage: a searchable,
 * filterable list beside the open player's identity, Kick and Ban, and
 * Details. A game merges its roster into `players` and says what its players
 * are called, what moderation means and what else to show about one.
 */
export default function GameRoster<T extends RosterPlayer>(props: {
    state: RosterState;
    players: readonly T[];
    /** what tells two players apart; their name unless the game says otherwise */
    playerId?(player: T): string;
    /** more than the name that the search matches, such as an account id */
    searchTerms?(player: T): readonly string[];
    avatar(player: T, size: PaperAvatarSize): JSX.Element;
    /** something to say above the players, such as why their pictures are missing; the list stays usable under it */
    notice?: JSX.Element;
    /** the row under an online player's name */
    playing(player: T): string;
    /** what the empty detail pane says a player shows */
    pickHint: string;
    /** badges after the status in the open player's identity; `player` is the open one as it is now */
    badges?(player: () => T): JSX.Element;
    /**
     * tags on a player's row in the list, after Banned. Built once per row, so
     * a tag that comes and goes reads what it follows inside a `Show`.
     */
    rowBadges?(player: T): JSX.Element;
    moderation: RosterModeration<T>;
    /**
     * sections between the buttons and Details, each opening with a separator.
     * They are built once per player opened, and `player` follows that player
     * as the roster updates, so a control in them stays the one pressed.
     */
    sections?(player: () => T): JSX.Element;
    /** rows of Details after Last seen; `player` is the open one as it is now */
    details(player: () => T): JSX.Element;
    /** false for a player with no Details to show, such as a bot */
    hasDetails?(player: T): boolean;
}) {
    const { serverStatus } = useServer();
    const idOf = (player: T) => props.playerId?.(player) ?? player.name;
    const [search, setSearch] = createSignal("");
    const [showOnline, setShowOnline] = createSignal(true);
    const [showBanned, setShowBanned] = createSignal(true);
    const [openId, setOpenId] = createSignal<string | undefined>();
    const [banOpen, setBanOpen] = createSignal(false);

    // each player keeps one object for as long as nothing about them
    // changes, so their row stays while the rest of the roster updates
    let known = new Map<string, T>();
    const players = createMemo(() => {
        const kept = new Map<string, T>();
        const list = props.players.map((player) => {
            const id = idOf(player);
            const previous = known.get(id);
            const same = previous ? keepUnchanged(previous, player) : player;
            kept.set(id, same);
            return same;
        });
        known = kept;
        return list;
    });
    const visible = createMemo(() => {
        const query = search().trim().toLowerCase();
        return players().filter((p) => {
            if (query && ![p.name, ...(props.searchTerms?.(p) ?? [])].some((text) => text.toLowerCase().includes(query))) return false;
            if (p.online && showOnline()) return true;
            if (p.banned && showBanned()) return true;
            return !p.online && !p.banned;
        });
    });
    const open = createMemo(() => players().find((p) => idOf(p) === openId()));
    // the open player's page is built once per player, keyed on their id
    const openedId = createMemo(() => (open() ? openId() : undefined));
    const openPlayerNamed = (name: string | undefined) => {
        const player = name === undefined ? undefined : players().find((p) => p.name === name);
        setOpenId(player && idOf(player));
    };
    const sections = createMemo(() => [
        { label: t("gameRoster.online"), players: visible().filter((p) => p.online) },
        { label: t("gameRoster.offline"), players: visible().filter((p) => !p.online) },
    ]);
    const needsServer = () => props.moderation.needsServer !== undefined && serverStatus() !== "online";
    const failure = (player: T, verb: "ban" | "kick" | "unban") => {
        switch (verb) {
            case "ban": return t("gameRoster.banFailed", { player: player.name });
            case "kick": return t("gameRoster.kickFailed", { player: player.name });
            case "unban": return t("gameRoster.unbanFailed", { player: player.name });
        }
    };

    const confirmBan = async () => {
        const player = open();
        if (player && (await props.state.run(failure(player, "ban"), () => props.moderation.ban(player)))) setBanOpen(false);
    };
    const showBanDialog = () => setBanOpen(true);
    const closeBanDialog = () => setBanOpen(false);

    return (
        <>
            <PaperPageHeader icon="group" title={t("gameRoster.title")} />
            <Show when={props.state.error()}>
                {(err) => (
                    <PaperError
                        fill={props.state.failed()}
                        title={t("gameRoster.loadFailed")}
                        error={err()}
                        action={{ label: t("gameRoster.tryAgain"), disabled: props.state.reloading(), onClick: () => void props.state.reload() }}
                    />
                )}
            </Show>
            {props.notice}
            <Show when={!props.state.failed()}>
                <PlayerRoster
                    search={search()}
                    total={players().length}
                    onSearch={setSearch}
                    filters={[
                        { label: t("gameRoster.online"), count: players().filter((p) => p.online).length, selected: showOnline(), onToggle: () => setShowOnline((v) => !v) },
                        { label: t("gameRoster.banned"), count: players().filter((p) => p.banned).length, selected: showBanned(), onToggle: () => setShowBanned((v) => !v) },
                    ]}
                    sections={sections()}
                    icon={(player) => props.avatar(player, "medium")}
                    description={(player) => (player.online ? props.playing(player) : lastSeenText(player.lastSeen))}
                    badges={(player) => (
                        <>
                            <Show when={player.banned}>
                                <PaperBadge variant="danger">{t("gameRoster.banned")}</PaperBadge>
                            </Show>
                            {props.rowBadges?.(player)}
                        </>
                    )}
                    status={(player) => statusColor(player.online, player.banned)}
                    open={open()?.name}
                    onOpen={openPlayerNamed}
                >
                    <Show
                        when={openedId()}
                        keyed
                        fallback={
                            <PaperFlex fullHeight fullWidth center padding="full">
                                <PaperEmptyState icon="group" title={t("gameRoster.select")} description={props.pickHint} />
                            </PaperFlex>
                        }
                    >
                        {(_id) => {
                            // the open player as the roster has them now
                            const player = () => open()!;
                            const lastSeen = () => {
                                const at = player().lastSeen;
                                return at ? new Date(at).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" }) : t("gameRoster.notSeen");
                            };
                            return (
                                <PaperFlex direction="column" gap="full" padding="full" scrollable="y" fullHeight>
                                    <PaperFlex direction="row" gap="full" align="center" wrap>
                                        {props.avatar(player(), "xlarge")}
                                        <PaperFlex direction="column" gap="onefourth" grow minWidth={0}>
                                            <PaperText size={7} weight={700}>{player().name}</PaperText>
                                            <PaperFlex direction="row" gap="onefourth" align="center" wrap>
                                                <PaperBadge variant={player().banned ? "danger" : player().online ? "success" : "monochrome"}>
                                                    {player().banned ? t("gameRoster.banned") : player().online ? t("gameRoster.online") : t("gameRoster.offline")}
                                                </PaperBadge>
                                                {untrack(() => props.badges?.(player))}
                                            </PaperFlex>
                                        </PaperFlex>
                                    </PaperFlex>

                                    <PaperSeparator />

                                    <PaperFlex direction="row" gap="half" wrap>
                                        <Show when={props.moderation.kick}>
                                            {(kick) => (
                                                <PaperButton
                                                    disabled={props.state.busy() || serverStatus() !== "online" || !player().online}
                                                    onClick={() => void props.state.run(failure(player(), "kick"), () => kick()(player()))}
                                                >
                                                    {t("gameRoster.kick")}
                                                </PaperButton>
                                            )}
                                        </Show>
                                        <Show when={props.moderation.canBan?.(player()) ?? true}>
                                            <Show
                                                when={!player().banned}
                                                fallback={
                                                    <PaperButton
                                                        variant="primary"
                                                        disabled={props.state.busy() || needsServer()}
                                                        onClick={() => void props.state.run(failure(player(), "unban"), () => props.moderation.unban(player()))}
                                                    >
                                                        {t("gameRoster.unban")}
                                                    </PaperButton>
                                                }
                                            >
                                                <PaperButton variant="danger" disabled={props.state.busy() || needsServer()} onClick={showBanDialog}>
                                                    <PaperIcon>block</PaperIcon>{t("gameRoster.ban")}
                                                </PaperButton>
                                            </Show>
                                        </Show>
                                    </PaperFlex>
                                    <Show when={needsServer()}>
                                        <PaperText size={2} color="text-subtle">{props.moderation.needsServer}</PaperText>
                                    </Show>

                                    {untrack(() => props.sections?.(player))}

                                    <Show when={props.hasDetails?.(player()) ?? true}>
                                        <PaperSeparator />

                                        <PaperText size={2} weight={700} color="text-subtle">{t("gameRoster.details")}</PaperText>
                                        <PaperTable>
                                            <tbody>
                                                <tr>
                                                    <th>{t("gameRoster.lastSeen")}</th>
                                                    <td>{player().online ? t("gameRoster.onlineNow") : lastSeen()}</td>
                                                </tr>
                                                {untrack(() => props.details(player))}
                                            </tbody>
                                        </PaperTable>
                                    </Show>
                                </PaperFlex>
                            );
                        }}
                    </Show>
                </PlayerRoster>
            </Show>

            <PaperModal
                open={banOpen()}
                onClose={closeBanDialog}
                title={t("gameRoster.banTitle", { player: open()?.name ?? t("gameRoster.playerFallback") })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={closeBanDialog}>{t("common.cancel")}</PaperButton>
                        <PaperButton variant="danger" disabled={props.state.busy() || needsServer()} onClick={() => void confirmBan()}>
                            {t("gameRoster.ban")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">{props.moderation.banNote} {props.moderation.removal ?? t("gameRoster.removedAtOnce")}</PaperText>
            </PaperModal>
        </>
    );
}
