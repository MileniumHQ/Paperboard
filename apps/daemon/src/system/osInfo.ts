// What this computer is, as the shell names it: the OS facts the registry
// and sysctl hold are read here, then identity.ts names every layer.
import * as os from "os";
import { execFile } from "child_process";
import { identify, liveProbe, ODD_ICON, parseRegQuery, WINDOWS_BIOS, WINDOWS_CURRENT_VERSION, type ComputerIdentity } from "./identity";
import { logger } from "../core/logger";

const ANSWER_MS = 5000;

/**
 * What a command prints. One that doesn't answer in time is killed and
 * refused then: execFile's own timeout waits for a child that won't end, and
 * the daemon's start waits for this.
 */
export function ask(command: string, args: string[], answerMs = ANSWER_MS): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = execFile(command, args, { windowsHide: true }, (err, stdout) => {
            clearTimeout(timer);
            if (err) reject(err);
            else resolve(stdout);
        });
        const timer = setTimeout(() => {
            reject(new Error(`${command} didn't answer within ${answerMs / 1000} seconds`));
            child.kill("SIGKILL");
            child.unref();
        }, answerMs);
    });
}

// These run on the WS auth path, so each answer is cached: the board and
// the hypervisor never change while the daemon runs, and the Windows
// release is read again only when the NT build changes. ASYNC: the child
// never blocks the event loop; concurrent calls share one pending promise.
function cachedBy<T>(read: () => Promise<T>): (key: string) => Promise<T> {
    let held: { key: string; value: Promise<T> } | null = null;
    return (key) => {
        if (held?.key === key) return held.value;
        const value = read();
        held = { key, value };
        // a failed read is tried again next time
        value.catch(() => { if (held?.value === value) held = null; }); // quiet: the caller sees the failure
        return value;
    };
}

async function regQuery(key: string): Promise<Record<string, string>> {
    return parseRegQuery(await ask("reg", ["query", key]));
}

const windowsCurrentVersion = cachedBy(() => regQuery(WINDOWS_CURRENT_VERSION));
const windowsBios = cachedBy(() => regQuery(WINDOWS_BIOS));
const macVirtual = cachedBy(async () => {
    return (await ask("sysctl", ["-n", "kern.hv_vmm_present"])).trim() === "1";
});
// the control-method battery's device: only a computer with one has the key
const windowsBattery = cachedBy(async () => {
    const found = await ask("reg", ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Enum\\ACPI", "/k", "/f", "PNP0C0A"]).catch((err) => {
        // reg's answer to a search that found nothing
        if ((err as { code?: unknown }).code === 1) return "";
        throw err;
    });
    return /\\PNP0C0A\s*$/im.test(found);
});
const macBattery = cachedBy(async () => {
    return (await ask("pmset", ["-g", "batt"])).includes("InternalBattery");
});

// A registry key this computer won't answer leaves its layer out (and
// Windows shows its major only); the log keeps why.
async function readOr<T>(what: string, read: Promise<T>, otherwise: T): Promise<T> {
    try {
        return await read;
    } catch (err) {
        logger.warn(`[osInfo] ${what} is unreadable, so this computer is named without it:`, err);
        return otherwise;
    }
}

export async function getDetailedOsInfo(): Promise<ComputerIdentity> {
    const platform = process.platform;
    const extra: Parameters<typeof liveProbe>[0] = {};
    if (platform === "win32") {
        const build = os.release();
        const [currentVersion, bios, battery] = await Promise.all([
            readOr("The Windows version", windowsCurrentVersion(build), {}),
            readOr("The motherboard", windowsBios("bios"), {}),
            readOr("Whether it has a battery", windowsBattery("battery"), false),
        ]);
        extra.registry = { [WINDOWS_CURRENT_VERSION]: currentVersion, [WINDOWS_BIOS]: bios };
        extra.battery = battery;
    } else if (platform === "darwin") {
        [extra.macVirtual, extra.battery] = await Promise.all([
            readOr("Whether this Mac is virtual", macVirtual("vm"), false),
            readOr("Whether it has a battery", macBattery("battery"), false),
        ]);
    }
    try {
        return identify(liveProbe(extra));
    } catch (err) {
        // the handshake still names the OS when a layer's facts can't be read
        logger.warn("[osInfo] this computer's identity could not be read, so it shows as its OS only:", err);
        return { icon: ODD_ICON, os: platform === "darwin" ? "macos" : platform === "win32" ? "windows" : platform, osVersion: os.release() };
    }
}
