import { t } from "../lang";

export interface ServerIssueAction {
    label: string;
    variant?: "danger" | "warning" | "brand" | "primary";
    icon?: string;
    /** the repair, then a start once the failed one has ended */
    actionKey: "killPortAndRetry";
}

export interface ServerIssue {
    id: string;
    title: string;
    description: string;
    variant?: "danger" | "warning" | "brand";
    actions: ServerIssueAction[];
}

// null when no issue matches
export function detectServerIssue(
    cleanLine: string,
    serverPort: string,
): ServerIssue | null {
    if (!cleanLine.trim()) return null;

    if (/FAILED TO BIND TO PORT|Address already in use|bind\(..\) failed/i.test(cleanLine)) {
        return {
            id: "port-conflict",
            title: t("core.diagnostics.portConflict.title"),
            description: t("core.diagnostics.portConflict.description", { port: serverPort }),
            variant: "danger",
            actions: [
                {
                    label: t("core.diagnostics.portConflict.action"),
                    variant: "danger",
                    icon: "skull",
                    actionKey: "killPortAndRetry",
                },
            ],
        };
    }
    if (/DirectoryLock\$LockException|session\.lock.*already locked/i.test(cleanLine)) {
        return {
            id: "world-locked",
            title: t("core.diagnostics.worldLocked.title"),
            description: t("core.diagnostics.worldLocked.description"),
            variant: "danger",
            actions: [
                {
                    label: t("core.diagnostics.worldLocked.action"),
                    variant: "danger",
                    icon: "skull",
                    actionKey: "killPortAndRetry",
                },
            ],
        };
    }
    return null;
}

export interface IssueCheckDeps {
    serverPort: string;
    setIssue: (issue: ServerIssue) => void;
}

export function checkLogForIssues(deps: IssueCheckDeps, cleanLine: string): void {
    const issue = detectServerIssue(cleanLine, deps.serverPort);
    if (issue) deps.setIssue(issue);
}
// The processes listening on a TCP port, as an argv (never a shell line).
// The port is asserted numeric before it reaches here (assertPort).
export function listeningPidsCommand(
    port: string,
    isWin: boolean,
): { command: string; args: string[] } {
    if (isWin) {
        return {
            command: "powershell.exe",
            args: [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`,
            ],
        };
    }
    return { command: "lsof", args: ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"] };
}

// one pid per line; anything else (headers, blank lines, the System
// Idle "0" Windows reports for some sockets) is not a process to kill
export function parseListeningPids(output: string): number[] {
    const pids = new Set<number>();
    for (const line of output.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!/^\d+$/.test(trimmed)) continue;
        const pid = Number(trimmed);
        if (pid > 0) pids.add(pid);
    }
    return [...pids];
}

// ports reach shell commands: numeric-only at the boundary, UI checks
// don't count. Throws instead of coercing — "8080;" is not 8080.
export function assertPort(port: unknown, what = "port"): string {
    const s = String(port ?? "").trim();
    if (!/^\d+$/.test(s)) {
        throw new Error(`Refusing unsafe ${what} value: ${JSON.stringify(port)}`);
    }
    const n = Number(s);
    if (n < 1 || n > 65535) {
        throw new Error(`Refusing out-of-range ${what} value: ${JSON.stringify(port)}`);
    }
    return String(n);
}
