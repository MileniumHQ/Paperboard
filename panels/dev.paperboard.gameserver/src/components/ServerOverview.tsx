import { createEffect, createMemo, createSignal, For, Index, on, Show, type JSX } from "solid-js";
import {
    PaperFlex,
    PaperText,
    PaperButton,
    PaperIcon,
    PaperConsole,
    PaperEmptyState,
    PaperCopyButton,
    PaperCard,
    PaperBadge,
    PaperEffect,
    PaperGrid,
    PaperQuote,
    PaperStatTile,
    PaperModal,
    PaperLink,
    createAction,
    showError,
} from "@mileniumhq/paperui";
import { getStatusBadge, useServer } from "../lib/server";
import ServerIssueModal from "./ServerIssueModal";
import RecoveryNotice from "./RecoveryNotice";
import { errorMessage } from "../lib/failure";
import type { Control } from "../games/types";
import type { OverviewStats } from "./overviewStats";
import { joinPort, portMoveText, portSpan } from "../core/portNames";
import { gameFor } from "../games";
import type { ServerCalls } from "../lib/api";

/** What a game's Overview says under the address, beside the button that edits it. */
export function EditableDetail(props: { edit: string; onEdit(): void; children: JSX.Element }) {
    return (
        <PaperFlex direction="row" gap="half" align="center">
            {props.children}
            <PaperButton size="tiny" icon onClick={props.onEdit} title={props.edit} aria-label={props.edit}>
                edit
            </PaperButton>
        </PaperFlex>
    );
}

/**
 * Every game's Overview: the address card, the power controls, Save,
 * a running server's four readouts and the console. A game fills in its own
 * avatar, the line under the address, its readouts, extra buttons for a
 * running server and its notices.
 *
 * The console takes what height is left, and never less than a height of
 * its own: a short window or a phone has too little left under the rest,
 * so there the rest scrolls above it, and the console and its command line
 * stay in view.
 */
export default function ServerOverview(props: {
    avatar: JSX.Element;
    /** a line under the address; without one the address centers beside the avatar */
    detail?: JSX.Element;
    /** the software badge beside the version, such as "Paper" or "Vanilla" */
    software: string;
    /** a running server's readouts: one row of four equal tiles, or two rows of two where four don't fit */
    stats?: OverviewStats;
    /** buttons after Restart while the server is online */
    actions?: JSX.Element;
    /** notices between the controls and the console */
    children?: JSX.Element;
    /** what the console line does; console commands when left out */
    control?: Control;
    /** false for a game that keeps no world, which has no Save */
    world?: boolean;
}) {
    const { calls, summary, serverStatus, serverEntries, onlinePlayers, localIp, serverPort, portMoves, serverVersion, initFailure, loadServerConfig, startServer, stopServer, restartServer } = useServer();
    // loading the config also reads the server's state; a server that isn't
    // set up has none to load (RecoveryNotice says why), and loads it once it is
    createEffect(
        on(
            () => initFailure() === null,
            (ready) => {
                if (ready) void loadServerConfig();
            },
        ),
    );

    const saving = createAction({ message: errorMessage });
    // resolves once the game confirms it wrote its world to disk
    const save = () => saving.run("Couldn't save the world", () => calls.saveWorld());
    const control = () => props.control?.kind ?? "stdin";
    // a line typed that didn't go out says why, once
    const runCommand = (line: string) => {
        const broadcast = control() === "broadcast";
        const sent = broadcast ? calls.sayChat({ message: line }) : calls.runCommand({ command: line });
        sent.catch((err) => showError(broadcast ? "Couldn't send the message" : "Couldn't run the command", errorMessage(err)));
    };

    // a game whose maker requires an agreement starts once it's accepted: the
    // first Start asks for it, and accepting it starts the server
    const [eula, setEula] = createSignal<NonNullable<Awaited<ReturnType<ServerCalls["readEula"]>>> | null>(null);
    // the last one asked stays on the modal while it closes, so it animates out instead of emptying
    const shownEula = createMemo<ReturnType<typeof eula>>((prev) => eula() ?? prev, null);
    const checking = createAction({ message: errorMessage });
    const accepting = createAction({ message: errorMessage });
    const start = () => {
        if (!gameFor(summary().game).eula) return startServer();
        void checking.run("Couldn't start the server", async () => {
            const view = await calls.readEula();
            if (view && !view.accepted) setEula(view);
            else startServer();
        });
    };
    const acceptAndStart = () =>
        void accepting.run("Couldn't accept the agreement", async () => {
            await calls.acceptEula();
            setEula(null);
            startServer();
        });

    // stopping disconnects whoever is playing, so with anyone on it asks first
    const [askStop, setAskStop] = createSignal(false);
    const playing = () => onlinePlayers().length;
    const stop = () => (playing() > 0 ? setAskStop(true) : stopServer());
    // the question of stopping it, or of the agreement to start it, says nothing once that state is gone
    createEffect(on(serverStatus, () => { setAskStop(false); setEula(null); }, { defer: true }));
    // its computer can't be asked: how it was last seen isn't said to be how it is, and nothing counts on
    const away = () => summary().away;
    const badge = (): ReturnType<typeof getStatusBadge> => (away() ? { label: "Unreachable", variant: "monochrome" } : getStatusBadge(serverStatus()));
    const address = () => `${localIp()}:${joinPort({ serverPort: serverPort(), portMoves: portMoves() })}`;

    return (
        <PaperFlex direction="column" gap="full" grow minHeight={0} fullWidth>
            <PaperFlex direction="column" gap="full" minHeight={0} fullWidth overflowY="auto">
                <PaperCard shrink={false} padding="full">
                    <PaperFlex direction="row" gap="threefourths" align="center">
                        {props.avatar}
                        <PaperFlex direction="column" gap="onefourth" minWidth={0}>
                            <PaperFlex direction="row" gap="half" align="center" wrap>
                                <PaperText size={4} weight={700}>{address()}</PaperText>
                                <PaperCopyButton text={address()} title="Copy address" />
                            </PaperFlex>
                            {props.detail}
                        </PaperFlex>
                    </PaperFlex>
                </PaperCard>

                {/* both groups wrap, so a phone's controls and badges stack instead of leaving the screen */}
                <PaperFlex justify="space-between" direction="row" align="center" gap="half" wrap shrink={false}>
                    <PaperFlex gap="half" direction="row" align="center" wrap>
                        <Show when={serverStatus() === "offline"}>
                            <PaperEffect>
                                <PaperButton disabled={away()} busy={checking.busy()} onClick={start}>
                                    <PaperIcon>power</PaperIcon>
                                    Start
                                </PaperButton>
                            </PaperEffect>
                        </Show>
                        <Show when={serverStatus() !== "offline"}>
                            <PaperButton variant="danger" disabled={away()} onClick={stop} busy={serverStatus() === "stopping"}>
                                <PaperIcon>stop</PaperIcon>
                                {serverStatus() === "stopping" ? "Stopping" : "Stop"}
                            </PaperButton>
                        </Show>
                        <Show when={serverStatus() === "online"}>
                            <PaperButton variant="warning" icon title="Restart" disabled={away()} onClick={restartServer}>
                                restart_alt
                            </PaperButton>
                            <Show when={props.world !== false}>
                                <PaperButton icon title="Save" disabled={away()} busy={saving.busy()} done={saving.done()} doneLabel="Saved" onClick={() => void save()}>
                                    save
                                </PaperButton>
                            </Show>
                            {props.actions}
                        </Show>
                    </PaperFlex>
                    <PaperFlex direction="row" align="center" gap="onefourth" wrap>
                        <PaperBadge variant={badge().variant}>{badge().label}</PaperBadge>
                        <PaperBadge>{serverVersion()}</PaperBadge>
                        <PaperBadge>{props.software}</PaperBadge>
                    </PaperFlex>
                </PaperFlex>

                <Show when={!away() && serverStatus() === "online" && props.stats}>
                    {(stats) => (
                        // two pairs: side by side when all four fit, else one over the other, never three and one
                        <PaperGrid fit min="card-min">
                            <Index each={[stats().slice(0, 2), stats().slice(2)]}>
                                {(pair) => (
                                    <PaperGrid columns={2}>
                                        {/* by position: the uptime's tick makes four new readouts every second, and each tile stays */}
                                        <Index each={pair()}>
                                            {(stat) => <PaperStatTile icon={stat().icon} label={stat().label} value={stat().value} tone={stat().tone} />}
                                        </Index>
                                    </PaperGrid>
                                )}
                            </Index>
                        </PaperGrid>
                    )}
                </Show>

                <RecoveryNotice />

                {/* a taken port moved for this run alone: friends must join on the new one */}
                <For each={portMoves()}>
                    {(move) => {
                        const span = (from: number) => portSpan(move, from);
                        return (
                            <PaperQuote variant="warning" icon="swap_horiz" title={portMoveText(move, !move.primary)}>
                                {move.primary ? `Players join on ${move.to} until the server stops.` : `It uses ${span(move.to)} until the server stops.`} The next start asks for {span(move.from)} again.
                            </PaperQuote>
                        );
                    }}
                </For>

                {props.children}
            </PaperFlex>

            <PaperCard flex minHeight="field-wide" padding="full">
                <PaperConsole
                    entries={serverEntries()}
                    onCommand={runCommand}
                    showInput={control() !== "none"}
                    placeholder={(props.control && "placeholder" in props.control ? props.control.placeholder : undefined) ?? (control() === "broadcast" ? "Message" : "Command")}
                    prompt={control() === "broadcast" ? "campaign" : "chevron_right"}
                    empty={
                        <PaperEmptyState
                            icon="terminal"
                            title={serverStatus() === "offline" ? "The server is stopped" : "Nothing printed yet"}
                            description={serverStatus() === "offline" ? "Start it and what it prints shows up here." : "What the server prints shows up here."}
                        />
                    }
                />
            </PaperCard>

            <PaperModal
                open={askStop()}
                title={`Stop ${summary().name}?`}
                size="small"
                onClose={() => setAskStop(false)}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setAskStop(false)}>Cancel</PaperButton>
                        <PaperButton variant="danger" onClick={() => { setAskStop(false); stopServer(); }}>Stop</PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {playing() === 1 ? "1 player is" : `${playing()} players are`} online. Stopping the server disconnects them.
                </PaperText>
            </PaperModal>

            <PaperModal
                open={eula() !== null}
                title={shownEula()?.name}
                size="small"
                onClose={() => setEula(null)}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setEula(null)}>Cancel</PaperButton>
                        <PaperButton busy={accepting.busy()} onClick={acceptAndStart}>Accept & Start</PaperButton>
                    </>
                }
            >
                <Show when={shownEula()}>
                    {(shown) => (
                        <PaperFlex direction="column" gap="half">
                            <PaperText preset="body">
                                {shown().holder} requires accepting its agreement before the server can run.
                            </PaperText>
                            <PaperLink href={shown().url} target="_blank">Read the agreement</PaperLink>
                        </PaperFlex>
                    )}
                </Show>
            </PaperModal>

            <ServerIssueModal />
        </PaperFlex>
    );
}
