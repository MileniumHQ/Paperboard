// Terminal's blocks for the Blocks panel. They run the same functions the
// panel's page calls, which the service hands in here.
import { errorMessage, type BlockSet, type BlocksHandle, type TerminalCommand } from "@mileniumhq/paperapi";
import type { CommandRun, SavedCommand, SplitDirection } from "./lib/contract";
import { MAX_COMMAND_LENGTH, MAX_LABEL_LENGTH } from "./lib/savedCommands";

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

const CATEGORY = { tabs: "Tabs", shell: "Shell", saved: "Saved Commands" };

export function terminalBlocks(host: TerminalBlocksHost): BlockSet {
    return {
        categories: [
            { name: CATEGORY.tabs, icon: "tab" },
            { name: CATEGORY.shell, icon: "terminal" },
            { name: CATEGORY.saved, icon: "bookmarks" },
        ],
        types: [
            {
                id: "tab",
                name: "Tab",
                icon: "terminal",
                description: "A terminal tab, and the shell running in it",
                base: "text",
                choices: () => host.tabs().map((id) => ({ label: host.tabLabel(id), value: id })),
                fields: {
                    name: { type: "text", name: "Name", resolve: (id: string) => host.tabLabel(id) },
                    program: {
                        type: "text",
                        name: "Running Program",
                        description: "What runs in front of the tab's shell, such as vim, or the shell itself at its prompt; empty while no shell runs",
                        resolve: (id: string) => host.tabProgram(id),
                    },
                    folder: {
                        type: "text",
                        name: "Folder",
                        description: "The folder the tab's shell is in; empty until the shell has said (sh and cmd never say)",
                        resolve: (id: string) => host.tabFolder(id),
                    },
                    split: { type: "boolean", name: "Is Split", description: "It holds a second shell beside the first", resolve: (id: string) => host.tabSplit(id) },
                },
            },
            {
                id: "saved-command",
                name: "Saved Command",
                icon: "bookmark",
                description: "A command saved in the Terminal panel",
                base: "text",
                choices: () => host.savedCommands().map((id) => ({ label: host.savedCommand(id).label, value: id })),
                fields: {
                    name: { type: "text", name: "Name", resolve: (id: string) => host.savedCommand(id).label },
                    command: { type: "text", name: "Command", resolve: (id: string) => host.savedCommand(id).command },
                    running: { type: "boolean", name: "Is Running", resolve: (id: string) => host.savedCommandRunning(id) },
                    "last-result": {
                        type: "text",
                        name: "Last Result",
                        description: "How its last run went: Running, Exit 0, Stopped, Timed out, why it failed, or Not run yet",
                        resolve: (id: string) => lastResult(host.savedCommandRun(id)),
                    },
                    "last-exit-code": {
                        type: "number",
                        name: "Last Exit Code",
                        description: "None while it runs, before it has run, or when its last run ended without one",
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
                name: "Tabs",
                category: CATEGORY.tabs,
                icon: "tab",
                description: "The open terminal tabs, in tab-bar order",
                type: "list<tab>",
                changes: true,
                read: () => host.tabs(),
            },
            {
                id: "active-tab",
                name: "Active Tab",
                category: CATEGORY.tabs,
                icon: "tab",
                description: "This computer's tab last shown in the Terminal panel",
                type: "tab",
                changes: true,
                read: () => host.activeTab(),
            },
            {
                id: "output",
                name: "Tab Output",
                category: CATEGORY.tabs,
                icon: "article",
                description: "The last lines a tab's shell printed",
                text: "Last {lines} lines of tab {tab}",
                inputs: {
                    lines: { type: "number", name: "Lines", integer: true, min: 1, max: 1000 },
                    tab: { type: "tab", name: "Tab" },
                },
                type: "text",
                read: ({ tab, lines }: { tab: string; lines: number }) => host.readOutput(tab, lines),
            },
            {
                id: "saved-commands",
                name: "Saved Commands",
                category: CATEGORY.saved,
                icon: "bookmarks",
                description: "The commands saved in the Terminal panel",
                type: "list<saved-command>",
                changes: true,
                read: () => host.savedCommands(),
            },
        ],
        commands: [
            {
                id: "new-tab",
                name: "New Tab",
                category: CATEGORY.tabs,
                icon: "add",
                description: "Opens a terminal tab with a shell of its own, in the folder given or the home folder",
                text: "Open a new tab named {name} in folder {folder}",
                inputs: {
                    name: { type: "text", name: "Name", optional: true },
                    folder: { type: "text", name: "Folder", optional: true },
                },
                output: "tab",
                run: ({ name, folder }: { name?: string; folder?: string }) => host.createTab(name, folder),
            },
            {
                id: "split-tab",
                name: "Split Tab",
                category: CATEGORY.tabs,
                icon: "vertical_split",
                description: "Opens a second shell beside the tab's, in the folder the first is in",
                text: "Split tab {tab} {direction}",
                inputs: {
                    tab: { type: "tab", name: "Tab" },
                    direction: { type: "text", name: "Direction", choices: [{ label: "right", value: "right" }, { label: "down", value: "down" }] },
                },
                run: ({ tab, direction }: { tab: string; direction: SplitDirection }) => host.splitTab(tab, direction),
            },
            {
                id: "unsplit-tab",
                name: "Close Split",
                category: CATEGORY.tabs,
                icon: "close_fullscreen",
                description: "Ends the second shell of a split tab",
                text: "Close the split in tab {tab}",
                inputs: { tab: { type: "tab", name: "Tab" } },
                run: ({ tab }: { tab: string }) => host.unsplitTab(tab),
            },
            {
                id: "rename-tab",
                name: "Rename Tab",
                category: CATEGORY.tabs,
                icon: "edit",
                text: "Rename tab {tab} to {name}",
                inputs: {
                    tab: { type: "tab", name: "Tab" },
                    name: { type: "text", name: "New Name" },
                },
                run: ({ tab, name }: { tab: string; name: string }) => host.renameTab(tab, name),
            },
            {
                id: "show-tab",
                name: "Show Tab",
                category: CATEGORY.tabs,
                icon: "visibility",
                description: "Switches the open Terminal windows to the tab, and makes it the Active Tab",
                text: "Switch to tab {tab}",
                inputs: { tab: { type: "tab", name: "Tab" } },
                run: ({ tab }: { tab: string }) => host.showTab(tab),
            },
            {
                id: "move-tab",
                name: "Move Tab",
                category: CATEGORY.tabs,
                icon: "swap_horiz",
                description: "Moves the tab to a place in the tab bar; 1 is the first",
                text: "Move tab {tab} to position {position}",
                inputs: {
                    tab: { type: "tab", name: "Tab" },
                    position: { type: "number", name: "Position", integer: true, min: 1 },
                },
                run: ({ tab, position }: { tab: string; position: number }) => host.moveTab(tab, position),
            },
            {
                id: "close-tab",
                name: "Close Tab",
                category: CATEGORY.tabs,
                icon: "close",
                description: "Ends the tab's shell and deletes what it printed",
                text: "Close tab {tab}",
                inputs: { tab: { type: "tab", name: "Tab" } },
                run: ({ tab }: { tab: string }) => host.closeTab(tab),
            },
            {
                id: "run-in-tab",
                name: "Run in Tab",
                category: CATEGORY.tabs,
                icon: "keyboard_return",
                description: "Types a command into the tab's shell and presses Enter",
                text: "Run {command} in tab {tab}",
                dangerous: true,
                inputs: {
                    command: { type: "text", name: "Command" },
                    tab: { type: "tab", name: "Tab" },
                },
                run: async ({ command, tab }: { command: string; tab: string }) => void (await host.write(tab, `${command}\r`)),
            },
            {
                id: "type-in-tab",
                name: "Type in Tab",
                category: CATEGORY.tabs,
                icon: "keyboard",
                description: "Sends keystrokes to the tab's shell, without pressing Enter",
                text: "Type {text} into tab {tab}",
                inputs: {
                    text: { type: "text", name: "Text" },
                    tab: { type: "tab", name: "Tab" },
                },
                run: async ({ text, tab }: { text: string; tab: string }) => void (await host.write(tab, text)),
            },
            {
                id: "run-shell-command",
                name: "Run Shell Command",
                category: CATEGORY.shell,
                icon: "terminal",
                description: "Runs a command in a shell of its own, waits for it, and gives back its standard output; fails if it exits with an error",
                text: "Run {command} in a shell",
                dangerous: true,
                inputs: { command: { type: "text", name: "Command" } },
                output: "text",
                outputName: "Shell Output",
                run: ({ command }: { command: string }) => host.runShellCommand(command),
            },
            {
                id: "save-command",
                name: "Save Command",
                category: CATEGORY.saved,
                icon: "bookmark_add",
                description: "Saves a command to run later from the panel or Home",
                text: "Save command {command} as {name}",
                inputs: {
                    command: { type: "text", name: "Command", maxLength: MAX_COMMAND_LENGTH },
                    name: { type: "text", name: "Name", optional: true, maxLength: MAX_LABEL_LENGTH },
                },
                output: "saved-command",
                run: ({ command, name }: { command: string; name?: string }) => host.saveCommand(name, command),
            },
            {
                id: "remove-saved-command",
                name: "Remove Saved Command",
                category: CATEGORY.saved,
                icon: "bookmark_remove",
                text: "Remove saved command {command}",
                inputs: { command: { type: "saved-command", name: "Saved Command" } },
                run: ({ command }: { command: string }) => host.removeSavedCommand(command),
            },
            {
                id: "run-saved-command",
                name: "Run Saved Command",
                category: CATEGORY.saved,
                icon: "play_arrow",
                description: "Starts a saved command without waiting for it; When a Saved Command Finishes says how it ended",
                text: "Run saved command {command}",
                inputs: { command: { type: "saved-command", name: "Saved Command" } },
                run: ({ command }: { command: string }) => host.runSavedCommand(command),
            },
            {
                id: "stop-saved-command",
                name: "Stop Saved Command",
                category: CATEGORY.saved,
                icon: "stop",
                description: "Stops a saved command that is running, and waits for it to end",
                text: "Stop saved command {command}",
                inputs: { command: { type: "saved-command", name: "Saved Command" } },
                run: ({ command }: { command: string }) => host.stopSavedCommand(command),
            },
        ],
        events: [
            {
                id: "tab-opened",
                name: "When a Tab Opens",
                category: CATEGORY.tabs,
                icon: "add",
                description: "Fires when a terminal tab is opened, from the panel or a block",
                text: "When a tab opens",
                values: {
                    tab: { type: "tab", name: "Opened Tab" },
                    name: { type: "text", name: "Opened Tab's Name" },
                },
            },
            {
                id: "tab-closed",
                name: "When a Tab Closes",
                category: CATEGORY.tabs,
                icon: "close",
                description: "Fires when a terminal tab is closed; the tab is gone, so its Name is given here",
                text: "When tab {tab} closes",
                inputs: { tab: { type: "tab", name: "Tab", optional: true } },
                filters: { tab: "tab" },
                values: {
                    tab: { type: "tab", name: "Closed Tab" },
                    name: { type: "text", name: "Closed Tab's Name" },
                },
            },
            {
                id: "terminal-exit",
                name: "When a Tab's Shell Ends",
                category: CATEGORY.tabs,
                icon: "logout",
                description: "Fires when the shell in a tab exits",
                text: "When the shell in tab {tab} ends",
                inputs: { tab: { type: "tab", name: "Tab", optional: true } },
                filters: { tab: "tab" },
                values: {
                    tab: { type: "tab", name: "Tab Whose Shell Ended" },
                    succeeded: { type: "boolean", name: "Shell Succeeded", description: "It exited with code 0" },
                    "exit-code": { type: "number", name: "Shell Exit Code", description: "None when the shell ended without one, as when it crashed", optional: true },
                    result: { type: "text", name: "How the Shell Ended", description: "How it ended, such as Exit 1" },
                },
            },
            {
                id: "command-finished",
                name: "When a Command Finishes",
                category: CATEGORY.tabs,
                icon: "keyboard_return",
                description: "Fires when a command typed into a tab ends; bash, zsh, fish and PowerShell say so, sh and cmd don't",
                text: "When a command finishes in tab {tab}",
                inputs: { tab: { type: "tab", name: "Tab", optional: true } },
                filters: { tab: "tab" },
                values: {
                    tab: { type: "tab", name: "Command's Tab" },
                    command: { type: "text", name: "Finished Command", description: "The command line as typed; empty when the shell didn't keep it" },
                    succeeded: { type: "boolean", name: "Command Succeeded", description: "It exited with code 0" },
                    "exit-code": { type: "number", name: "Command Exit Code" },
                    result: { type: "text", name: "How the Command Ended", description: "How it ended, such as Exit 1" },
                },
            },
            {
                id: "saved-command-finished",
                name: "When a Saved Command Finishes",
                category: CATEGORY.saved,
                icon: "flag",
                description: "Fires when a run of a saved command ends: it exited, timed out or failed",
                text: "When saved command {command} finishes",
                inputs: { command: { type: "saved-command", name: "Saved Command", optional: true } },
                filters: { command: "command" },
                values: {
                    command: { type: "saved-command", name: "Finished Saved Command" },
                    succeeded: { type: "boolean", name: "Saved Command Succeeded", description: "It exited with code 0" },
                    "exit-code": { type: "number", name: "Saved Command Exit Code", description: "None when it was stopped, timed out or failed to start", optional: true },
                    result: { type: "text", name: "How the Saved Command Ended", description: "How it ended: Exit 0, Stopped, Timed out, or why it failed" },
                },
            },
        ],
    };
}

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
        private readonly problem: (title: string, message: string) => void,
    ) {}

    async register(set: BlockSet, lists: Record<string, string[]>): Promise<void> {
        await this.handle.register(set);
        for (const [value, ids] of Object.entries(lists)) this.last.set(value, JSON.stringify(ids));
        this.registered = true;
    }

    list(value: string, ids: string[]): void {
        if (!this.registered) return;
        const key = JSON.stringify(ids);
        if (this.last.get(value) === key) return;
        this.last.set(value, key);
        this.handle.changed(value).catch((err) => this.problem(`Blocks didn't hear the change to ${value}`, errorMessage(err)));
    }

    fire(event: string, payload: Record<string, unknown>): void {
        if (!this.registered) return;
        this.handle.fire(event, payload).catch((err) => this.problem(`Blocks didn't hear ${event}`, errorMessage(err)));
    }
}
