// Home widget: one saved command with a Run button and how it last exited.
// The service owns the command, the run and its outcome; the widget asks it
// to run and shows the exit the daemon reported, never one it expected.
import { render } from "solid-js/web";
import { createSignal, onCleanup, Show, Switch, Match } from "solid-js";
import {
    PaperButton,
    PaperIcon,
    PaperProvider,
    PaperWidget,
    PaperWidgetMessage,
    PaperWidgetStat,
    createRead,
    type PaperRole,
} from "@mileniumhq/paperui";
import { defineWidgets, serviceClient, type WidgetContext, errorMessage } from "@mileniumhq/paperapi";
import "@mileniumhq/paperui/style.css";
import "./widget.css";
import { terminalContract, type CommandRun } from "./lib/contract";
import { describeRun, runErrorStands, type RunTone } from "./lib/runStatus";
import { createAgoClock } from "./lib/clock";
import { t } from "./lang";

const TONE_ROLE: Record<RunTone, PaperRole | undefined> = {
    idle: undefined,
    running: undefined,
    success: "success",
    danger: "danger",
    warning: "warning",
};

function PinnedCommand(props: { widget: WidgetContext }) {
    const commandId = () => props.widget.options.command ?? "";
    // each widget mirrors the service's state for as long as it is shown
    const terminal = serviceClient(terminalContract);
    const [runError, setRunError] = createSignal("");
    const [starting, setStarting] = createSignal(false);
    const [visible, setVisible] = createSignal(props.widget.visible());
    // "2m ago" moves only while someone can see it
    const now = createAgoClock(visible);
    const offVisible = props.widget.onVisibilityChange(setVisible);

    // the run a failed press started from; its error stands while that run does
    let pressedFrom: CommandRun | undefined;
    // reconciled, so a push that changes nothing here (a shell's folder)
    // notifies nothing; a push joins a read still out, being newer than it
    const read = createRead(() => terminal.state.refresh(), {
        follow: (land) =>
            terminal.state.subscribe((full, patch) => {
                land((prev) => prev && { ...prev, ...patch });
                if (runError() && !runErrorStands(pressedFrom, full.commandRuns[commandId()])) setRunError("");
            }),
    });
    const state = () => read.value();

    onCleanup(() => {
        offVisible();
        terminal.state.dispose();
    });

    const command = () => state()?.savedCommands.find((c) => c.id === commandId());
    const run = () => state()?.commandRuns[commandId()];
    const status = () => describeRun(run(), now());
    const running = () => run()?.state === "running";

    const start = async () => {
        setRunError("");
        pressedFrom = run();
        setStarting(true);
        try {
            // accepted only: the exit arrives through the service's state
            await terminal.calls.runSavedCommand({ id: commandId() });
        } catch (err) {
            setRunError(errorMessage(err));
        } finally {
            setStarting(false);
        }
    };

    // every state that isn't the command itself: same header, a message in the body
    const notice = (title: string, description: string, tone: PaperRole | undefined, action?: () => void, actionLabel?: string) => (
        <PaperWidget title={t("widget.title")} icon="terminal">
            {/* the tile has room for a title and one action; the reason is the tooltip */}
            <PaperWidgetMessage title={title} tone={tone} hint={description}>
                {action ? (
                    <PaperButton size="tiny" onClick={action}>
                        {actionLabel}
                    </PaperButton>
                ) : undefined}
            </PaperWidgetMessage>
        </PaperWidget>
    );

    return (
        <Switch>
            {/* unavailable is not "no such command"; Retry shows the read going out */}
            <Match when={!read.loading() && read.error()}>
                {(why) => notice(t("widget.notAnswering"), why(), "danger", () => void read.reload(), t("widget.retry"))}
            </Match>
            <Match when={!state()}>{notice(t("widget.loading"), "", undefined)}</Match>
            <Match when={state()?.savedCommandsError}>
                {(why) => notice(t("widget.unreadable"), why(), "danger", () => props.widget.openPanel(), t("widget.open"))}
            </Match>
            <Match when={!command()}>
                {notice(t("widget.removed"), t("widget.removedDescription"), "warning", () => props.widget.openPanel(), t("widget.open"))}
            </Match>
            <Match when={command()}>
                {(saved) => (
                    <PaperWidget
                        title={saved().label}
                        icon="terminal"
                        // a 2x1 tile is too short for a footer row: Run is the header's one action
                        action={
                            <PaperButton
                                size="tiny"
                                icon
                                disabled={running() || starting()}
                                aria-label={t("common.runCommand", { command: saved().label })}
                                title={running() ? t("widget.running") : t("common.runCommand", { command: saved().command })}
                                onClick={() => void start()}
                            >
                                <PaperIcon>play_arrow</PaperIcon>
                            </PaperButton>
                        }
                    >
                        <Show
                            when={runError()}
                            fallback={
                                <PaperWidgetStat
                                    value={status().value}
                                    caption={status().caption}
                                    tone={TONE_ROLE[status().tone]}
                                    title={status().detail}
                                    aria-live="polite"
                                />
                            }
                        >
                            <PaperWidgetStat value={t("widget.notStarted")} caption={runError()} tone="danger" title={runError()} role="alert" />
                        </Show>
                    </PaperWidget>
                )}
            </Match>
        </Switch>
    );
}

defineWidgets({
    "pinned-command": (root, widget) =>
        render(
            () => (
                <PaperProvider fullWidth fullHeight>
                    <PinnedCommand widget={widget} />
                </PaperProvider>
            ),
            root,
        ),
});
