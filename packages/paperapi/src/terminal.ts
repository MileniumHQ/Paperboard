// Interactive shells on a computer, in pseudo-terminals its daemon keeps running.
import { RPC_ROUTES, send, on, type StreamSubscription } from "./ipc";
import type { TerminalShell } from "./protocol";

/** a command a terminal's shell ran, once it has ended */
export interface TerminalCommand {
    /** the command line as typed; "" when the shell didn't keep it */
    command: string;
    exitCode: number;
}

export const createTerminalApi = (scope?: string) => ({
    /**
     * Terminal identity is the explicit argument: options cannot clobber it.
     * shell is one of shells()'s paths; without it, the computer's default.
     */
    create: (
        id: string,
        options?: {
            cols?: number;
            rows?: number;
            cwd?: string;
            env?: Record<string, string>;
            shell?: string;
        },
    ): Promise<void> => send("terminal-create", { ...options, id }, scope),

    /** the shells a terminal can start with on this computer, its default first */
    shells: (): Promise<TerminalShell[]> => RPC_ROUTES["terminal-shells"].call(scope, {}),

    write: (id: string, data: string): Promise<void> =>
        send("terminal-write", { id, data }, scope),

    resize: (id: string, cols: number, rows: number): Promise<void> =>
        send("terminal-resize", { id, cols, rows }, scope),

    destroy: (id: string): Promise<void> => send("terminal-destroy", { id }, scope),

    exists: (id: string): Promise<boolean> => RPC_ROUTES["terminal-exists"].call(scope, { id }),

    onData: (id: string, callback: (data: string) => void): StreamSubscription => {
        return on(`terminal-data:${id}`, (_event: unknown, data: unknown) => {
            if (typeof data === "string" && data) callback(data);
        }, scope);
    },

    /**
     * The program in front of the terminal (its shell at the prompt, or
     * what the shell runs), each time it changes and once on subscribing.
     */
    onForeground: (id: string, callback: (name: string) => void): StreamSubscription => {
        return on(`terminal-foreground:${id}`, (_event: unknown, name: unknown) => {
            if (typeof name === "string" && name) callback(name);
        }, scope);
    },

    /**
     * Each command the terminal's shell runs, when it ends. bash, zsh, fish
     * and PowerShell say so; another shell (sh, cmd) says nothing.
     */
    onCommand: (id: string, callback: (finished: TerminalCommand) => void): StreamSubscription => {
        return on(`terminal-command:${id}`, (_event: unknown, finished: TerminalCommand) => callback(finished), scope);
    },

    /** the folder the terminal's shell is in, each time it changes and once on subscribing */
    onCwd: (id: string, callback: (cwd: string) => void): StreamSubscription => {
        return on(`terminal-cwd:${id}`, (_event: unknown, cwd: unknown) => {
            if (typeof cwd === "string" && cwd) callback(cwd);
        }, scope);
    },

    onExit: (id: string, callback: (exitCode?: number) => void): StreamSubscription => {
        return on(`terminal-exit:${id}`, (_event: unknown, exit: { exitCode?: number }) => {
            callback(exit.exitCode);
        }, scope);
    },
});

export const terminalApi = createTerminalApi();

export const terminal = terminalApi;
