// The window a start shows while it moves Paperboard's data folder
// (main/dataDirMover.ts): what it waits for, how far the copy is, and why it
// failed.
import "@mileniumhq/paperui/style.css";
import "./shell.css";
import { render } from "solid-js/web";
import { createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { PaperButton, PaperEmptyState, PaperFlex, PaperProgress, PaperProvider, PaperText, showError } from "@mileniumhq/paperui";
import type { DataDirMoveAction, DataDirMoveState } from "../../shared/dataDirMove";

const bridge = window.dataDirMove!;
const count = new Intl.NumberFormat();
// each stage, narrowed for its <Match>
const waiting = (state: DataDirMoveState) => (state.stage === "waiting" ? state : undefined);
const moving = (state: DataDirMoveState) => (state.stage === "moving" ? state : undefined);
const failed = (state: DataDirMoveState) => (state.stage === "failed" ? state : undefined);
const moved = (state: DataDirMoveState) => (state.stage === "moved" ? state : undefined);

function DataDirMove() {
    const [state, setState] = createSignal<DataDirMoveState | null>(null);
    // the app starts again once an action is taken: nothing is pressed twice meanwhile
    const [busy, setBusy] = createSignal(false);
    onCleanup(bridge.onState(setState));
    // pushes before the page loaded went nowhere: the first one is asked for
    void bridge.state().then((first) => {
        if (first && state() === null) setState(first);
    });
    const act = (action: DataDirMoveAction) => {
        setBusy(true);
        bridge.act(action).catch((err: unknown) => {
            setBusy(false);
            showError(action === "cancel" ? "Couldn't cancel the move" : "Couldn't open Paperboard", err);
        });
    };
    return (
        <PaperProvider fullScreen>
            <PaperFlex center fullWidth fullHeight padding="double">
                <Show when={state()}>
                    {(now) => (
                        <Switch>
                            <Match when={waiting(now())}>
                                {(waiting) => (
                                    <PaperEmptyState icon="drive_file_move" title="Moving your data" description={waiting().open ? "Waiting for Paperboard to close." : "Getting ready…"}>
                                        <PaperButton variant="outline" disabled={busy()} onClick={() => act("cancel")}>Cancel</PaperButton>
                                    </PaperEmptyState>
                                )}
                            </Match>
                            <Match when={moving(now())}>
                                {(moving) => (
                                    <PaperFlex direction="column" gap="double" fullWidth>
                                        <PaperEmptyState icon="drive_file_move" title="Moving your data" />
                                        <PaperFlex direction="column" gap="half" fullWidth>
                                            <PaperProgress value={moving().total ? moving().done : undefined} max={moving().total ?? undefined} aria-label="Moving your data" />
                                            <PaperFlex center fullWidth>
                                                <PaperText preset="caption">
                                                    {moving().total === null ? "Counting files…" : `${count.format(moving().done)} of ${count.format(moving().total ?? 0)} files`}
                                                </PaperText>
                                            </PaperFlex>
                                        </PaperFlex>
                                    </PaperFlex>
                                )}
                            </Match>
                            <Match when={failed(now())}>
                                {(failed) => (
                                    <PaperEmptyState icon="error" title="Your data wasn't moved" description={failed().error}>
                                        <PaperButton disabled={busy()} onClick={() => act("open")}>Open Paperboard</PaperButton>
                                    </PaperEmptyState>
                                )}
                            </Match>
                            <Match when={moved(now())}>
                                {(moved) => (
                                    <PaperEmptyState icon="check_circle" title="Your data was moved" description={moved().note}>
                                        <PaperButton disabled={busy()} onClick={() => act("open")}>Open Paperboard</PaperButton>
                                    </PaperEmptyState>
                                )}
                            </Match>
                        </Switch>
                    )}
                </Show>
            </PaperFlex>
        </PaperProvider>
    );
}

render(() => <DataDirMove />, document.getElementById("root")!);
