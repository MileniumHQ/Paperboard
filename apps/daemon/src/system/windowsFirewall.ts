// The Windows Firewall rules that keep other computers from reaching
// papercrane: `install-service` checks after installing, and a user-run
// papercrane on Windows checks as it starts. Windows makes these rules when
// its first-run prompt is dismissed, or allowed for one kind of network only
// (an allow for Private comes with a block for Public). They're the person's
// to change, never ours: only read here.
import { execFile } from "child_process";
import { errorMessage } from "@mileniumhq/paperapi/errors";

export interface FirewallRule {
    name: string;
    displayName: string;
    /** the network profiles it applies to: Domain, Private, Public */
    profiles: string[];
}

export type FirewallQueryResult =
    | { active: string[]; blocks: FirewallRule[] }
    | { failed: string };

const PROFILES = ["Domain", "Private", "Public"];

// "Any", or a list such as "Private, Public"
function profilesOf(value: string): string[] {
    const named = value.split(",").map((part) => part.trim()).filter(Boolean);
    return named.some((part) => part.toLowerCase() === "any") ? PROFILES : named;
}

// a NetworkCategory: DomainAuthenticated is the Domain profile
function activeProfileOf(category: string): string {
    return category.trim() === "DomainAuthenticated" ? "Domain" : category.trim();
}

function buildQuery(program: string): string {
    return [
        "$active = @(Get-NetConnectionProfile | ForEach-Object { $_.NetworkCategory.ToString() }) -join ','",
        "\"Active`t\" + $active",
        [
            `Get-NetFirewallApplicationFilter | Where-Object { $_.Program -ieq '${program.replace(/'/g, "''")}' }`,
            "Get-NetFirewallRule",
            "Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' -and $_.Action -eq 'Block' }",
            "ForEach-Object { \"Block`t\" + $_.Name + \"`t\" + $_.DisplayName + \"`t\" + $_.Profile.ToString() }",
        ].join(" | "),
    ].join("; ");
}

export function parseWindowsFirewallRules(stdout: string): { active: string[]; blocks: FirewallRule[] } {
    const active: string[] = [];
    const blocks: FirewallRule[] = [];
    for (const line of stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [kind, ...rest] = line.split("\t");
        if (kind === "Active") {
            active.push(...(rest[0] ?? "").split(",").filter((category) => category.trim()).map(activeProfileOf));
        } else if (kind === "Block" && rest[0]) {
            const [name, displayName, profile] = rest;
            blocks.push({ name: name!.trim(), displayName: (displayName || name!).trim(), profiles: profilesOf(profile ?? "Any") });
        }
    }
    return { active: [...new Set(active)], blocks };
}

/** What to tell the person about the rules found, or null when nothing blocks papercrane on the networks this computer is on. */
export function formatWindowsFirewallWarning(program: string, found: FirewallQueryResult): string | null {
    if ("failed" in found) {
        return `Windows Firewall couldn't be checked for rules blocking ${program}: ${found.failed}`;
    }
    // a block for a kind of network this computer isn't on blocks nothing
    const blocking = found.blocks.filter((rule) => rule.profiles.some((profile) => found.active.includes(profile)));
    if (!blocking.length) return null;
    const onPublic = found.active.includes("Public");
    return [
        `Windows Firewall is blocking ${program} on this network, so other computers can't reach it:`,
        ...blocking.map((rule) => `    ${rule.displayName}`),
        onPublic
            ? "This network is set to Public. If it's your home or work network, set it to Private in Settings > Network & internet, then allow papercrane for private networks in Windows Security > Firewall & network protection > Allow an app through firewall."
            : "Allow papercrane for private networks in Windows Security > Firewall & network protection > Allow an app through firewall.",
    ].join("\n");
}

/** The warning for the rules blocking `program` now, or null when none applies. */
export function windowsFirewallWarning(program: string): Promise<string | null> {
    return new Promise((resolve) => {
        execFile(
            "powershell",
            ["-NoProfile", "-NonInteractive", "-Command", buildQuery(program)],
            { encoding: "utf8", windowsHide: true, timeout: 10_000 },
            (err, stdout, stderr) => {
                if (err) {
                    const detail = `${stderr ?? ""}${stdout ?? ""}`.trim() || errorMessage(err);
                    resolve(formatWindowsFirewallWarning(program, { failed: detail }));
                    return;
                }
                resolve(formatWindowsFirewallWarning(program, parseWindowsFirewallRules(stdout ?? "")));
            },
        );
    });
}
