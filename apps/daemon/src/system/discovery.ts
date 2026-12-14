// mDNS advertisement, fails soft, loopback never advertised
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { Bonjour } from "bonjour-service";
import { logger } from "../core/logger";
import { getPaperboardDir } from "../core/paths";
import pkg from "../../package.json";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { mdnsHostName } from "../server/hostname";
import type { PaperSymbol } from "@mileniumhq/paperapi";

export const PAPERCRANE_MDNS_TYPE = "papercrane";
// the daemon's package.json version, which sync-versions keeps equal to the app's
export const PAPERCRANE_VERSION = pkg.version;

export interface AdvertiseOptions {
    port: number;
    host?: string;
    name?: string;
    /** the SHA-256 fingerprint of this daemon's TLS certificate: who it is,
     *  whatever its address, so a paired computer is found again by it */
    fingerprint: string;
    /** the chosen or detected symbol shown before pairing */
    icon: PaperSymbol;
}

export interface AdvertisementHandle {
    setIcon: (icon: PaperSymbol) => void;
    stop: () => void;
}

export function isLoopbackHost(host?: string): boolean {
    if (!host) return false;
    return (
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "::1" ||
        host === "::ffff:127.0.0.1"
    );
}

// stable machine id for dedupe, never derive from hostname
export function paperCraneMachineId(): string {
    const file = path.join(getPaperboardDir(), "local", "machine-id.json");
    try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { id?: unknown };
        if (typeof raw?.id === "string" && raw.id.length >= 8) return raw.id;
    } catch (err) {
        if (errorCode(err) !== "ENOENT") {
            logger.warn(`[Paperboard Server] the machine id in ${file} is unreadable; a new one replaces it, so paired computers see this one as new:`, err);
        }
    }
    // an id that is not kept would make this computer new on every start,
    // so a write that fails is the advertisement's failure
    const id = crypto.randomUUID();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id }, null, 2));
    return id;
}

/**
 * The name to announce: the computer's name and a piece of this server's id,
 * so two servers on one computer (the app's and a service, both starting at
 * boot) never race for one name, and it's the same every start. People see
 * the computer's name from the announcement's own record, not this. A name
 * still taken gets the attempt too.
 */
export function mdnsServiceName(base: string, id: string, refused: ReadonlySet<string>, attempt: number): string {
    const own = `${base} (${id.replace(/[^0-9a-z]/gi, "").slice(0, 8)})`;
    return refused.has(own) ? `${own.slice(0, -1)}-${attempt})` : own;
}

export function advertisePaperCrane(
    options: AdvertiseOptions,
): AdvertisementHandle | null {
    if (isLoopbackHost(options.host)) {
        logger.debug(
            "[Paperboard Server] daemon is loopback-only; skipping mDNS advertisement",
        );
        return null;
    }

    // the library's probe says nothing to us when the name is taken, so a
    // missing 'up' is the clash
    const UP_TIMEOUT_MS = 4000;
    const ICON_SETTLES_MS = 1000;
    // it never gives up: a server nobody can find is the failure
    const RETRY_FIRST_MS = 2000;
    const RETRY_MAX_MS = 5 * 60_000;
    const baseName = options.name || os.hostname();
    const id = paperCraneMachineId();

    let icon = options.icon;
    let attempt = 0;
    // bumped by every retry, so an attempt given up on stays given up on
    let generation = 0;
    let stopped = false;
    let current: (() => void) | null = null;
    // names announced that never came up
    const refused = new Set<string>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, run: () => void) => {
        const timer = setTimeout(() => {
            timers.delete(timer);
            run();
        }, ms);
        timers.add(timer);
    };
    const stopCurrent = () => {
        try {
            current?.();
        } catch (err) { logger.warn("[Paperboard Server] the mDNS advertisement did not stop cleanly:", err) }
        current = null;
    };

    // a new icon is announced once it settles: every announcement probes its name again
    let iconTimer: ReturnType<typeof setTimeout> | null = null;
    const reannounce = () => {
        iconTimer = null;
        if (stopped) return;
        generation++;
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        stopCurrent();
        attempt = 0;
        start();
    };

    const handle: AdvertisementHandle = {
        setIcon: (next) => {
            if (stopped || next === icon) return;
            icon = next;
            if (iconTimer) clearTimeout(iconTimer);
            iconTimer = setTimeout(reannounce, ICON_SETTLES_MS);
        },
        stop: () => {
            stopped = true;
            if (iconTimer) clearTimeout(iconTimer);
            iconTimer = null;
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
            stopCurrent();
        },
    };

    const retry = (why: string) => {
        generation += 1;
        stopCurrent();
        if (stopped) return;
        const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (attempt - 1));
        logger.warn(`[Paperboard Server] ${why}; this computer isn't found by others until it is announced, trying again in ${Math.round(wait / 1000)} s (adding it by its address still works)`);
        later(wait, start);
    };

    const start = () => {
        if (stopped) return;
        attempt += 1;
        let bonjour: Bonjour;
        try {
            bonjour = new Bonjour();
        } catch (err) {
            return retry(`mDNS couldn't start (${errorMessage(err)})`);
        }
        current = () => bonjour.destroy();
        announce(bonjour, mdnsServiceName(baseName, id, refused, attempt));
    };

    const announce = (bonjour: Bonjour, name: string) => {
        // publish throws synchronously on invalid config
        let service;
        try {
            // the .local name goes out as a hint, never as the records' host:
            // bonjour-service publishes every interface's address (Docker,
            // VPN, VM bridges) under its host, and the OS responder (avahi)
            // that owns that name renames the computer over the mismatch
            const mdnsName = mdnsHostName();
            service = bonjour.publish({
                name,
                type: PAPERCRANE_MDNS_TYPE,
                port: options.port,
                txt: {
                    ...(mdnsName ? { mdns: mdnsName } : {}),
                    id,
                    name: os.hostname(),
                    ver: PAPERCRANE_VERSION,
                    os: process.platform,
                    icon,
                    fp: options.fingerprint,
                },
            });
        } catch (err) {
            return retry(`mDNS couldn't announce "${name}" (${errorMessage(err)})`);
        }
        // its goodbye (the records again, with no time to live) goes out before the socket closes
        current = () => {
            try {
                service.stop(() => bonjour.destroy());
            } catch (err) {
                bonjour.destroy();
                throw err;
            }
        };

        // a retry starts a new attempt; this one's timeout and late errors
        // must not tear that one down
        const mine = generation;
        const superseded = () => stopped || generation !== mine;
        let isUp = false;
        service.on("up", () => {
            isUp = true;
            logger.info(
                `[Paperboard Server] advertising via mDNS as "${name}" (_${PAPERCRANE_MDNS_TYPE}._tcp, port ${options.port})`,
            );
        });
        later(UP_TIMEOUT_MS, () => {
            if (superseded() || isUp) return;
            refused.add(name);
            retry(`the mDNS name "${name}" is taken on this network`);
        });
        service.on("error", (err: unknown) => {
            if (superseded()) return;
            if (isUp) return logger.warn("[Paperboard Server] mDNS advertisement error:", err);
            refused.add(name);
            retry(`mDNS couldn't announce "${name}" (${errorMessage(err)})`);
        });
    };

    start();
    return handle;
}
