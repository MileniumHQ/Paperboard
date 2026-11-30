import { createMemo, createSignal, For, Show } from "solid-js";
import {
    PaperAvatar,
    PaperBadge,
    PaperButton,
    PaperComputerSelect,
    PaperContextMenu,
    PaperContextMenuItem,
    PaperEffect,
    PaperEmptyState,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperModal,
    PaperPage,
    PaperPageHeader,
    PaperQuote,
    PaperSeparator,
    PaperText,
    keepUnchanged,
    showError,
    useContextMenuState,
} from "@mileniumhq/paperui";
import { panelOn, serverOn } from "../lib/api";
import { awayReason, refOf, type PlacedServer, type ServerRef, type Servers } from "../lib/servers";
import { gameFor, games, serverSubtitle } from "../games";
import GamePicker from "./GamePicker";
import { SERVER_NAME_MAX } from "../servers";
import { errorMessage } from "../lib/failure";
/** A computer whose servers can't be listed, and why. */
interface Note {
    id: string;
    failed: boolean;
    title: string;
    message: string;
}

export default function ServersHome(props: {
    servers: Servers;
    /** opens a server; on a phone its page slides in first */
    onOpen: (server: ServerRef) => void;
}) {
    const [dialog, setDialog] = createSignal<"add" | "rename" | "remove" | null>(null);
    const [target, setTarget] = createSignal<PlacedServer | null>(null);
    const [name, setName] = createSignal("");
    // a new server starts by choosing its game, then gets its name
    const [game, setGame] = createSignal<string | null>(null);
    // the name modal keeps its title while it fades out after Back
    const [named, setNamed] = createSignal<string>(games[0].id);
    const [busy, setBusy] = createSignal(false);
    const menu = useContextMenuState("below-right");
    // with one computer, nothing says which one anything is on
    const several = () => props.servers.computers().length > 1;
    const list = props.servers.all;
    const connected = () => props.servers.computers().filter((computer) => computer.status === "connected" && !computer.state?.serversError);
    // the computer the new server runs on: the chosen one, this one, or the first that answers
    const [chosen, setChosen] = createSignal<string | null>(null);
    const runsOn = createMemo(() => {
        const able = connected();
        return (able.find((computer) => computer.id === chosen()) ?? able.find((computer) => computer.isThis) ?? able[0])?.id;
    });
    // the computers whose servers can't be listed at all, each with why; a
    // note that says the same again keeps its place
    const notes = createMemo<Note[]>((prev) => keepUnchanged(prev, props.servers.computers().flatMap((computer): Note[] => {
        const { id, name, state, status } = computer;
        if (state?.serversError) return [{ id, failed: true, title: several() ? `Couldn't read the servers on ${name}` : "Couldn't read the servers", message: state.serversError }];
        const why = awayReason(computer);
        // those that were seen before are in the list, as they were
        if (!why || status === "missing" || state?.servers.length) return [];
        return status === "connecting"
            ? [{ id, failed: true, title: several() ? `Couldn't load the servers on ${name}` : "Couldn't load the servers", message: why.message }]
            : [{ id, failed: false, title: why.title, message: why.message }];
    })), []);
    const ask = (kind: "add" | "rename" | "remove") => {
        menu.close();
        setName(kind === "rename" ? target()!.name : "");
        setGame(null);
        setChosen(null);
        setDialog(kind);
    };
    const choosingGame = () => dialog() === "add" && game() === null;
    const submit = async () => {
        if (busy()) return;
        setBusy(true);
        const kind = dialog();
        try {
            if (kind === "add") {
                const picked = game();
                if (picked === null) throw new Error("Choose a game for the server");
                const computer = runsOn();
                if (computer === undefined) throw new Error("No computer can run the server right now");
                const panel = panelOn(computer);
                const added = await panel.calls.addServer({ name: name(), game: picked });
                // in the list before its page opens
                await panel.state.refresh();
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
            showError(kind === "add" ? "Couldn't add the server" : kind === "remove" ? "Couldn't remove the server" : "Couldn't rename the server", errorMessage(err));
            setBusy(false);
        }
    };
    const newServer = () => (
        <PaperEffect variant="success">
            <PaperButton variant="success" disabled={runsOn() === undefined} onClick={() => ask("add")}>
                <PaperIcon>add</PaperIcon>
                New server
            </PaperButton>
        </PaperEffect>
    );

    return (
        <PaperFlex fullWidth fullHeight overflowY="auto">
            <PaperPage width="wide">
                <PaperPageHeader icon="dns" title="Servers">
                    {/* an empty page offers this in its empty state instead */}
                    <Show when={list().length > 0}>{newServer()}</Show>
                </PaperPageHeader>
                <For each={notes()}>
                    {(note) => note.failed
                        ? <PaperError title={note.title} error={note.message} />
                        : <PaperQuote variant="monochrome" icon="cloud_off" title={note.title}>{note.message}</PaperQuote>}
                </For>
                <Show
                    when={list().length}
                    fallback={
                        // a list that couldn't be read is not an empty one
                        <Show when={!notes().some((note) => note.failed)}>
                            <PaperEmptyState
                                icon="dns"
                                title="No servers yet"
                                description="Choose a game, set up a server, and invite your friends."
                            >
                                {newServer()}
                            </PaperEmptyState>
                        </Show>
                    }
                >
                    <PaperMediaCardGroup minCardWidth="card-min">
                        <For each={list()}>
                            {(server) => (
                                <PaperMediaCard
                                    effect={false}
                                    banner={gameFor(server.game).art.banner}
                                    bannerAlt={`${gameFor(server.game).name} art`}
                                    icon={<PaperAvatar size="large" shape="square" src={server.icon ?? gameFor(server.game).art.icon} alt="" fallbackIcon={gameFor(server.game).icon} />}
                                    subtitle={serverSubtitle(gameFor(server.game), { software: server.state.serverSoftware, version: server.state.serverVersion })}
                                    description={
                                        server.state.initFailure ??
                                        server.state.recoveryBlock ??
                                        (!server.configured ? "Finish setup" : undefined)
                                    }
                                    // as it was last seen: nothing can be asked of it until its computer is back
                                    disabled={server.away}
                                    title={server.name}
                                    badge={
                                        <Show when={!server.away} fallback={<PaperBadge>Unreachable</PaperBadge>}>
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
                                                    ? "Error"
                                                    : server.state.serverStatus}
                                            </PaperBadge>
                                        </Show>
                                    }
                                    onClick={() => props.onOpen(refOf(server))}
                                    footerLeft={
                                        <PaperFlex direction="column" gap="onefourth" minWidth={0}>
                                            <Show when={several()}>
                                                <PaperFlex direction="row" align="center" gap="half">
                                                    <PaperIcon>computer</PaperIcon>
                                                    <PaperText size={2} truncate>{server.computerName}</PaperText>
                                                </PaperFlex>
                                            </Show>
                                            <Show when={!server.away && server.configured && server.state.serverPort}>
                                                {(port) => (
                                                    <PaperText size={2} color="text-subtle">
                                                        Port {port()}
                                                        <Show when={server.state.serverStatus === "online"}>
                                                            {` · ${server.state.playerCount}${server.state.maxPlayers === null ? "" : `/${server.state.maxPlayers}`} ${server.state.playerCount === 1 && server.state.maxPlayers === null ? "player" : "players"}`}
                                                        </Show>
                                                    </PaperText>
                                                )}
                                            </Show>
                                        </PaperFlex>
                                    }
                                    footerRight={
                                        <PaperButton
                                            icon
                                            variant="text"
                                            title="More"
                                            aria-label={`More for ${server.name}`}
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
                    </PaperMediaCardGroup>
                </Show>
            </PaperPage>
            <PaperContextMenu
                open={menu.isOpen()}
                target={menu.target()}
                placement={menu.placement()}
                onClose={menu.close}
            >
                <PaperContextMenuItem icon="open_in_new" disabled={target()?.away} onClick={() => props.onOpen(refOf(target()!))}>
                    Open
                </PaperContextMenuItem>
                <PaperContextMenuItem icon="edit" disabled={target()?.away} onClick={() => ask("rename")}>
                    Rename
                </PaperContextMenuItem>
                <PaperSeparator role="separator" />
                <PaperContextMenuItem icon="delete" danger disabled={target()?.away} onClick={() => ask("remove")}>
                    Remove
                </PaperContextMenuItem>
            </PaperContextMenu>
            <PaperModal
                open={dialog() === "add"}
                onClose={() => {
                    if (!busy()) setDialog(null);
                }}
                size="full"
                title="Choose a game"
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
            {/* opens over the picker; Back returns to it */}
            <PaperModal
                open={dialog() !== null && !choosingGame()}
                onClose={() => {
                    if (busy()) return;
                    if (dialog() === "add") setGame(null);
                    else setDialog(null);
                }}
                title={
                    dialog() === "add"
                        ? `New ${gameFor(named()).name} server`
                        : dialog() === "rename"
                          ? "Rename server"
                          : `Remove ${target()?.name ?? "server"}?`
                }
                footer={
                    <>
                        <Show when={dialog() !== "add"}>
                            <PaperButton variant="text" disabled={busy()} onClick={() => setDialog(null)}>
                                Cancel
                            </PaperButton>
                        </Show>
                        <PaperButton
                            disabled={busy() || (dialog() !== "remove" && !name().trim()) || (dialog() === "add" && runsOn() === undefined)}
                            onClick={() => void submit()}
                        >
                            {dialog() === "add"
                                ? "Continue to setup"
                                : dialog() === "remove"
                                  ? "Remove server"
                                  : "Save name"}
                        </PaperButton>
                    </>
                }
            >
                <Show
                    when={dialog() !== "remove"}
                    fallback={
                        <PaperText>
                            The server will stop and leave this list and Blocks. Its files and
                            backups will be kept.
                        </PaperText>
                    }
                >
                    <PaperInput
                        fullWidth
                        autofocus
                        label="Server name"
                        maxLength={SERVER_NAME_MAX}
                        value={name()}
                        onInput={(e) => setName(e.currentTarget.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && name().trim() && !busy() && (dialog() !== "add" || runsOn() !== undefined)) void submit();
                        }}
                    />
                    <Show when={dialog() === "add"}>
                        <PaperComputerSelect fullWidth disabled={busy()} computers={props.servers.computers()} value={runsOn()} onValueChange={setChosen} />
                    </Show>
                </Show>
            </PaperModal>
        </PaperFlex>
    );
}
