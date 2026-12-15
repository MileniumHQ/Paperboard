import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import {
    PaperAvatar,
    PaperBadge,
    PaperButton,
    PaperComputerNotes,
    PaperComputerSelect,
    PaperContextMenu,
    PaperContextMenuItem,
    PaperEffect,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperStagger,
    PaperModal,
    PaperPage,
    PaperPageHeader,
    PaperSeparator,
    PaperText,
    computerNotes,
    createRead,
    showError,
    type PaperComputerNotesProps,
    useContextMenuState,
} from "@mileniumhq/paperui";
import { onComputer } from "@mileniumhq/paperapi";
import { backedUpServers } from "../backedUpServers";
import { panelOn, serverOn } from "../lib/api";
import { PANEL_NAME, refOf, type PlacedServer, type ServerRef, type Servers, type ServersComputer } from "../lib/servers";
import { gameFor, games, serverSubtitle } from "../games";
import GamePicker from "./GamePicker";
import NewFromBackup from "./NewFromBackup";
import { PANEL_ID, SERVER_NAME_MAX } from "../servers";
import { errorMessage } from "../lib/failure";
import { t } from "../lang";

/** what a server's status is called in its card's badge */
function statusWord(status: "offline" | "starting" | "online" | "stopping" | "restarting"): string {
    switch (status) {
        case "offline":
            return t("serversHome.status.offline");
        case "starting":
            return t("serversHome.status.starting");
        case "online":
            return t("serversHome.status.online");
        case "stopping":
            return t("serversHome.status.stopping");
        case "restarting":
            return t("serversHome.status.restarting");
    }
}

export default function ServersHome(props: {
    servers: Servers;
    /** opens a server; on a phone its page slides in first */
    onOpen: (server: ServerRef) => void;
}) {
    const [dialog, setDialog] = createSignal<"add" | "backup" | "rename" | "remove" | null>(null);
    const [target, setTarget] = createSignal<PlacedServer | null>(null);
    const [name, setName] = createSignal("");
    // a new server starts by choosing its game, then gets its name
    const [game, setGame] = createSignal<string | null>(null);
    // the name modal keeps its title while it fades out after Back
    const [named, setNamed] = createSignal<string>(games[0].id);
    const [busy, setBusy] = createSignal(false);
    const menu = useContextMenuState("below-right");
    const several = () => props.servers.computers().length > 1;
    const list = props.servers.all;
    const connected = () => props.servers.computers().filter((computer) => computer.status === "connected" && !computer.state?.serversError);
    // a server whose computer is away can be made again from a backup that another computer reaches
    const reached = createRead(
        async (computer: string) => backedUpServers(await onComputer(computer).backups.everywhere(PANEL_ID)).map((server) => server.key),
        { source: () => list().some((server) => server.away) && connected()[0]?.id, message: errorMessage },
    );
    // it is only a hint: what couldn't be read is said where a backup is chosen
    const restorable = (server: PlacedServer) => server.away && (reached.value() ?? []).includes(server.key);
    // shown as last seen: nothing is asked of it until its computer says it is so
    const held = (server: PlacedServer) => server.away || server.unconfirmed;
    // the one From a Backup opens on
    const [restoring, setRestoring] = createSignal<string | null>(null);
    const fromBackup = (server: string | null) => {
        setRestoring(server);
        setDialog("backup");
    };
    // the computer the new server runs on: this one or the first that answers as its dialog
    // opens, or the chosen one. One that goes away meanwhile isn't swapped for another.
    const [chosen, setChosen] = createSignal<string | null>(null);
    const runsOn = createMemo(() => connected().find((computer) => computer.id === chosen())?.id);
    const unlisted = (): PaperComputerNotesProps<ServersComputer> => ({
        computers: props.servers.computers(),
        panel: PANEL_NAME,
        what: t("serversHome.what"),
        problem: (computer) => computer.state?.serversError,
        listed: (computer) => Boolean(computer.state?.servers.length),
    });
    // a computer that hasn't answered yet may have some
    const asking = () => props.servers.computers().some((computer) => computer.status === "connecting" && !computer.error && !computer.state);
    // there are none: every computer that may have some said so. One whose list couldn't be read or
    // that can't be reached (its note says which) may have some, so this isn't said over it
    const empty = () => list().length === 0 && !asking() && connected().length > 0 && computerNotes(unlisted()).length === 0;
    const ask = (kind: "add" | "rename" | "remove") => {
        menu.close();
        setName(kind === "rename" ? target()!.name : "");
        setGame(null);
        setChosen((connected().find((computer) => computer.isThis) ?? connected()[0])?.id ?? null);
        setDialog(kind);
    };
    // a dialog about a server that is gone (removed in another window, its computer unpaired) goes with it
    const orphaned = () => (dialog() === "rename" || dialog() === "remove") && !busy() && !props.servers.find(refOf(target()!));
    createEffect(on(orphaned, (gone) => gone && setDialog(null)));
    const choosingGame = () => dialog() === "add" && game() === null;
    const submit = async () => {
        if (busy()) return;
        setBusy(true);
        const kind = dialog();
        try {
            if (kind === "add") {
                const picked = game();
                if (picked === null) throw new Error(t("serversHome.chooseGameFirst"));
                const computer = runsOn();
                if (computer === undefined) throw new Error(t("serversHome.noComputer"));
                const panel = panelOn(computer);
                const added = await panel.calls.addServer({ name: name(), game: picked });
                // asked for once: it is this one that is let go of
                const { state } = panel;
                try {
                    // in the list before its page opens
                    await state.refresh();
                } catch (err) {
                    // it's there: the dialog doesn't offer to add it again
                    setDialog(null);
                    setBusy(false);
                    showError(t("serversHome.addedNotOpenedTitle"), errorMessage(err));
                    return;
                } finally {
                    state.dispose();
                }
                setDialog(null);
                setBusy(false);
                props.onOpen({ server: added.id, computer });
                return;
            }
            const server = serverOn(target()!.computer, target()!.id).calls;
            if (kind === "rename") await server.renameServer({ name: name() });
            else await server.removeServer();
            setDialog(null);
            setBusy(false);
        } catch (err) {
            showError(kind === "add" ? t("serversHome.addFailedTitle") : kind === "remove" ? t("serversHome.removeFailedTitle") : t("serversHome.renameFailedTitle"), errorMessage(err));
            setBusy(false);
        }
    };
    const newServer = () => (
        <PaperEffect variant="success">
            <PaperButton variant="success" disabled={connected().length === 0} onClick={() => ask("add")}>
                <PaperIcon>add</PaperIcon>
                {t("serversHome.newServer")}
            </PaperButton>
        </PaperEffect>
    );

    return (
        <PaperFlex fullWidth fullHeight overflowY="auto">
            <PaperPage width="wide">
                <PaperPageHeader icon="dns" title={t("serversHome.title")}>
                    {/* an empty page offers this in its empty state instead, once it is known to be empty */}
                    <Show when={list().length > 0 || (!asking() && !empty())}>{newServer()}</Show>
                </PaperPageHeader>
                <PaperComputerNotes {...unlisted()} />
                <Show
                    when={list().length}
                    fallback={
                        <Show when={empty()}>
                            <PaperEmptyState
                                icon="dns"
                                title={t("serversHome.emptyTitle")}
                                description={t("serversHome.emptyDescription")}
                            >
                                {newServer()}
                            </PaperEmptyState>
                        </Show>
                    }
                >
                    <PaperStagger as={PaperMediaCardGroup} minCardWidth="card-min" delay={80}>
                        <For each={list()}>
                            {(server) => (
                                <PaperMediaCard
                                    effect={false}
                                    banner={gameFor(server.game).art.banner}
                                    bannerAlt={t("serversHome.bannerAlt", { game: gameFor(server.game).name })}
                                    icon={<PaperAvatar size="large" shape="square" src={server.icon ?? gameFor(server.game).art.icon} alt="" fallbackIcon={gameFor(server.game).icon} />}
                                    // with one computer, nothing says which one anything is on
                                    overline={several() ? server.computerName : undefined}
                                    overlineIcon={<PaperIcon symbol={server.computerIcon} />}
                                    subtitle={serverSubtitle(gameFor(server.game), { software: server.state.serverSoftware, version: server.state.serverVersion })}
                                    description={
                                        (restorable(server) ? t("serversHome.backupsCanBringBack") : undefined) ??
                                        server.state.initFailure ??
                                        server.state.recoveryBlock ??
                                        (!server.configured ? t("serversHome.finishSetup") : undefined)
                                    }
                                    // as it was last seen: nothing can be asked of it until its computer is back
                                    disabled={held(server) && !restorable(server)}
                                    interactive={!held(server)}
                                    title={server.name}
                                    badge={
                                        <Show when={!held(server)} fallback={<PaperBadge>{server.away ? t("serversHome.unreachable") : t("serversHome.connecting")}</PaperBadge>}>
                                            <PaperBadge
                                                variant={
                                                    server.state.initFailure ?? server.state.recoveryBlock
                                                        ? "danger"
                                                        : server.state.serverStatus === "online"
                                                          ? "success"
                                                          : "monochrome"
                                                }
                                            >
                                                {server.state.initFailure ?? server.state.recoveryBlock
                                                    ? t("serversHome.error")
                                                    : statusWord(server.state.serverStatus)}
                                            </PaperBadge>
                                        </Show>
                                    }
                                    onClick={() => { if (!held(server)) props.onOpen(refOf(server)); }}
                                    footerLeft={restorable(server) ? (
                                        <PaperButton size="small" onClick={() => fromBackup(server.key)}>
                                            <PaperIcon>settings_backup_restore</PaperIcon>
                                            {t("serversHome.restore")}
                                        </PaperButton>
                                    ) : (
                                        <Show when={!held(server) && server.configured && server.state.serverPort}>
                                            {(port) => (
                                                <PaperText size={2} color="text-subtle">
                                                    {server.state.serverStatus === "online"
                                                        ? t("serversHome.portOnline", {
                                                              port: String(port()),
                                                              players:
                                                                  server.state.maxPlayers === null
                                                                      ? t("serversHome.players", { count: server.state.playerCount })
                                                                      : t("serversHome.playersOfMax", { count: server.state.playerCount, max: server.state.maxPlayers }),
                                                          })
                                                        : t("serversHome.port", { port: String(port()) })}
                                                </PaperText>
                                            )}
                                        </Show>
                                    )}
                                    footerRight={
                                        <PaperButton
                                            icon
                                            variant="text"
                                            title={t("serversHome.more")}
                                            aria-label={t("serversHome.moreFor", { name: server.name })}
                                            disabled={held(server)}
                                            onClick={(e) => {
                                                setTarget(server);
                                                menu.openBelow(e, { align: "right" });
                                            }}
                                        >
                                            <PaperIcon>more_vert</PaperIcon>
                                        </PaperButton>
                                    }
                                />
                            )}
                        </For>
                    </PaperStagger>
                </Show>
            </PaperPage>
            <PaperContextMenu
                open={menu.isOpen()}
                target={menu.target()}
                placement={menu.placement()}
                onClose={menu.close}
            >
                <PaperContextMenuItem icon="open_in_new" disabled={!target() || held(target()!)} onClick={() => props.onOpen(refOf(target()!))}>
                    {t("serversHome.open")}
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="edit" disabled={!target() || held(target()!)} onClick={() => ask("rename")}>
                    {t("serversHome.rename")}
                </PaperContextMenuItem>
                <PaperSeparator role="separator" />
                <PaperContextMenuItem icon="delete" danger disabled={!target() || held(target()!)} onClick={() => ask("remove")}>
                    {t("common.remove")}
                </PaperContextMenuItem>
            </PaperContextMenu>
            <PaperModal
                open={dialog() === "add"}
                onClose={() => {
                    if (!busy()) setDialog(null);
                }}
                size="full"
                title={t("serversHome.chooseGame")}
                footer={
                    <PaperButton variant="text" onClick={() => fromBackup(null)}>
                        <PaperIcon>settings_backup_restore</PaperIcon>
                        {t("serversHome.fromBackup")}
                    </PaperButton>
                }
            >
                <GamePicker
                    games={games}
                    onPick={(id) => {
                        setName("");
                        setNamed(id);
                        setGame(id);
                    }}
                />
            </PaperModal>
            <NewFromBackup
                open={dialog() === "backup"}
                server={restoring()}
                servers={props.servers}
                onClose={() => setDialog(null)}
                onOpen={props.onOpen}
            />
            {/* opens over the picker; Back returns to it */}
            <PaperModal
                open={dialog() !== null && dialog() !== "backup" && !choosingGame()}
                onClose={() => {
                    if (busy()) return;
                    if (dialog() === "add") setGame(null);
                    else setDialog(null);
                }}
                title={
                    dialog() === "add"
                        ? t("serversHome.newGameServer", { game: gameFor(named()).name })
                        : dialog() === "rename"
                          ? t("serversHome.renameTitle")
                          : t("serversHome.removeTitle", { name: target()?.name ?? t("serversHome.removeFallback") })
                }
                footer={
                    <>
                        <Show when={dialog() !== "add"}>
                            <PaperButton variant="text" disabled={busy()} onClick={() => setDialog(null)}>
                                {t("common.cancel")}
                            </PaperButton>
                        </Show>
                        <PaperButton
                            disabled={busy() || (dialog() !== "remove" && !name().trim()) || (dialog() === "add" && runsOn() === undefined)}
                            onClick={() => void submit()}
                        >
                            {dialog() === "add"
                                ? t("serversHome.continueToSetup")
                                : dialog() === "remove"
                                  ? t("serversHome.removeServer")
                                  : t("serversHome.saveName")}
                        </PaperButton>
                    </>
                }
            >
                <Show
                    when={dialog() !== "remove"}
                    fallback={
                        <PaperText>
                            {t("serversHome.removeBody")}
                        </PaperText>
                    }
                >
                    <PaperInput
                        fullWidth
                        autofocus
                        label={t("serversHome.serverName")}
                        maxLength={SERVER_NAME_MAX}
                        value={name()}
                        onInput={(e) => setName(e.currentTarget.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && name().trim() && !busy() && (dialog() !== "add" || runsOn() !== undefined)) void submit();
                        }}
                    />
                    <Show when={dialog() === "add"}>
                        <PaperComputerSelect fullWidth label={t("serversHome.runsOn")} disabled={busy()} computers={props.servers.computers()} value={chosen() ?? undefined} onValueChange={setChosen} />
                    </Show>
                </Show>
            </PaperModal>
        </PaperFlex>
    );
}
