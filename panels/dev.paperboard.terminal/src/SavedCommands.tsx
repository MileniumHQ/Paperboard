// Saved commands, run from the toolbar's menu and managed in a modal: add,
// run, remove. The list and every outcome are the service's; this only asks
// and shows what it answered.
import { batch, createSignal, For, Index, Show } from "solid-js";
import {
    PaperButton,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperList,
    PaperListItem,
    PaperModal,
    PaperText,
    stripAnsi,
    type PaperColor,
    PaperError,
    createAction,
    showError,
} from "@mileniumhq/paperui";
import { terminalOn } from "./client";
import type { CommandRun, SavedCommand } from "./lib/contract";
import { MAX_LABEL_LENGTH, MAX_SAVED_COMMANDS } from "./lib/savedCommands";
import { describeRun, type RunTone } from "./lib/runStatus";
import { createAgoClock } from "./lib/clock";
import { Menu, type MenuState } from "./Menus";
import { t } from "./lang";

const TONE_COLOR: Record<RunTone, PaperColor> = {
    idle: "text-subtle",
    running: "text-subtle",
    success: "success",
    danger: "danger",
    warning: "warning",
};

/** The last lines a finished run printed, as plain text: how a failure says why. */
function runOutput(run: CommandRun | undefined): string[] {
    if (!run || run.state === "running" || !run.output) return [];
    return run.output.split("\n").map(stripAnsi);
}

interface SavedCommandsProps {
    /** the computer asked for the list, which is the same on all of them */
    lister: string;
    /** the computer that runs them */
    computer: string;
    /** its name, said when there are several */
    on: string | undefined;
    /** it answers; while it doesn't, nothing can be run */
    connected: boolean;
    commands: SavedCommand[];
    runs: Record<string, CommandRun>;
    loadError: string;
}

/** The toolbar's Saved commands menu, and the modal it manages them in. */
export default function SavedCommands(props: SavedCommandsProps & { menu: MenuState }) {
    const now = createAgoClock(props.menu.isOpen);
    const [isOpen, setOpen] = createSignal(false);
    // a run started from the menu that the service refused: a toast, since the menu has closed by then
    const run = (id: string) => terminalOn(props.computer).calls.runSavedCommand({ id }).catch((err) => showError(t("savedCommands.startFailed"), err));
    return (
        <>
            <Menu state={props.menu}>
                <PaperContextMenuHeader>{props.on ? t("savedCommands.runOn", { computer: props.on }) : t("common.savedCommands")}</PaperContextMenuHeader>
                <Show when={props.loadError}>
                    <PaperContextMenuItem icon="error" disabled description={props.loadError}>
                        {t("savedCommands.unreadable")}
                    </PaperContextMenuItem>
                </Show>
                <Show when={!props.loadError && props.commands.length === 0}>
                    <PaperContextMenuItem icon="bookmarks" disabled>
                        {t("savedCommands.none")}
                    </PaperContextMenuItem>
                </Show>
                <For each={props.commands}>
                    {(cmd) => (
                        <PaperContextMenuItem
                            value={cmd.id}
                            icon="play_arrow"
                            description={cmd.command}
                            keybind={describeRun(props.runs[cmd.id], now()).value}
                            title={describeRun(props.runs[cmd.id], now()).detail}
                            disabled={!props.connected || props.runs[cmd.id]?.state === "running"}
                            onClick={() => void run(cmd.id)}
                        >
                            {cmd.label}
                        </PaperContextMenuItem>
                    )}
                </For>
                <PaperContextMenuItem value="manage-saved-commands" icon="edit" onClick={() => setOpen(true)}>
                    {t("savedCommands.manage")}
                </PaperContextMenuItem>
            </Menu>
            <SavedCommandsModal
                open={isOpen()}
                onClose={() => setOpen(false)}
                lister={props.lister}
                computer={props.computer}
                on={props.on}
                connected={props.connected}
                commands={props.commands}
                runs={props.runs}
                loadError={props.loadError}
            />
        </>
    );
}

function SavedCommandsModal(props: SavedCommandsProps & { open: boolean; onClose: () => void }) {
    const now = createAgoClock(() => props.open);
    const [label, setLabel] = createSignal("");
    const [command, setCommand] = createSignal("");
    // a row's buttons never wait on another call: the service orders them,
    // and the row's run state is what says a command is already going
    const { run } = createAction();
    // the refusal of the read again is said by the list's own error, in place of the list
    const reading = createAction({ toast: false });
    const readAgain = () => void reading.run(t("savedCommands.readFailed"), () => terminalOn(props.lister).calls.reloadSavedCommands());

    const full = () => props.commands.length >= MAX_SAVED_COMMANDS;
    // never held back by a save still on its way: the form is empty until the next one is typed, and the service saves in order
    const canSave = () => !props.loadError && !full() && command().trim() !== "";

    const save = async () => {
        if (!canSave()) return;
        const sent = { label: label(), command: command() };
        // the form empties at once, for the next one to be typed while this one saves
        batch(() => {
            setLabel("");
            setCommand("");
        });
        if (await run(t("savedCommands.saveFailed"), () => terminalOn(props.lister).calls.saveCommand(sent))) return;
        // refused: what was sent comes back, unless the next one is already being typed
        if (label() === "" && command() === "") {
            batch(() => {
                setLabel(sent.label);
                setCommand(sent.command);
            });
        }
    };

    return (
        // the form to add one is the modal's footer: it stays in view while a long list scrolls
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title={t("common.savedCommands")}
            size="medium"
            footer={
                <PaperFlex direction="column" gap="half" fullWidth>
                    <PaperInput
                        fullWidth
                        label={t("savedCommands.name")}
                        autofocus
                        maxLength={MAX_LABEL_LENGTH}
                        value={label()}
                        onInput={(e) => setLabel(e.currentTarget.value)}
                    />
                    <PaperFlex direction="row" gap="half" align="end" fullWidth>
                        <PaperInput
                            fullWidth
                            label={t("savedCommands.command")}
                            value={command()}
                            onInput={(e) => setCommand(e.currentTarget.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") void save();
                            }}
                        />
                        <PaperButton variant="primary" disabled={!canSave()} onClick={() => void save()}>
                            <PaperIcon>bookmark_add</PaperIcon> {t("common.save")}
                        </PaperButton>
                    </PaperFlex>
                    <Show when={full()}>
                        <PaperText preset="hint">
                            {t("savedCommands.full", { max: MAX_SAVED_COMMANDS })}
                        </PaperText>
                    </Show>
                </PaperFlex>
            }
        >
            <PaperFlex direction="column" gap="full" fullWidth>
                <PaperText preset="text">
                    {props.on ? t("savedCommands.introOn", { computer: props.on }) : t("savedCommands.intro")}
                </PaperText>
                <Show
                    when={props.commands.length > 0}
                    fallback={
                        <Show
                            when={!props.loadError}
                            fallback={
                                // unreadable is not empty: it says why, until a read again goes through
                                <PaperError
                                    title={t("savedCommands.readFailed")}
                                    error={reading.error()?.message ?? props.loadError}
                                    action={{ label: t("common.tryAgain"), disabled: reading.busy(), onClick: readAgain }}
                                />
                            }
                        >
                            <PaperEmptyState icon="bookmarks" title={t("savedCommands.none")} description={t("savedCommands.noneDescription")} />
                        </Show>
                    }
                >
                    <PaperList selectable={false} standalone scrollable={false}>
                        <For each={props.commands}>
                            {(saved) => {
                                const status = () => describeRun(props.runs[saved.id], now());
                                return (
                                    <PaperListItem
                                        value={saved.id}
                                        icon="terminal"
                                        description={
                                            <PaperFlex direction="column" gap="half" minWidth={0}>
                                                {/* an unnamed command is named by its command: said once */}
                                                <Show when={saved.label !== saved.command}>
                                                    <PaperText size={1} family="code" truncate title={saved.command}>
                                                        {saved.command}
                                                    </PaperText>
                                                </Show>
                                                <PaperText size={1} color={TONE_COLOR[status().tone]} title={status().detail}>
                                                    {status().text}
                                                </PaperText>
                                                <Index each={runOutput(props.runs[saved.id])}>
                                                    {(line) => (
                                                        <PaperText size={1} family="code" color="text-subtle" breakWord>
                                                            {line()}
                                                        </PaperText>
                                                    )}
                                                </Index>
                                            </PaperFlex>
                                        }
                                        actions={
                                            <>
                                                <PaperButton
                                                    size="small"
                                                    icon
                                                    disabled={!props.connected || props.runs[saved.id]?.state === "running"}
                                                    title={t("common.runCommand", { command: saved.command })}
                                                    aria-label={t("common.runCommand", { command: saved.label })}
                                                    onClick={() => void run(t("savedCommands.startFailed"), () => terminalOn(props.computer).calls.runSavedCommand({ id: saved.id }))}
                                                >
                                                    <PaperIcon>play_arrow</PaperIcon>
                                                </PaperButton>
                                                <PaperButton
                                                    size="small"
                                                    variant="text"
                                                    icon
                                                    title={t("savedCommands.remove", { command: saved.label })}
                                                    aria-label={t("savedCommands.remove", { command: saved.label })}
                                                    onClick={() => void run(t("savedCommands.removeFailed"), () => terminalOn(props.lister).calls.removeSavedCommand({ id: saved.id }))}
                                                >
                                                    <PaperIcon>delete</PaperIcon>
                                                </PaperButton>
                                            </>
                                        }
                                    >
                                        {saved.label}
                                    </PaperListItem>
                                );
                            }}
                        </For>
                    </PaperList>
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
