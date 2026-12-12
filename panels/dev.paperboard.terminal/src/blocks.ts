// Terminal's blocks for the Blocks panel. They run the same functions the
// panel's page calls, which the service hands in here.
import { errorMessage, type BlockSet, type BlocksHandle, type TerminalCommand } from "@mileniumhq/paperapi";
import type { CommandRun, SavedCommand, SplitDirection } from "./lib/contract";
import { MAX_COMMAND_LENGTH, MAX_LABEL_LENGTH } from "./lib/savedCommands";
import { t } from "./lang";

/** What the blocks do, as the service does it. */
export interface TerminalBlocksHost {
    /** the tabs' ids on this computer, in tab-bar order */
    tabs(): string[];
    /** throws for a tab that isn't open */
    tabLabel(id: string): string;
    /** the tab of this computer last shown; throws when no tab is open */
    activeTab(): string;
    /** switches every open Terminal window to the tab */
    showTab(id: string): Promise<void>;
    /** moves the tab to a place in the tab bar, which holds every computer's tabs; 1 is the first */
    moveTab(id: string, position: number): Promise<void>;
    /** opens a tab; its shell starts in the folder, or the home folder */
    createTab(label?: string, folder?: string): Promise<string>;
    /** the program in front of the tab's shell; "" while no shell runs */
    tabProgram(id: string): string;
    /** the folder the tab's shell is in, or was last in; "" before it has said */
    tabFolder(id: string): string;
    tabSplit(id: string): boolean;
    /** opens a second shell beside the tab's; throws when it is split already */
    splitTab(id: string, direction: SplitDirection): Promise<void>;
    /** ends the tab's second shell; throws when it isn't split */
    unsplitTab(id: string): Promise<void>;
    renameTab(id: string, label: string): Promise<void>;
    closeTab(id: string): Promise<void>;
    /** keystrokes to the tab's shell, as typed */
    write(id: string, text: string): Promise<unknown>;
    readOutput(id: string, lines?: number): string;
    runShellCommand(command: string): Promise<string>;
    /** the saved commands' ids, in the panel's order */
    savedCommands(): string[];
    /** throws for a command that isn't saved */
    savedCommand(id: string): SavedCommand;
    savedCommandRunning(id: string): boolean;
    /** the command's current or last run; none when it has not run */
    savedCommandRun(id: string): CommandRun | undefined;
    saveCommand(label: string | undefined, command: string): Promise<string>;
    removeSavedCommand(id: string): Promise<void>;
    runSavedCommand(id: string): Promise<void>;
    /** resolves once the run ended; throws when it isn't running */
    stopSavedCommand(id: string): Promise<void>;
}

export function terminalBlocks(host: TerminalBlocksHost): BlockSet {
    const CATEGORY = { tabs: t("blocks.categories.tabs"), shell: t("blocks.categories.shell"), saved: t("blocks.categories.saved") };
    return {
        categories: [
            { name: CATEGORY.tabs, icon: "tab" },
            { name: CATEGORY.shell, icon: "terminal" },
            { name: CATEGORY.saved, icon: "bookmarks" },
        ],
        types: [
            {
                id: "tab",
                name: t("blocks.tab.name"),
                icon: "terminal",
                description: t("blocks.tab.description"),
                base: "text",
                choices: () => host.tabs().map((id) => ({ label: host.tabLabel(id), value: id })),
                fields: {
                    name: { type: "text", name: t("blocks.inputs.name"), resolve: (id: string) => host.tabLabel(id) },
                    program: {
                        type: "text",
                        name: t("blocks.tab.program"),
                        description: t("blocks.tab.programDescription"),
                        resolve: (id: string) => host.tabProgram(id),
                    },
                    folder: {
                        type: "text",
                        name: t("blocks.inputs.folder"),
                        description: t("blocks.tab.folderDescription"),
                        resolve: (id: string) => host.tabFolder(id),
                    },
                    split: { type: "boolean", name: t("blocks.tab.split"), description: t("blocks.tab.splitDescription"), resolve: (id: string) => host.tabSplit(id) },
                },
            },
            {
                id: "saved-command",
                name: t("blocks.savedCommand.name"),
                icon: "bookmark",
                description: t("blocks.savedCommand.description"),
                base: "text",
                choices: () => host.savedCommands().map((id) => ({ label: host.savedCommand(id).label, value: id })),
                fields: {
                    name: { type: "text", name: t("blocks.inputs.name"), resolve: (id: string) => host.savedCommand(id).label },
                    command: { type: "text", name: t("blocks.inputs.command"), resolve: (id: string) => host.savedCommand(id).command },
                    running: { type: "boolean", name: t("blocks.savedCommand.running"), resolve: (id: string) => host.savedCommandRunning(id) },
                    "last-result": {
                        type: "text",
                        name: t("blocks.savedCommand.lastResult"),
                        description: t("blocks.savedCommand.lastResultDescription"),
                        resolve: (id: string) => lastResult(host.savedCommandRun(id)),
                    },
                    "last-exit-code": {
                        type: "number",
                        name: t("blocks.savedCommand.lastExitCode"),
                        description: t("blocks.savedCommand.lastExitCodeDescription"),
                        optional: true,
                        resolve: (id: string) => {
                            const run = host.savedCommandRun(id);
                            return run?.state === "exited" ? run.exitCode : null;
                        },
                    },
                },
            },
        ],
        values: [
            {
                id: "tabs",
                name: t("blocks.tabs.name"),
                category: CATEGORY.tabs,
                icon: "tab",
                description: t("blocks.tabs.description"),
                type: "list<tab>",
                changes: true,
                read: () => host.tabs(),
            },
            {
                id: "active-tab",
                name: t("blocks.activeTab.name"),
                category: CATEGORY.tabs,
                icon: "tab",
                description: t("blocks.activeTab.description"),
                type: "tab",
                changes: true,
                read: () => host.activeTab(),
            },
            {
                id: "output",
                name: t("blocks.output.name"),
                category: CATEGORY.tabs,
                icon: "article",
                description: t("blocks.output.description"),
                text: t("blocks.output.text"),
                inputs: {
                    lines: { type: "number", name: t("blocks.inputs.lines"), integer: true, min: 1, max: 1000 },
                    tab: { type: "tab", name: t("blocks.inputs.tab") },
                },
                type: "text",
                read: ({ tab, lines }: { tab: string; lines: number }) => host.readOutput(tab, lines),
            },
            {
                id: "saved-commands",
                name: t("blocks.savedCommands.name"),
                category: CATEGORY.saved,
                icon: "bookmarks",
                description: t("blocks.savedCommands.description"),
                type: "list<saved-command>",
                changes: true,
                read: () => host.savedCommands(),
            },
        ],
        commands: [
            {
                id: "new-tab",
                name: t("blocks.newTab.name"),
                category: CATEGORY.tabs,
                icon: "add",
                description: t("blocks.newTab.description"),
                text: t("blocks.newTab.text"),
                inputs: {
                    name: { type: "text", name: t("blocks.inputs.name"), optional: true },
                    folder: { type: "text", name: t("blocks.inputs.folder"), optional: true },
                },
                output: "tab",
                run: ({ name, folder }: { name?: string; folder?: string }) => host.createTab(name, folder),
            },
            {
                id: "split-tab",
                name: t("blocks.splitTab.name"),
                category: CATEGORY.tabs,
                icon: "vertical_split",
                description: t("blocks.splitTab.description"),
                text: t("blocks.splitTab.text"),
                inputs: {
                    tab: { type: "tab", name: t("blocks.inputs.tab") },
                    direction: { type: "text", name: t("blocks.inputs.direction"), choices: [{ label: t("blocks.directions.right"), value: "right" }, { label: t("blocks.directions.down"), value: "down" }] },
                },
                run: ({ tab, direction }: { tab: string; direction: SplitDirection }) => host.splitTab(tab, direction),
            },
            {
                id: "unsplit-tab",
                name: t("blocks.unsplitTab.name"),
                category: CATEGORY.tabs,
                icon: "close_fullscreen",
                description: t("blocks.unsplitTab.description"),
                text: t("blocks.unsplitTab.text"),
                inputs: { tab: { type: "tab", name: t("blocks.inputs.tab") } },
                run: ({ tab }: { tab: string }) => host.unsplitTab(tab),
            },
            {
                id: "rename-tab",
                name: t("blocks.renameTab.name"),
                category: CATEGORY.tabs,
                icon: "edit",
                text: t("blocks.renameTab.text"),
                inputs: {
                    tab: { type: "tab", name: t("blocks.inputs.tab") },
                    name: { type: "text", name: t("blocks.inputs.newName") },
                },
                run: ({ tab, name }: { tab: string; name: string }) => host.renameTab(tab, name),
            },
            {
                id: "show-tab",
                name: t("blocks.showTab.name"),
                category: CATEGORY.tabs,
                icon: "visibility",
                description: t("blocks.showTab.description"),
                text: t("blocks.showTab.text"),
                inputs: { tab: { type: "tab", name: t("blocks.inputs.tab") } },
                run: ({ tab }: { tab: string }) => host.showTab(tab),
            },
            {
                id: "move-tab",
                name: t("blocks.moveTab.name"),
                category: CATEGORY.tabs,
                icon: "swap_horiz",
                description: t("blocks.moveTab.description"),
                text: t("blocks.moveTab.text"),
                inputs: {
                    tab: { type: "tab", name: t("blocks.inputs.tab") },
                    position: { type: "number", name: t("blocks.inputs.position"), integer: true, min: 1 },
                },
                run: ({ tab, position }: { tab: string; position: number }) => host.moveTab(tab, position),
            },
            {
                id: "close-tab",
                name: t("blocks.closeTab.name"),
                category: CATEGORY.tabs,
                icon: "close",
                description: t("blocks.closeTab.description"),
                text: t("blocks.closeTab.text"),
                inputs: { tab: { type: "tab", name: t("blocks.inputs.tab") } },
                run: ({ tab }: { tab: string }) => host.closeTab(tab),
            },
            {
                id: "run-in-tab",
                name: t("blocks.runInTab.name"),
                category: CATEGORY.tabs,
                icon: "keyboard_return",
                description: t("blocks.runInTab.description"),
                text: t("blocks.runInTab.text"),
                dangerous: true,
                inputs: {
                    command: { type: "text", name: t("blocks.inputs.command") },
                    tab: { type: "tab", name: t("blocks.inputs.tab") },
                },
                run: async ({ command, tab }: { command: string; tab: string }) => void (await host.write(tab, `${command}\r`)),
            },
            {
                id: "type-in-tab",
                name: t("blocks.typeInTab.name"),
                category: CATEGORY.tabs,
                icon: "keyboard",
                description: t("blocks.typeInTab.description"),
                text: t("blocks.typeInTab.text"),
                inputs: {
                    text: { type: "text", name: t("blocks.inputs.text") },
                    tab: { type: "tab", name: t("blocks.inputs.tab") },
                },
                run: async ({ text, tab }: { text: string; tab: string }) => void (await host.write(tab, text)),
            },
            {
                id: "run-shell-command",
                name: t("blocks.runShellCommand.name"),
                category: CATEGORY.shell,
                icon: "terminal",
                description: t("blocks.runShellCommand.description"),
                text: t("blocks.runShellCommand.text"),
                dangerous: true,
                inputs: { command: { type: "text", name: t("blocks.inputs.command") } },
                output: "text",
                outputName: t("blocks.runShellCommand.output"),
                run: ({ command }: { command: string }) => host.runShellCommand(command),
            },
            {
                id: "save-command",
                name: t("blocks.saveCommand.name"),
                category: CATEGORY.saved,
                icon: "bookmark_add",
                description: t("blocks.saveCommand.description"),
                text: t("blocks.saveCommand.text"),
                inputs: {
                    command: { type: "text", name: t("blocks.inputs.command"), maxLength: MAX_COMMAND_LENGTH },
                    name: { type: "text", name: t("blocks.inputs.name"), optional: true, maxLength: MAX_LABEL_LENGTH },
                },
                output: "saved-command",
                run: ({ command, name }: { command: string; name?: string }) => host.saveCommand(name, command),
            },
            {
                id: "remove-saved-command",
                name: t("blocks.removeSavedCommand.name"),
                category: CATEGORY.saved,
                icon: "bookmark_remove",
                text: t("blocks.removeSavedCommand.text"),
                inputs: { command: { type: "saved-command", name: t("blocks.inputs.savedCommand") } },
                run: ({ command }: { command: string }) => host.removeSavedCommand(command),
            },
            {
                id: "run-saved-command",
                name: t("blocks.runSavedCommand.name"),
                category: CATEGORY.saved,
                icon: "play_arrow",
                description: t("blocks.runSavedCommand.description"),
                text: t("blocks.runSavedCommand.text"),
                inputs: { command: { type: "saved-command", name: t("blocks.inputs.savedCommand") } },
                run: ({ command }: { command: string }) => host.runSavedCommand(command),
            },
            {
                id: "stop-saved-command",
                name: t("blocks.stopSavedCommand.name"),
                category: CATEGORY.saved,
                icon: "stop",
                description: t("blocks.stopSavedCommand.description"),
                text: t("blocks.stopSavedCommand.text"),
                inputs: { command: { type: "saved-command", name: t("blocks.inputs.savedCommand") } },
                run: ({ command }: { command: string }) => host.stopSavedCommand(command),
            },
        ],
        events: [
            {
                id: "tab-opened",
                name: t("blocks.tabOpened.name"),
                category: CATEGORY.tabs,
                icon: "add",
                description: t("blocks.tabOpened.description"),
                text: t("blocks.tabOpened.text"),
                values: {
                    tab: { type: "tab", name: t("blocks.tabOpened.tab") },
                    name: { type: "text", name: t("blocks.tabOpened.tabName") },
                },
            },
            {
                id: "tab-closed",
                name: t("blocks.tabClosed.name"),
                category: CATEGORY.tabs,
                icon: "close",
                description: t("blocks.tabClosed.description"),
                text: t("blocks.tabClosed.text"),
                inputs: { tab: { type: "tab", name: t("blocks.inputs.tab"), optional: true } },
                filters: { tab: "tab" },
                values: {
                    tab: { type: "tab", name: t("blocks.tabClosed.tab") },
                    name: { type: "text", name: t("blocks.tabClosed.tabName") },
                },
            },
            {
                id: "terminal-exit",
                name: t("blocks.shellEnded.name"),
                category: CATEGORY.tabs,
                icon: "logout",
                description: t("blocks.shellEnded.description"),
                text: t("blocks.shellEnded.text"),
                inputs: { tab: { type: "tab", name: t("blocks.inputs.tab"), optional: true } },
                filters: { tab: "tab" },
                values: {
                    tab: { type: "tab", name: t("blocks.shellEnded.tab") },
                    succeeded: { type: "boolean", name: t("blocks.shellEnded.succeeded"), description: t("blocks.events.succeededDescription") },
                    "exit-code": { type: "number", name: t("blocks.shellEnded.exitCode"), description: t("blocks.shellEnded.exitCodeDescription"), optional: true },
                    result: { type: "text", name: t("blocks.shellEnded.result"), description: t("blocks.events.resultDescription") },
                },
            },
            {
                id: "command-finished",
                name: t("blocks.commandFinished.name"),
                category: CATEGORY.tabs,
                icon: "keyboard_return",
                description: t("blocks.commandFinished.description"),
                text: t("blocks.commandFinished.text"),
                inputs: { tab: { type: "tab", name: t("blocks.inputs.tab"), optional: true } },
                filters: { tab: "tab" },
                values: {
                    tab: { type: "tab", name: t("blocks.commandFinished.tab") },
                    command: { type: "text", name: t("blocks.commandFinished.command"), description: t("blocks.commandFinished.commandDescription") },
                    succeeded: { type: "boolean", name: t("blocks.commandFinished.succeeded"), description: t("blocks.events.succeededDescription") },
                    "exit-code": { type: "number", name: t("blocks.commandFinished.exitCode") },
                    result: { type: "text", name: t("blocks.commandFinished.result"), description: t("blocks.events.resultDescription") },
                },
            },
            {
                id: "saved-command-finished",
                name: t("blocks.savedCommandFinished.name"),
                category: CATEGORY.saved,
                icon: "flag",
                description: t("blocks.savedCommandFinished.description"),
                text: t("blocks.savedCommandFinished.text"),
                inputs: { command: { type: "saved-command", name: t("blocks.inputs.savedCommand"), optional: true } },
                filters: { command: "command" },
                values: {
                    command: { type: "saved-command", name: t("blocks.savedCommandFinished.command") },
                    succeeded: { type: "boolean", name: t("blocks.savedCommandFinished.succeeded"), description: t("blocks.events.succeededDescription") },
                    "exit-code": { type: "number", name: t("blocks.savedCommandFinished.exitCode"), description: t("blocks.savedCommandFinished.exitCodeDescription"), optional: true },
                    result: { type: "text", name: t("blocks.savedCommandFinished.result"), description: t("blocks.savedCommandFinished.resultDescription") },
                },
            },
        ],
    };
}

// A run's result is a value flows compare ("Exit 0", "Stopped"), so it is
// the same in every language; the blocks' names and descriptions are what's translated.

/** How a shell that exited reads in its event. */
export function exitPayload(tab: string, exitCode: number | undefined) {
    return {
        tab,
        succeeded: exitCode === 0,
        "exit-code": typeof exitCode === "number" ? exitCode : null,
        result: typeof exitCode === "number" ? `Exit ${exitCode}` : "Ended without an exit code",
    };
}

/** How a command that ended in a tab reads in its event. */
export function commandPayload(tab: string, finished: TerminalCommand) {
    return {
        tab,
        command: finished.command,
        succeeded: finished.exitCode === 0,
        "exit-code": finished.exitCode,
        result: `Exit ${finished.exitCode}`,
    };
}

/** How a tab that opened or closed reads in its event. */
export function tabPayload(tab: { id: string; label: string }) {
    return { tab: tab.id, name: tab.label };
}

/** How a run that ended reads: Exit 0, Stopped, Timed out, or why it failed. */
function endedResult(outcome: Exclude<CommandRun, { state: "running" }>): string {
    switch (outcome.state) {
        case "exited":
            return `Exit ${outcome.exitCode}`;
        case "stopped":
            return "Stopped";
        case "timed-out":
            return "Timed out";
        case "failed":
            return outcome.error;
    }
}

/** A saved command's Last Result: its run as it stands, or that it has not run. */
export function lastResult(run: CommandRun | undefined): string {
    if (!run) return "Not run yet";
    return run.state === "running" ? "Running" : endedResult(run);
}

/** How a finished run reads in its event. */
export function finishedPayload(command: SavedCommand, outcome: Exclude<CommandRun, { state: "running" }>) {
    return {
        command: command.id,
        succeeded: outcome.state === "exited" && outcome.exitCode === 0,
        "exit-code": outcome.state === "exited" ? outcome.exitCode : null,
        result: endedResult(outcome),
    };
}

/**
 * Tells the Blocks panel what happened. Until the blocks are registered
 * nothing can listen, so nothing is sent; after, a list announces a change
 * only when its ids did, and every failure is reported.
 */
export class BlocksAnnouncer {
    private registered = false;
    private readonly last = new Map<string, string>();

    constructor(
        private readonly handle: BlocksHandle,
        /** an event that didn't reach Blocks, with no user action waiting on it, told to the person */
        private readonly problem: (key: string, title: string, message: string) => void,
    ) {}

    /** `set` builds the blocks, again when the language changes */
    async register(set: () => BlockSet, lists: Record<string, string[]>): Promise<void> {
        await this.handle.register(set);
        for (const [value, ids] of Object.entries(lists)) this.last.set(value, JSON.stringify(ids));
        this.registered = true;
    }

    list(value: string, ids: string[]): void {
        if (!this.registered) return;
        const key = JSON.stringify(ids);
        if (this.last.get(value) === key) return;
        this.last.set(value, key);
        this.handle.changed(value).catch((err) => this.problem(`blocks-change:${value}`, t("service.blocksMissedChange", { value }), errorMessage(err)));
    }

    fire(event: string, payload: Record<string, unknown>): void {
        if (!this.registered) return;
        this.handle.fire(event, payload).catch((err) => this.problem(`blocks-event:${event}`, t("service.blocksMissedEvent", { event }), errorMessage(err)));
    }
}
