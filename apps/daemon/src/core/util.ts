// small pure utilities shared by both sides
import * as os from "os";
import { paperboardEndpoint } from "./endpoints";

export interface NetworkInterfaceLike {
    address?: string;
    family?: string | number;
    internal?: boolean;
}

// an address other machines can dial. loopback and the unspecified
// address (0.0.0.0, which Windows virtual/VPN adapters report when they
// have no lease) are not connectable, so neither counts.
export function isUsableIpv4(item: NetworkInterfaceLike | undefined): boolean {
    if (!item || item.internal) return false;
    if (item.family !== "IPv4" && item.family !== 4) return false;
    const addr = item.address;
    if (!addr || addr === "0.0.0.0" || addr === "127.0.0.1") return false;
    return true;
}

function isPrivateIpv4(addr: string): boolean {
    return (
        addr.startsWith("192.168.") ||
        addr.startsWith("10.") ||
        /^172\.(1[6-9]|2[0-9]|3[01])\./.test(addr)
    );
}

// a network of containers or virtual machines, which other computers aren't on
const VIRTUAL_NETWORK = /^(docker|podman|br-|veth|virbr|vmnet|vboxnet|vEthernet)/i;

// pick a reachable IPv4 from a network-interface table, preferring the
// private LAN range a peer on the same network would actually use.
export function selectNetworkIp(
    ifaces: Record<string, NetworkInterfaceLike[] | undefined>,
): string {
    let fallback = "127.0.0.1";
    for (const name of Object.keys(ifaces)) {
        const list = ifaces[name];
        if (!list) continue;
        for (const item of list) {
            if (!isUsableIpv4(item)) continue;
            const addr = item.address as string;
            if (isPrivateIpv4(addr) && !VIRTUAL_NETWORK.test(name)) return addr;
            if (fallback === "127.0.0.1") fallback = addr;
        }
    }
    return fallback;
}

export function getNetworkIp(): string {
    return selectNetworkIp(os.networkInterfaces());
}

// a bind host that names no specific interface cannot be dialed as-is
export function isUnspecifiedHost(host?: string): boolean {
    return !host || host === "0.0.0.0" || host === "::" || host === "[::]";
}

// the host a listener binds: "::" is left to the OS, which listens on IPv6
// and IPv4 together, or on IPv4 alone where the computer has no IPv6
export function listenHost(host: string): string | undefined {
    return host === "::" || host === "[::]" ? undefined : host;
}

// display the address a peer can actually reach: a concrete bind host is
// shown verbatim, an unspecified bind (the default) resolves to the LAN IP.
export function getDisplayHost(host?: string): string {
    return isUnspecifiedHost(host) ? getNetworkIp() : (host as string);
}

// The registry to install from: ORIGAMI_REGISTRY_URL outside production (or
// with an explicit --allow-registry-override), else the "registry" endpoint as
// Settings has it. One rule for the daemon and the updater: a packaged build
// that sets NODE_ENV=production can't be redirected through ambient env, only
// by its own person in Settings. Read at each use, so a change counts at once.
export function resolveRegistryUrl(opts?: {
    env?: NodeJS.ProcessEnv;
    argv?: string[];
    nodeEnv?: string;
    localDir?: string;
}): string {
    const env = opts?.env ?? process.env;
    const argv = opts?.argv ?? process.argv;
    const nodeEnv = opts?.nodeEnv ?? env.NODE_ENV;
    const allowOverride =
        nodeEnv !== "production" || argv.includes("--allow-registry-override");
    return allowOverride && env.ORIGAMI_REGISTRY_URL
        ? env.ORIGAMI_REGISTRY_URL
        : paperboardEndpoint("registry", opts?.localDir);
}

// race a promise against a deadline; rethrows with the original error when
// the promise wins, a typed "timeout" error when the deadline does. the
// racing timer is cleared on settle so winners don't leave pending timers.
export function withTimeout<T>(
    p: Promise<T>,
    ms: number,
    label = "operation",
): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, rej) => {
        timer = setTimeout(
            () => rej(new Error(`${label} timed out after ${ms}ms`)),
            ms,
        );
    });
    return Promise.race([p, timeout]).finally(() =>
        clearTimeout(timer as ReturnType<typeof setTimeout>),
    ) as Promise<T>;
}

import * as fs from "fs";

// the shell a terminal runs when its creator named none
export function getDefaultShell(): string {
    if (process.platform === "win32") {
        return process.env.COMSPEC || "powershell.exe";
    }
    if (process.platform === "darwin") {
        if (fs.existsSync("/bin/zsh")) return "/bin/zsh";
        if (fs.existsSync("/bin/bash")) return "/bin/bash";
        return "/bin/sh";
    }
    if (process.env.SHELL && fs.existsSync(process.env.SHELL)) {
        return process.env.SHELL;
    }
    if (fs.existsSync("/bin/bash")) return "/bin/bash";
    if (fs.existsSync("/usr/bin/bash")) return "/usr/bin/bash";
    return "/bin/sh";
}
