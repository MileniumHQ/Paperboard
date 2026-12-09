// Windows Firewall checks for papercrane: used both by `install-service`
// (which adds an allow rule for --system services and checks for blocks) and
// by user-run `papercrane` on Windows startup (which warns when a block rule
// exists or no allow rule exists yet).
import { execFile, spawnSync } from "child_process";
import { errorMessage } from "@mileniumhq/paperapi/errors";

export interface FirewallRule {
    name: string;
    displayName: string;
}

export type FirewallQueryResult =
    | { allows: FirewallRule[]; blocks: FirewallRule[] }
    | { failed: string };

function buildQuery(program: string): string {
    return [
        `Get-NetFirewallApplicationFilter | Where-Object { $_.Program -ieq '${program.replace(/'/g, "''")}' }`,
        "Get-NetFirewallRule",
        "Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' -and ($_.Action -eq 'Block' -or $_.Action -eq 'Allow') }",
        "ForEach-Object { $_.Action.ToString() + \"`t\" + $_.Name + \"`t\" + $_.DisplayName }",
    ].join(" | ");
}

export function parseWindowsFirewallRules(stdout: string): { allows: FirewallRule[]; blocks: FirewallRule[] } {
    const allows: FirewallRule[] = [];
    const blocks: FirewallRule[] = [];
    for (const line of stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [action, name, displayName] = line.split("\t");
        if (!name) continue;
        const rule: FirewallRule = { name: name.trim(), displayName: (displayName ?? name).trim() };
        if (action?.trim().toLowerCase() === "block") blocks.push(rule);
        else if (action?.trim().toLowerCase() === "allow") allows.push(rule);
    }
    return { allows, blocks };
}

export function formatWindowsFirewallWarning(
    program: string,
    found: FirewallQueryResult,
    options: { requireAllow?: boolean } = {},
): string | null {
    if ("failed" in found) {
        return `Windows Firewall couldn't be checked for rules blocking ${program}: ${found.failed}`;
    }
    // a block outweighs any allow rule
    if (found.blocks.length > 0) {
        return [
            `Windows Firewall is blocking ${program}, so other computers can't reach it until that rule is removed:`,
            ...found.blocks.map((rule) => `    ${rule.displayName}`),
            "Allow it in Windows Security > Firewall & network protection > Allow an app through firewall, or from a terminal opened with Run as administrator:",
            ...found.blocks.map((rule) => `    Remove-NetFirewallRule -Name '${rule.name.replace(/'/g, "''")}'`),
        ].join("\n");
    }
    if (options.requireAllow && found.allows.length === 0) {
        return [
            `Windows Firewall may block ${program}, so other computers can't reach it until it is allowed.`,
            "Accept the Windows Firewall prompt if it appears, allow it in Windows Security > Firewall & network protection > Allow an app through firewall, or from a terminal opened with Run as administrator:",
            `    netsh advfirewall firewall add rule name="Paperboard Server" dir=in action=allow program="${program}" enable=yes profile=any`,
        ].join("\n");
    }
    return null;
}

/** Synchronous check, used at the end of `papercrane install-service`. */
export function windowsFirewallWarning(
    program: string,
    options: { requireAllow?: boolean } = {},
): string | null {
    const query = buildQuery(program);
    try {
        const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", query], {
            encoding: "utf8",
            windowsHide: true,
        });
        if (result.error) return formatWindowsFirewallWarning(program, { failed: errorMessage(result.error) }, options);
        if (result.status !== 0) {
            const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim() || `exit ${result.status}`;
            return formatWindowsFirewallWarning(program, { failed: detail }, options);
        }
        return formatWindowsFirewallWarning(program, parseWindowsFirewallRules(result.stdout ?? ""), options);
    } catch (err) {
        // quiet: the caller prints why Windows Firewall wasn't checked
        return formatWindowsFirewallWarning(program, { failed: errorMessage(err) }, options);
    }
}

/** Asynchronous check, used on user-run `papercrane` startup on Windows. */
export function windowsFirewallWarningAsync(
    program: string,
    options: { requireAllow?: boolean } = {},
): Promise<string | null> {
    const query = buildQuery(program);
    return new Promise((resolve) => {
        execFile(
            "powershell",
            ["-NoProfile", "-NonInteractive", "-Command", query],
            { encoding: "utf8", windowsHide: true, timeout: 10_000 },
            (err, stdout, stderr) => {
                if (err) {
                    const detail = `${stderr ?? ""}${stdout ?? ""}`.trim() || errorMessage(err);
                    resolve(formatWindowsFirewallWarning(program, { failed: detail }, options));
                    return;
                }
                resolve(formatWindowsFirewallWarning(program, parseWindowsFirewallRules(stdout ?? ""), options));
            },
        );
    });
}
