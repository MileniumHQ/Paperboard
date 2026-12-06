// Whether the computer's service manager starts this daemon again once it
// exits with a failure, and leaves its workloads running as it does, which
// is how a crane update starts its new binary (system:update). The services
// install-service writes do: systemd Restart=on-failure with
// KillMode=process, launchd KeepAlive with SuccessfulExit false. Services
// already installed are read as they are, so this asks the manager itself
// instead of looking for anything a newer unit would carry.
import { execFile } from "child_process";

export interface ServiceFacts {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    pid: number;
    /** runs systemctl with these arguments and resolves with what it printed */
    systemctl: (args: string[]) => Promise<string>;
    /** prints one launchd job (`print <domain>/<label>`), or null when that domain has no such job */
    launchctl: (target: string) => Promise<string | null>;
    uid: number;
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

function launchctl(target: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
        execFile("launchctl", ["print", target], { timeout: SYSTEMCTL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            // launchctl answers 113 for a job the domain doesn't have
            if (err && err.code === 113) resolve(null);
            else if (err) reject(new Error(`Could not ask launchd how it runs Paperboard Server: ${String(stderr).trim() || err.message}`));
            else resolve(String(stdout));
        });
    });
}

// the Restart= settings that start a service again after a non-zero exit
const RESTARTS_ON_FAILURE = new Set(["on-failure", "always"]);

export async function restartsOnFailure(facts: ServiceFacts = { platform: process.platform, env: process.env, pid: process.pid, systemctl, launchctl, uid: process.getuid?.() ?? -1 }): Promise<boolean> {
    if (facts.platform === "darwin") {
        // launchd stops only the job's process group as it exits, and every
        // supervisor runs in a session of its own (detached), so workloads
        // outlive the daemon whatever the job says about AbandonProcessGroup.
        // launchd names each job's processes by its label, and every label
        // install-service writes is dev.paperboard.<name>. What a job starts
        // (a terminal it runs) inherits the name too, so launchd must say
        // this process is the job's own. A system job runs in the system
        // domain even with a UserName; a user's agent in its gui domain
        const label = facts.env.XPC_SERVICE_NAME;
        if (!label?.startsWith("dev.paperboard.")) return false;
        for (const domain of ["system", `gui/${facts.uid}`]) {
            const shown = await facts.launchctl(`${domain}/${label}`);
            if (shown !== null) return new RegExp(`^\\s*pid = ${facts.pid}$`, "m").test(shown);
        }
        return false;
    }
    if (facts.platform !== "linux") return false;
    // set for a unit's processes, and inherited by whatever they start (a
    // terminal a service runs): the unit's main process must be this one
    const invocation = facts.env.INVOCATION_ID;
    if (!invocation) return false;
    // set only by a per-user manager
    const scope = facts.env.MANAGERPID ? ["--user"] : [];
    const shown = await facts.systemctl([...scope, "show", "--property=InvocationID,MainPID,Restart,KillMode", "--", "*.service"]);
    for (const block of shown.split(/\n\s*\n/)) {
        const unit = Object.fromEntries(block.split("\n").map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)];
        }));
        if (unit.InvocationID !== invocation) continue;
        // any other KillMode stops everything left in the unit's cgroup
        // before the restart, supervisors and their game servers included
        return unit.MainPID === String(facts.pid) && RESTARTS_ON_FAILURE.has(unit.Restart) && unit.KillMode === "process";
    }
    return false;
}
