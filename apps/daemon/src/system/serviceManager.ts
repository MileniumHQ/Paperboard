// Whether the computer's service manager starts this daemon again once it
// exits with a failure, which is how a crane update starts its new binary
// (system:update). The services install-service writes do: systemd
// Restart=on-failure, launchd KeepAlive with SuccessfulExit false. Services
// already installed are read as they are, so this asks the manager itself
// instead of looking for anything a newer unit would carry.
import { execFile } from "child_process";

export interface ServiceFacts {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    pid: number;
    /** runs systemctl with these arguments and resolves with what it printed */
    systemctl: (args: string[]) => Promise<string>;
}

const SYSTEMCTL_TIMEOUT_MS = 10_000;

function systemctl(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile("systemctl", args, { timeout: SYSTEMCTL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) reject(new Error(`Could not ask systemd how it runs Paperboard Server: ${String(stderr).trim() || err.message}`));
            else resolve(String(stdout));
        });
    });
}

// the Restart= settings that start a service again after a non-zero exit
const RESTARTS_ON_FAILURE = new Set(["on-failure", "always"]);

export async function restartsOnFailure(facts: ServiceFacts = { platform: process.platform, env: process.env, pid: process.pid, systemctl }): Promise<boolean> {
    if (facts.platform === "darwin") {
        // launchd names each job's processes by its label, and every label
        // install-service writes is dev.paperboard.<name>
        return facts.env.XPC_SERVICE_NAME?.startsWith("dev.paperboard.") ?? false;
    }
    if (facts.platform !== "linux") return false;
    // set for a unit's processes, and inherited by whatever they start (a
    // terminal a service runs): the unit's main process must be this one
    const invocation = facts.env.INVOCATION_ID;
    if (!invocation) return false;
    // set only by a per-user manager
    const scope = facts.env.MANAGERPID ? ["--user"] : [];
    const shown = await facts.systemctl([...scope, "show", "--property=InvocationID,MainPID,Restart", "--", "*.service"]);
    for (const block of shown.split(/\n\s*\n/)) {
        const unit = Object.fromEntries(block.split("\n").map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)];
        }));
        if (unit.InvocationID !== invocation) continue;
        return unit.MainPID === String(facts.pid) && RESTARTS_ON_FAILURE.has(unit.Restart);
    }
    return false;
}
