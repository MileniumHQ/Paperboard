// `papercrane status` and `papercrane pair`: talk to the daemon running on
// this computer for the current data directory, the way the desktop app's
// local client does. crane.json names the loopback port and the host token;
// the daemon proves it holds that token on the very socket before the token
// is sent (handshake.ts), so a program squatting on a stale port learns
// nothing.
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { WebSocket } from "ws";
import { DAEMON_CHALLENGE_HEADER, DAEMON_PROOF_TYPE, craneHandshakePath, verifyDaemonProof } from "../security/handshake";
import { PROTOCOL_VERSION } from "../core/protocol";
import type { RpcAction, RpcParams, RpcResult } from "@mileniumhq/paperapi/protocol";
import { getLocalDir, getPaperboardDir, getSocketsDir } from "../core/paths";
import { SupervisedProcessClient, supervisorEndpointName } from "../workloads/supervisor";
import { readTlsCert } from "../security/tlsIdentity";
import { certFingerprint } from "../security/pinnedTls";
import { formatListenAddress } from "./tui";
import { getDisplayHost } from "../core/util";
import { isLoopbackHost } from "../system/discovery";
import { EXIT } from "./cli";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";

const CONNECT_TIMEOUT_MS = 3000;
const RPC_TIMEOUT_MS = 10_000;
const PAIRING_POLL_MS = 1000;

// no daemon is running for this data directory
export class DaemonNotRunning extends Error {}

interface Handshake {
    port: number;
    token: string | null;
    pid?: number;
    listen?: { host: string; port: number; secure: boolean };
}

function readHandshake(): Handshake {
    const file = craneHandshakePath();
    let raw: string;
    try {
        raw = fs.readFileSync(file, "utf8");
    } catch (err) {
        if (errorCode(err) === "ENOENT") {
            throw new DaemonNotRunning(`No Paperboard server daemon is running for ${getPaperboardDir()}.`);
        }
        throw new Error(`Could not read ${file}: ${errorMessage(err)}`);
    }
    const parsed = JSON.parse(raw);
    if (typeof parsed?.port !== "number" || !Number.isInteger(parsed.port) || (parsed.token !== null && typeof parsed.token !== "string")) {
        throw new Error(`${file} is not a daemon handshake (no port or token).`);
    }
    const listen = parsed.listen;
    return {
        port: parsed.port,
        token: parsed.token || null,
        ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
        ...(listen && typeof listen.host === "string" && typeof listen.port === "number" ? { listen: { host: listen.host, port: listen.port, secure: listen.secure === true } } : {}),
    };
}

export interface LocalDaemon {
    handshake: Handshake;
    /** Asks the daemon; the answer is checked against the action's shape (PaperAPI's protocol/rpc.ts). */
    call<A extends RpcAction>(action: A, params?: RpcParams<A>): Promise<RpcResult<A>>;
    close(): void;
}

export async function connectLocalDaemon(): Promise<LocalDaemon> {
    const handshake = readHandshake();
    const challenge = crypto.randomBytes(32).toString("hex");
    const ws = new WebSocket(`ws://127.0.0.1:${handshake.port}`, {
        headers: handshake.token ? { [DAEMON_CHALLENGE_HEADER]: challenge } : {},
        handshakeTimeout: CONNECT_TIMEOUT_MS,
    });
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => fail(new Error("The daemon did not answer within 3 seconds.")), CONNECT_TIMEOUT_MS);
        const fail = (err: Error) => {
            clearTimeout(timer);
            ws.removeAllListeners();
            ws.on("error", () => { /* the rejection below reports it */ });
            ws.terminate();
            const code = errorCode(err);
            reject(code === "ECONNREFUSED"
                ? new DaemonNotRunning(`No Paperboard server daemon is running for ${getPaperboardDir()} (its last one stopped without cleaning up).`)
                : err);
        };
        ws.once("error", fail);
        ws.once("close", () => fail(new Error("The daemon closed the connection before it was ready.")));
        const ready = () => {
            clearTimeout(timer);
            ws.removeAllListeners();
            resolve();
        };
        if (!handshake.token) {
            ws.once("open", ready);
            return;
        }
        ws.once("message", (data) => {
            try {
                const message = JSON.parse(String(data));
                if (message?.type !== DAEMON_PROOF_TYPE || !verifyDaemonProof(handshake.token!, challenge, message.proof)) {
                    fail(new Error(`The program on port ${handshake.port} could not prove it is this data directory's daemon.`));
                    return;
                }
                ready();
            } catch (err) {
                fail(err instanceof Error ? err : new Error(String(err)));
            }
        });
    });

    let nextId = 1;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
    const failAll = (err: Error) => {
        for (const [, p] of pending) { clearTimeout(p.timer); p.reject(err); }
        pending.clear();
    };
    ws.on("message", (data) => {
        let message: { type?: unknown; id?: unknown; error?: unknown; result?: unknown } | null = null;
        try { message = JSON.parse(String(data)); }
        catch (err) { failAll(new Error(`The daemon sent a message that is not JSON: ${errorMessage(err)}`)); return; }
        if (!message || message.type !== "response" || typeof message.id !== "number") return;
        const waiter = pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(String(message.error)));
        else waiter.resolve(message.result);
    });
    ws.on("close", () => failAll(new Error("The daemon closed the connection.")));
    ws.on("error", (err) => failAll(err));

    const call = <A extends RpcAction>(action: A, params?: RpcParams<A>): Promise<RpcResult<A>> => new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) { reject(new Error("The connection to the daemon is closed.")); return; }
        const id = nextId++;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`The daemon did not answer ${action} within ${RPC_TIMEOUT_MS / 1000} seconds.`));
        }, RPC_TIMEOUT_MS);
        pending.set(id, {
            resolve: (value) => resolve(value as RpcResult<A>),
            reject,
            timer,
        });
        ws.send(JSON.stringify({ id, action, params: { ...params, ...(handshake.token ? { token: handshake.token } : {}), v: PROTOCOL_VERSION } }));
    });

    if (handshake.token) await call("auth:verify", { token: handshake.token });
    return { handshake, call, close: () => ws.close() };
}

type PairingStatus = RpcResult<"system:pairing-status">;

export interface DaemonStatus {
    running: boolean;
    dataDir: string;
    version?: string;
    pid?: number;
    hostname?: string;
    listen?: { url: string; host: string; port: number; secure: boolean };
    auth?: boolean;
    pairing?: PairingStatus;
}

export async function readDaemonStatus(): Promise<DaemonStatus> {
    const dataDir = getPaperboardDir();
    let daemon: LocalDaemon;
    try {
        daemon = await connectLocalDaemon();
    } catch (err) {
        if (err instanceof DaemonNotRunning) return { running: false, dataDir };
        throw err;
    }
    try {
        const info = await daemon.call("system:info");
        const { listen, pid, token } = daemon.handshake;
        return {
            running: true,
            dataDir,
            version: info.version,
            hostname: info.hostname,
            ...(pid !== undefined ? { pid } : {}),
            ...(listen ? { listen: { url: formatListenAddress(listen.host, listen.port, listen.secure), ...listen } } : {}),
            auth: token !== null,
            ...(token !== null ? { pairing: await daemon.call("system:pairing-status") } : {}),
        };
    } finally {
        daemon.close();
    }
}

export async function runStatus(json: boolean): Promise<number> {
    const status = await readDaemonStatus();
    if (json) {
        console.log(JSON.stringify(status, null, 2));
        return status.running ? EXIT.OK : EXIT.NOT_RUNNING;
    }
    if (!status.running) {
        console.log(`The Paperboard server daemon is not running for ${status.dataDir}.`);
        return EXIT.NOT_RUNNING;
    }
    const rows: [string, string][] = [
        ["Version", status.version ?? ""],
        ...(status.pid !== undefined ? [["PID", String(status.pid)] as [string, string]] : []),
        ...(status.listen ? [["Listening", status.listen.url] as [string, string]] : []),
        ["Data", status.dataDir],
    ];
    if (!status.auth) rows.push(["Pairing", "off (--no-auth)"]);
    else if (status.pairing) {
        const n = status.pairing.computers.length;
        rows.push(["Paired", n === 1 ? "1 computer" : `${n} computers`]);
        if (status.pairing.active) rows.push(["Pairing", "open (a code is waiting to be entered)"]);
    }
    console.log("The Paperboard server daemon is running.");
    for (const [label, value] of rows) console.log(`  ${label.padEnd(10)} ${value}`);
    return EXIT.OK;
}

function printPairingHelp(code: string, listen: { host: string; port: number } | undefined): void {
    console.log(`Pairing code: ${code.slice(0, 3)} ${code.slice(3)}`);
    console.log("");
    // a daemon on loopback serves plain HTTP: Paperboard pairs only a daemon it reaches encrypted
    if (listen && isLoopbackHost(listen.host)) {
        console.log(`This daemon only listens on ${listen.host}, without encryption, so Paperboard can't pair with it.`);
        console.log("Start it with --host 0.0.0.0 to pair it from Paperboard over your network.");
    } else {
        const address = listen ? `${getDisplayHost(listen.host)}:${listen.port}` : null;
        console.log("In Paperboard on the other computer, press Add Computer and pick this computer,");
        console.log(`${address ? `or choose Custom IP and type ${address}. Then ` : "then "}enter the code.`);
    }
    console.log("");
}

/**
 * Opens pairing, prints the code and waits for a computer to pair. Ctrl+C
 * (or, with json, stdin ending) closes pairing again, so no code is left
 * open behind the user's back. With json, the first line is {code, listen,
 * fingerprint} and the last {paired}: Paperboard setting a computer up over
 * SSH pins that fingerprint before it sends the code.
 */
export async function runPair(json = false): Promise<number> {
    const daemon = await connectLocalDaemon();
    if (!daemon.handshake.token) {
        daemon.close();
        throw new Error("This daemon runs with --no-auth, so there is nothing to pair.");
    }
    const listen = daemon.handshake.listen;
    if (json && (!listen || isLoopbackHost(listen.host))) {
        daemon.close();
        throw new Error(`This daemon only listens on ${listen?.host ?? "this computer"}, without encryption, so Paperboard can't pair with it. Start it with --host 0.0.0.0.`);
    }
    const cert = json ? readTlsCert(getLocalDir()) : null;
    if (json && !cert) {
        daemon.close();
        throw new Error("This daemon has no TLS certificate yet, so Paperboard can't pair with it.");
    }
    let interrupted = false;
    let wake: (() => void) | null = null;
    const onInterrupt = () => {
        interrupted = true;
        wake?.();
    };
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onInterrupt);
    // whoever reads the JSON holds stdin open: its end (an SSH channel
    // closing, or the connection dropping) closes pairing as Ctrl+C would,
    // since sshd without a terminal sends no signal
    if (json) {
        process.stdin.once("end", onInterrupt);
        process.stdin.resume();
    }
    try {
        const before = await daemon.call("system:pairing-status");
        const known = new Set(before.computers.map((c) => `${c.name}\n${c.pairedAt}`));
        const { code } = await daemon.call("system:pairing-start");
        if (json) console.log(JSON.stringify({ code, listen: { host: listen!.host, port: listen!.port }, fingerprint: certFingerprint(cert!) }));
        else printPairingHelp(code, listen);
        if (!json) console.log("Waiting for a computer to pair... (Ctrl+C cancels)");
        for (;;) {
            await new Promise<void>((resolve) => {
                wake = resolve;
                setTimeout(resolve, PAIRING_POLL_MS);
            });
            wake = null;
            if (interrupted) {
                await daemon.call("system:pairing-cancel");
                // with json, no one may be reading any more
                if (!json) console.log("Pairing cancelled.");
                return EXIT.INTERRUPTED;
            }
            const status = await daemon.call("system:pairing-status");
            if (status.active) continue;
            const paired = status.computers.find((c) => !known.has(`${c.name}\n${c.pairedAt}`));
            if (paired) {
                console.log(json ? JSON.stringify({ paired: paired.name }) : `Paired with ${paired.name || "a computer"}.`);
                return EXIT.OK;
            }
            console.error("Pairing ended without a computer pairing (cancelled on the daemon, or too many wrong codes). Run papercrane pair again for a new code.");
            return EXIT.FAILURE;
        }
    } finally {
        process.off("SIGINT", onInterrupt);
        process.off("SIGTERM", onInterrupt);
        if (json) {
            process.stdin.off("end", onInterrupt);
            process.stdin.pause();
        }
        daemon.close();
    }
}

function waitSupervisorExit(client: SupervisedProcessClient, ms: number): Promise<boolean> {
    if (!client.isConnected()) return Promise.resolve(true);
    return new Promise((resolve) => {
        const onExit = () => {
            clearTimeout(timer);
            resolve(true);
        };
        const timer = setTimeout(() => {
            client.off("exit", onExit);
            resolve(false);
        }, ms);
        client.on("exit", onExit);
    });
}

async function stopDetachedSupervisors(graceMs = 3000): Promise<number> {
    const socketsDir = getSocketsDir();
    if (!fs.existsSync(socketsDir)) return 0;
    const files = await fs.promises.readdir(socketsDir);
    const live: SupervisedProcessClient[] = [];
    for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const stem = file.slice(0, -".json".length);
        let id: unknown;
        try {
            id = JSON.parse(await fs.promises.readFile(path.join(socketsDir, file), "utf8"))?.id;
        } catch {
            continue; // quiet: unreadable metadata is skipped during closeall sweep
        }
        if (typeof id !== "string" || !id || stem !== supervisorEndpointName(id)) continue;
        const client = new SupervisedProcessClient(id);
        if (await client.connect()) live.push(client);
        else client.destroy();
    }
    if (live.length === 0) return 0;
    for (const client of live) client.kill("SIGTERM");
    await Promise.all(live.map(async (client) => {
        const exited = await waitSupervisorExit(client, graceMs);
        if (!exited && client.isConnected()) {
            client.kill("SIGKILL");
            await waitSupervisorExit(client, 3000);
        }
        client.destroy();
    }));
    return live.length;
}

export interface CloseAllResult {
    daemonRunning: boolean;
    services: number;
    workloads: number;
}

/**
 * Cleanly stops every running panel service and supervised workload for this
 * data directory, whether the daemon is running or stopped.
 */
export async function runCloseAll(json = false): Promise<number> {
    let result: CloseAllResult;
    let daemon: LocalDaemon | null = null;
    try {
        daemon = await connectLocalDaemon();
    } catch (err) {
        if (!(err instanceof DaemonNotRunning)) throw err;
    }
    if (daemon) {
        try {
            const stopped = await daemon.call("system:close-all");
            result = { daemonRunning: true, services: stopped.services, workloads: stopped.workloads };
        } finally {
            daemon.close();
        }
    } else {
        const workloads = await stopDetachedSupervisors();
        result = { daemonRunning: false, services: 0, workloads };
    }
    if (json) {
        console.log(JSON.stringify(result, null, 2));
        return EXIT.OK;
    }
    if (result.services === 0 && result.workloads === 0) {
        console.log("No panel services or supervised workloads are running.");
        return EXIT.OK;
    }
    const parts: string[] = [];
    if (result.services > 0) parts.push(result.services === 1 ? "1 panel service" : `${result.services} panel services`);
    if (result.workloads > 0) parts.push(result.workloads === 1 ? "1 supervised workload" : `${result.workloads} supervised workloads`);
    console.log(`Stopped ${parts.join(" and ")}.`);
    return EXIT.OK;
}
