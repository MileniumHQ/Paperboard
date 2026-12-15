// The daemon's servers: what one start builds (engine, auth, HTTP and
// WebSocket listeners), how it ends (daemonLifecycle), and the port retry
// that reclaims a port from this computer's own stale daemon.
import type { PaperSymbol } from "@mileniumhq/paperapi";
import * as http from "http";
import * as https from "https";
import * as path from "path";
import * as crypto from "crypto";
import type { Duplex } from "stream";
import { WebSocketServer, type WebSocket } from "ws";
import { PaperCraneEngine } from "../engine/index";
import { WORKLOAD_STOP_GRACE_MS } from "../engine/workloads";
import { PaperCraneAuth } from "../security/auth";
import { handleHttpRequest } from "./http";
import { createHostAuthorityCheck } from "./hostAuthority";
import { davMaxUploadBytes } from "./dav";
import { DavSessionStore } from "./davAuth";
import { setupWebSocketServer } from "./ws";
import { PRE_AUTH_MAX_PAYLOAD, UPGRADE_TOKEN_HEADER } from "./wsFrames";
import { PaperCraneTui } from "../cli/tui";
import { getDetailedOsInfo } from "../system/osInfo";
import { advertisePaperCrane, isLoopbackHost, type AdvertisementHandle } from "../system/discovery";
import { writeFileAtomicSync } from "../core/storage";
import { getDisplayHost, listenHost } from "../core/util";
import { DEFAULT_LISTEN_PORT, EXIT } from "../cli/cli";
import { getLocalDir, getPaperboardDir, ensurePrivateDir } from "../core/paths";
import {
    craneHandshakePath, removeCraneHandshake,
    DAEMON_CHALLENGE_HEADER, DAEMON_PROOF_TYPE, isDaemonChallenge, daemonProof,
} from "../security/handshake";
import { loadOrCreateTlsIdentity, type TlsIdentity } from "../security/tlsIdentity";
import { certFingerprint } from "../security/pinnedTls";
import { logger } from "../core/logger";
import { NetworkPort, NETWORK_HOST } from "../peers/networkPort";
import { PanelSync } from "../peers/panelSync";
import { PanelKeeper } from "../peers/panelKeeper";
import { Peers } from "../peers/peers";
import { blocksMcp, blocksMcpFor, type BlocksMcp } from "../mcp/server";
import { DaemonCloud } from "../cloud/index";
import { blocksTools } from "../mcp/tools";
import { daemonComputers } from "../mcp/reach";
import { PanelServicesManager } from "../panels/panelServices";
import { backupServiceFor } from "../rpc/backups";
import { BlockFiles, blockFilesFor } from "./blockFiles";
import { BlockSecrets, blockSecretsFor } from "./blockSecrets";
import { portRegistryFor } from "../rpc/ports";
import { problemsFor } from "../rpc/problems";
import { clipProblemReport } from "@mileniumhq/paperapi/problemShape";
import { readDaemonStatus } from "../cli/localControl";
import { killStalePaperCrane, removePidFile, writePidFile } from "../core/pidFile";
import { errorCode, errorMessage } from "@mileniumhq/paperapi/errors";
import { isCompiledCrane, SelfUpdater } from "../packages/selfUpdate";
import { restartsOnFailure } from "../system/serviceManager";
import { windowsFirewallWarning } from "../system/windowsFirewall";
import { t } from "../lang";

export const DEFAULT_PORT =
    Number(process.env.PAPERCRANE_PORT) || DEFAULT_LISTEN_PORT;
// bind all interfaces by default — running remotely is PaperCrane's job.
// every RPC still requires a token, and a non-loopback bind is TLS only.
// "::" is every network, IPv4 and IPv6: a .local name often resolves to IPv6 only
export const DEFAULT_HOST = process.env.PAPERCRANE_HOST || "::";

export interface ServerOptions {
    port?: number;
    host?: string;
    noAuth?: boolean;
    headless?: boolean;
    startPairing?: boolean;
    // Provision a single known token, pairing stays disabled
    staticToken?: string;
    // Path to the paired-computers registry enabling remote tunnels
    remotesFile?: string;
    // mDNS announcement on non-loopback binds (default on)
    advertise?: boolean;
    // stop, as on SIGTERM, once the process that started the daemon is gone
    exitWithParent?: boolean;
    // embedded desktop mode: supervisors exit if this process dies, and
    // SIGTERM/SIGINT are owned by the embedding app instead of leaving workloads alive
    stopWorkloadsOnExit?: boolean;
}

export interface ServerInstance {
    server: http.Server | https.Server;
    wss: WebSocketServer;
    engine: PaperCraneEngine;
    auth: PaperCraneAuth;
    port: number;
    // plaintext loopback port for this machine's own clients (crane.json,
    // panel services). Equals port when the daemon is loopback-only.
    localPort: number;
    host: string;
    /** other computers can reach this daemon */
    isOpenToNetwork: () => boolean;
    /** Paperboard Cloud remote access & mesh sync coordinator */
    cloud: DaemonCloud;
    stop: () => Promise<void>;
}

// what every listen attempt of one start shares
interface DaemonConfig {
    options: ServerOptions;
    host: string;
    noAuth: boolean;
    headless: boolean;
    staticToken: string | null;
    // set off loopback: reachable from other computers = TLS with this
    // computer's pinned identity. Plaintext exists only on loopback.
    tlsIdentity: TlsIdentity | null;
    icon: PaperSymbol;
}

// handshake file for local clients, written on every listen. Throws: a
// daemon whose handshake was not written is unreachable to its own host,
// so startup fails instead of reporting a ready server nobody can find.
// pid and listen are for `papercrane status`, which reports the address
// other computers use (port is this computer's own loopback port)
function writeCraneJson(file: string, port: number, token: string | null, startId: string, listen: { host: string; port: number; secure: boolean }) {
    ensurePrivateDir(path.dirname(file));
    writeFileAtomicSync(
        file,
        JSON.stringify({ port, token, startId, pid: process.pid, listen }, null, 2),
        { mode: 0o600 },
    );
}

// One daemon per data directory. A second one would overwrite crane.json,
// hiding the first from every local client, and delete it on exit. Only a
// daemon that proves it holds this folder's token counts: a stale crane.json
// whose port another program now answers on owns nothing.
async function refuseRunningDaemon(): Promise<void> {
    let status: Awaited<ReturnType<typeof readDaemonStatus>>;
    try {
        status = await readDaemonStatus();
    } catch (err) {
        logger.warn(
            `[Paperboard Server] ${craneHandshakePath()} names no daemon that answers for this data directory (${errorMessage(err)}); starting a new one.`,
        );
        return;
    }
    if (!status.running) return;
    throw new Error(
        `A Paperboard server daemon is already running for ${status.dataDir}${status.pid !== undefined ? ` (PID ${status.pid})` : ""}. Stop it first, or start this one with another --data-dir.`,
    );
}

export async function startPaperCraneServer(
    options: ServerOptions = {},
): Promise<ServerInstance> {
    const host = options.host ?? DEFAULT_HOST;
    if (options.noAuth && !isLoopbackHost(host)) {
        throw new Error(`--no-auth only runs on a loopback host, not ${host}`);
    }
    await refuseRunningDaemon();

    // a rejection nobody handled must never kill the daemon wordlessly
    const g = globalThis as typeof globalThis & { __papercraneRejectionGuard?: boolean };
    if (!g.__papercraneRejectionGuard) {
        g.__papercraneRejectionGuard = true;
        process.on("unhandledRejection", (reason) => {
            const detail = reason instanceof Error ? reason.stack || reason.message || reason : reason;
            logger.error("[Paperboard Server] unhandled rejection (daemon stays up):", detail);
        });
    }
    const noAuth = options.noAuth ?? false;
    if (noAuth) {
        console.warn("[Paperboard Server] WARNING: --no-auth disables authentication. Any local program can control this daemon and its data. Use only for development on a trusted, single-user machine.");
    }
    const config: DaemonConfig = {
        options,
        host,
        noAuth,
        headless: options.headless ?? false,
        staticToken: options.staticToken ?? (noAuth ? null : crypto.randomBytes(24).toString("hex")),
        tlsIdentity: isLoopbackHost(host) ? null : loadOrCreateTlsIdentity(getLocalDir()),
        icon: (await getDetailedOsInfo()).icon,
    };

    const port = options.port ?? DEFAULT_PORT;
    for (;;) {
        try {
            return await listenOnce(config, port);
        } catch (err) {
            const inUse = errorCode(err) === "EADDRINUSE" || /already in use|in use/i.test(errorMessage(err));
            if (!inUse) throw err;
            if (await killStalePaperCrane(port)) continue;
            // Port is held by a foreign, non-PaperCrane application.
            // The caller prints it (main.ts fatalCliError) or shows it
            // (the desktop app): printing it here too said it twice
            throw Object.assign(
                new Error(
                    `Port ${port} is already in use by another application.\n` +
                    `  Run with --port <number> to choose a different port, or free up port ${port} first.`,
                ),
                { code: "EADDRINUSE", port },
            );
        }
    }
}

// The listeners of one attempt: the main server (TLS off loopback), the
// plaintext loopback server beside a TLS one, and the WebSocket server both
// upgrade into.
// A network port opened later (NetworkPort) is served the same way.
function createListeners(config: DaemonConfig, engine: PaperCraneEngine, auth: PaperCraneAuth, networkChanged: () => void, exitForUpdate: () => void) {
    const { tlsIdentity, staticToken } = config;
    const sessions = new DavSessionStore();
    // made once the peers it reaches other computers through are
    let mcp: BlocksMcp | null = null;
    let cloud: DaemonCloud | null = null;
    const onRequest = (req: http.IncomingMessage, res: http.ServerResponse, allowsHost: (authority: string | undefined) => boolean) => {
        try {
            handleHttpRequest(engine, req, res, { auth, sessions, allowsHost, mcp, cloud });
        } catch (err) {
            logger.error(`[Paperboard Server] ${req.method} ${req.url} failed (staying up):`, err);
            try {
                if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
                res.end("Internal Server Error");
            } catch { res.destroy(); }
        }
    };
    const server = tlsIdentity
        ? https.createServer({ key: tlsIdentity.key, cert: tlsIdentity.cert })
        : http.createServer();
    const localServer = tlsIdentity ? http.createServer() : null;
    // a service's block file comes over loopback as fast as it's made (a download a flow
    // saves), which can take longer than Node's five minutes for a whole request
    (localServer ?? server).requestTimeout = 0;
    // An upload that waits for a go-ahead (Expect: 100-continue) and
    // declares more than the upload cap is refused before its body
    // is sent. Refused while the body is still arriving, the
    // closing connection resets on Windows and the client loses the
    // 413 for "ECONNRESET". Every other request goes on as usual.
    const onCheckContinue = (req: http.IncomingMessage, res: http.ServerResponse, allowsHost: (authority: string | undefined) => boolean) => {
        const declared = Number(req.headers["content-length"]);
        const cap = davMaxUploadBytes();
        if ((req.method || "").toUpperCase() === "PUT" && Number.isFinite(declared) && declared > cap) {
            res.writeHead(413, { "Content-Type": "text/plain", Connection: "close" });
            res.end(`The file is larger than this computer accepts (${cap} bytes)`);
            return;
        }
        res.writeContinue();
        onRequest(req, res, allowsHost);
    };

    const wss = new WebSocketServer({ noServer: true });
    // A socket takes the frame size it was upgraded with. One from the
    // network that brings no credential gets the pre-auth size, for good.
    const upgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer, network: boolean, done: (ws: WebSocket) => void) => {
        const presented = req.headers[UPGRADE_TOKEN_HEADER];
        if (!network || auth.noAuth || (typeof presented === "string" && auth.matchToken(presented))) {
            wss.handleUpgrade(req, socket, head, done);
            return;
        }
        const full = wss.options.maxPayload;
        // handleUpgrade reads it while it runs, in ws and in Bun's ws alike
        wss.options.maxPayload = Math.min(full ?? PRE_AUTH_MAX_PAYLOAD, PRE_AUTH_MAX_PAYLOAD);
        try { wss.handleUpgrade(req, socket, head, done); }
        finally { wss.options.maxPayload = full; }
    };
    const serve = (listener: http.Server | https.Server, allowsHost: (authority: string | undefined) => boolean, network: boolean) => {
        listener.on("request", (req, res) => onRequest(req, res, allowsHost));
        listener.on("checkContinue", (req, res) => onCheckContinue(req, res, allowsHost));
        listener.on("upgrade", (req, socket, head) => {
            if (!allowsHost(req.headers.host)) {
                socket.end("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                return;
            }
            upgrade(req, socket, head, network, (ws) => {
                const challenge = req.headers[DAEMON_CHALLENGE_HEADER];
                if (staticToken && isDaemonChallenge(challenge)) {
                    ws.send(JSON.stringify({ type: DAEMON_PROOF_TYPE, proof: daemonProof(staticToken, challenge) }));
                }
                wss.emit("connection", ws, req);
            });
        });
    };
    serve(server, createHostAuthorityCheck(config.host), tlsIdentity !== null);
    if (localServer) serve(localServer, createHostAuthorityCheck(), false);

    const network = new NetworkPort({
        dir: getLocalDir(),
        preferredPort: DEFAULT_PORT,
        serve: (listener, allowsHost) => serve(listener, allowsHost, true),
        own: () => {
            const address = server.address();
            return tlsIdentity && address && typeof address === "object" ? { port: address.port, cert: tlsIdentity.cert } : null;
        },
        refusal: config.noAuth ? "This daemon runs with --no-auth, so other computers can't be paired with it" : null,
        advertise: config.options.advertise !== false ? config.icon : null,
        onChange: networkChanged,
    });
    const peers = new Peers({ dir: getLocalDir(), panels: new PanelSync(path.join(getPaperboardDir(), "sync")), auth, network, installed: () => engine.installedPanels(), icon: config.icon });
    network.setIcon(peers.ownIcon());
    peers.on("change", () => network.setIcon(peers.ownIcon()));
    backupServiceFor(engine).usePeers(peers);
    blockFilesFor(engine, () => new BlockFiles(path.join(getLocalDir(), "block-files"), () => peers.ownId())).open(peers);
    blockSecretsFor(engine, () => new BlockSecrets(() => peers.ownId())).open(peers);
    const keeper = new PanelKeeper({ peers, engine, onRemoved: (panelId) => problemsFor(engine).clear(panelId) });
    mcp = blocksMcpFor(engine, () => blocksMcp(blocksTools(daemonComputers(engine, peers))));
    cloud = new DaemonCloud({
        dir: getLocalDir(),
        peers,
        mcp,
        getLocalEndpoint: () => {
            const addr = (localServer ?? server).address();
            const localPort = addr && typeof addr === "object" ? addr.port : 0;
            return { port: localPort, token: staticToken };
        },
    });
    setupWebSocketServer(wss, engine, auth, {
        remotesFile: config.options.remotesFile,
        staticToken,
        peers,
        keeper,
        networkOpen: () => network.current() !== null,
        exitForUpdate,
    });
    return { server, localServer, wss, network, peers, keeper, cloud };
}

interface DaemonParts {
    config: DaemonConfig;
    engine: PaperCraneEngine;
    auth: PaperCraneAuth;
    panelServices: PanelServicesManager;
    server: http.Server | https.Server;
    localServer: http.Server | null;
    wss: WebSocketServer;
    peers: Peers;
    keeper: PanelKeeper;
    cloud: DaemonCloud;
    /** the compiled papercrane's own updates; null in the desktop app, which updates itself */
    selfUpdater: SelfUpdater | null;
    removeHandshake: () => void;
}

// How a running daemon ends. Three ways, each with its own workload policy:
// - stop() (the TUI, an embedding app): stops the panel services and the
//   workloads, each with its SIGTERM grace (a workload's is long enough for a
//   game server to save its world), and closes the servers; an interactive
//   daemon then exits.
// - SIGTERM/SIGINT: ends the daemon, never the workloads it supervises: a
//   service manager's stop or restart (an OS update, a crane update) must
//   not take a game server down. The next daemon adopts them. Panel
//   services get their grace to finish a write. exitForUpdate()
//   (system:update) stops the same way, exiting with EXIT.RESTART for the
//   service manager to start the new binary.
// - any other process exit: children must never outlive the daemon, so
//   services and workloads are killed, unless a signal already chose to
//   leave the workloads running. An embedded daemon's workloads are let go
//   instead: their supervisors are tied to the app's process
//   (--exit-with-parent) and stop them, with the same grace, once it is gone.
function daemonLifecycle(parts: DaemonParts) {
    const { config, engine, auth, panelServices, server, localServer, wss, peers, keeper, cloud, selfUpdater, removeHandshake } = parts;
    let advertisement: AdvertisementHandle | null = null;
    const announceIcon = () => advertisement?.setIcon(peers.ownIcon());
    const stopAdvertising = () => {
        peers.off("change", announceIcon);
        advertisement?.stop();
        advertisement = null;
    };
    let leavingWorkloads = false;

    const onExit = () => {
        try {
            removeHandshake();
            auth.flushTokenStore();
        } finally {
            panelServices.stopAll();
            if (leavingWorkloads || config.options.stopWorkloadsOnExit) engine.releaseAllClients();
            else engine.killAllClients();
        }
    };
    const leave = async (code: number) => {
        removeHandshake();
        leavingWorkloads = true;
        engine.releaseAllClients();
        try {
            stopAdvertising();
        } catch (err) { logger.warn("[Paperboard Server] the mDNS advertisement did not stop:", err); }
        keeper.stop();
        cloud.stop();
        selfUpdater?.stop();
        await panelServices.stopAllServices();
        peers.stop();
        blockSecretsFor(engine).stop();
        // one a transfer still holds open is gone at the next start (open wipes the folder)
        try { blockFilesFor(engine).stop(); }
        catch (err) { logger.warn("[Paperboard Server] the files blocks were handing on weren't all deleted:", err); }
        removePidFile();
        process.exit(code);
    };
    const onSignal = () => leave(EXIT.OK);
    let stopping: Promise<void> | null = null;
    const stop = (): Promise<void> => {
        if (stopping) return stopping;
        let handshakeFailure: unknown;
        try { removeHandshake(); }
        catch (err) { handshakeFailure = err; }
        process.off("SIGTERM", onSignal);
        process.off("SIGINT", onSignal);
        // every step runs whatever the one before did; each failure is named
        const step = (what: string, run: () => void) => {
            try { run(); }
            catch (err) { logger.error(`[Paperboard Server] while stopping, ${what} failed:`, err); }
        };
        step("saving the paired tokens", () => auth.flushTokenStore());
        step("closing the token store", () => auth.dispose());
        step("stopping the mDNS advertisement", stopAdvertising);
        step("leaving the panels as they are", () => keeper.stop());
        step("stopping Paperboard Cloud relay and mesh sync", () => cloud.stop());
        step("stopping its own updates", () => selfUpdater?.stop());
        step("leaving the backup locations as they are", () => backupServiceFor(engine).locations.stop());
        step("closing the network port", () => peers.stop());
        const closeServers = new Promise<void>((resolve) => {
            let settled = false;
            const done = () => {
                if (settled) return;
                settled = true;
                resolve();
            };
            step("closing the servers", () => {
                // ws 8 leaves connected sockets open on close(); a
                // stopped daemon must not keep serving them
                for (const client of wss.clients) client.close(1001, "Paperboard Server stopped");
                wss.close();
                localServer?.close();
                server.close(done);
            });
            // never hang forever if a keep-alive socket lingers
            const timer = setTimeout(done, 1000);
            timer.unref?.();
        });
        stopping = (async () => {
            await Promise.allSettled([
                panelServices.stopAllServices(3000).catch((err) => logger.error("[Paperboard Server] while stopping, ending panel services failed:", err)),
                engine.disposeClients(WORKLOAD_STOP_GRACE_MS).catch((err) => logger.error("[Paperboard Server] while stopping, ending the workloads failed:", err)),
                closeServers,
            ]);
            // last-resort sync sweep for anything that survived the grace period
            step("sweeping remaining panel services", () => panelServices.stopAll());
            step("sweeping remaining workloads", () => engine.killAllClients());
            // once nothing can still be writing one
            step("deleting the files blocks were handing on", () => blockFilesFor(engine).stop());
            step("forgetting the secrets blocks were handing on", () => blockSecretsFor(engine).stop());
            process.off("exit", onExit);
            if (!config.noAuth && !config.headless) {
                process.exit(0);
            }
            if (handshakeFailure) throw handshakeFailure;
        })();
        return stopping;
    };

    return {
        stop,
        // from here on the process's own end follows the policy above.
        // An embedded daemon (stopWorkloadsOnExit) leaves SIGTERM/SIGINT to
        // the app, which quits through stop().
        arm() {
            process.once("exit", onExit);
            if (!config.options.stopWorkloadsOnExit) {
                process.once("SIGTERM", onSignal);
                process.once("SIGINT", onSignal);
            }
        },
        /** announces this computer, its icon as it changes too, until the daemon stops */
        advertise(handle: AdvertisementHandle | null) {
            advertisement = handle;
            if (handle) peers.on("change", announceIcon);
        },
        exitForUpdate() {
            process.off("SIGTERM", onSignal);
            process.off("SIGINT", onSignal);
            void leave(EXIT.RESTART);
        },
    };
}

// The process that started this one, read as the module loads: by the time
// the daemon is ready, a parent that died during startup has already been
// replaced by init or a subreaper, and process.ppid would name that instead
const launchedBy = process.ppid;

// A Windows user task runs the daemon under conhost --headless, and ending
// the task ends only conhost: the daemon then stops the way a signal stops
// it, leaving its workloads for the next daemon
function followParent(): void {
    const stop = () => {
        clearInterval(timer);
        logger.info(`[Paperboard Server] the process that started the daemon (PID ${launchedBy}) is gone; stopping`);
        process.emit("SIGTERM");
    };
    const check = () => {
        // POSIX hands an orphan to init or a subreaper, so a changed (or
        // init's) parent PID is a parent that is gone
        if (launchedBy <= 1 || process.ppid !== launchedBy) return stop();
        try {
            process.kill(launchedBy, 0);
        } catch (err) {
            // quiet: EPERM is a parent that is there, only not ours to signal
            if (errorCode(err) === "EPERM") return;
            stop();
        }
    };
    const timer = setInterval(check, 2000);
    timer.unref();
    // soon, not now: a stop that starts in the middle of startup would race it
    setImmediate(check);
}

// One attempt to listen on a port. Builds the attempt's own engine, auth and
// servers, and settles once the daemon is ready; a failed bind tears all of
// it down before rejecting, so a retry starts clean.
function listenOnce(config: DaemonConfig, port: number): Promise<ServerInstance> {
    const { options, host, noAuth, headless, staticToken, tlsIdentity } = config;
    return new Promise((resolve, reject) => {
        const panelServices = new PanelServicesManager(getPaperboardDir());
        const engine = new PaperCraneEngine(
            undefined,
            panelServices,
            undefined,
            undefined,
            options.stopWorkloadsOnExit ? { exitWithParentPid: process.pid } : undefined,
        );
        const auth = new PaperCraneAuth(noAuth, undefined, undefined);
        if (staticToken && !noAuth) auth.injectToken(staticToken, "host");
        // the address other computers use, for `papercrane status` and `pair`
        const networkChanged = () => {
            const open = network.current();
            const local = (localServer ?? server).address();
            if (!local || typeof local !== "object") return;
            writeCraneJson(handshakeFile, local.port, staticToken, startId, open && !tlsIdentity
                ? { host: NETWORK_HOST, port: open.port, secure: true }
                : { host, port: (server.address() as { port: number }).port, secure: tlsIdentity !== null });
        };
        const { server, localServer, wss, network, peers, keeper, cloud } = createListeners(config, engine, auth, networkChanged, () => lifecycle.exitForUpdate());
        const handshakeFile = craneHandshakePath();
        const startId = crypto.randomUUID();
        // once a release of itself is in place it stops, when a service manager starts it again
        const restartForUpdate = async () => {
            if (!(await restartsOnFailure())) return false;
            lifecycle.exitForUpdate();
            return true;
        };
        const selfUpdater = isCompiledCrane() ? new SelfUpdater({ engine, execPath: process.execPath, restart: restartForUpdate }) : null;
        const lifecycle = daemonLifecycle({
            config, engine, auth, panelServices, server, localServer, wss, peers, keeper, cloud, selfUpdater,
            removeHandshake: () => removeCraneHandshake(handshakeFile, startId),
        });

        // this attempt is over: nothing it built stays open
        const abandon = (err: unknown) => {
            try {
                cloud.stop();
                keeper.stop();
                peers.stop();
                for (const client of wss.clients) client.terminate();
                wss.close();
                localServer?.close();
                server.close();
            } catch (closeErr) { logger.warn("[Paperboard Server] the servers that failed to listen did not close:", closeErr); }
            engine.releaseAllClients();
            blockSecretsFor(engine).stop();
            try { blockFilesFor(engine).stop(); }
            catch (stopErr) { logger.warn("[Paperboard Server] the failed attempt's block files did not close:", stopErr); }
            try { auth.dispose(); }
            catch (disposeErr) { logger.error("[Paperboard Server] the failed attempt's token store did not close:", disposeErr); }
            reject(err);
        };

        // sync and async bind errors go through one handler; once the port
        // is ours a socket error never tears the server down
        let settled = false;
        const onListenError = (err: unknown) => {
            if (settled) {
                logger.debug("[Paperboard Server] server socket error after listen:", err instanceof Error ? err.message : err);
                return;
            }
            settled = true;
            abandon(err);
        };
        server.on("error", onListenError);
        // ws re-emits bind errors, so handle them here too
        wss.on("error", onListenError);

        const onReady = (actualPort: number, localPort: number) => {
            if (settled) return;
            // the handshake comes first: nothing starts behind a daemon
            // its own host cannot find
            try {
                writeCraneJson(handshakeFile, localPort, staticToken, startId, { host, port: actualPort, secure: tlsIdentity !== null });
            } catch (err) {
                logger.error("[Paperboard Server] could not write the crane.json handshake; not starting:", err);
                settled = true;
                abandon(err);
                return;
            }
            settled = true;
            lifecycle.arm();
            if (options.exitWithParent) followParent();
            portRegistryFor(engine).holdOwn([actualPort, localPort]);

            // a restore a crash interrupted is rolled back before any panel reads its
            // files; a panel whose files could not be put back says so, and its
            // service stays stopped rather than run on them half swapped. When which
            // panel is not known, no service starts.
            try {
                for (const failed of backupServiceFor(engine).recoverAtStartup()) {
                    const message = t("restore.interruptedKept", { reason: failed.error, folder: failed.kept });
                    if (failed.panelId === null) {
                        logger.error(`[Paperboard Server] an interrupted restore could not be read or undone: ${message}`);
                        panelServices.holdBackAll(t("restore.interruptedUnknownPanel", { reason: failed.error, folder: failed.kept }));
                        continue;
                    }
                    problemsFor(engine).report(failed.panelId, { key: "paperboard:interrupted-restore", title: t("restore.interruptedTitle"), message: clipProblemReport({ title: "", message }).message });
                    panelServices.holdBack(failed.panelId, t("restore.interruptedHeld", { message }));
                }
            } catch (err) {
                logger.error("[Paperboard Server] interrupted restores could not be looked for in backups/.work:", err);
                panelServices.holdBackAll(t("restore.lookFailed", { reason: errorMessage(err) }));
            }

            // Start background services for installed panels
            try {
                panelServices.init(localPort, auth, peers.ownId());
            } catch (err) {
                logger.error("[Paperboard Server] no panel service started: the panels folder could not be read:", err);
            }

            // this instance owns the port now: safe to sweep interrupted
            // artifacts (never before — see sweepStartupOrphans)
            engine.sweepStartupOrphans();
            // staged runtime updates nothing runs from any more (the
            // previous run's workloads are gone) install now
            void engine.applyReadyStagedPackages();

            // announce over mDNS, with who this daemon is: a loopback-only
            // daemon has no TLS identity and nothing to announce
            if (options.advertise !== false && tlsIdentity) {
                const advertisement = advertisePaperCrane({ port: actualPort, host, fingerprint: certFingerprint(tlsIdentity.cert), icon: peers.ownIcon() });
                lifecycle.advertise(advertisement);
            }

            backupServiceFor(engine).locations.start();
            peers.start().catch((err) => logger.error("[Paperboard Server] other computers can't reach this one: the network port did not open:", err));
            keeper.start();
            cloud.start();
            selfUpdater?.start();

            if (!headless) {
                writePidFile();
            }

            let tui: PaperCraneTui | null = null;
            if (noAuth || headless) {
                console.log(
                    `[Paperboard Server] Listening on ${tlsIdentity ? "https" : "http"}://${getDisplayHost(host)}:${actualPort}`,
                );
            } else {
                // pairing opens only when asked: [p] in the TUI, or
                // --start-pairing at launch. A daemon listening on the
                // LAN never offers a pairing code on its own.
                if (options.startPairing) {
                    auth.startPairing();
                }
                tui = new PaperCraneTui({
                    host,
                    port: actualPort,
                    secure: tlsIdentity !== null,
                    auth,
                    onStop: lifecycle.stop,
                });
                tui.start();
            }

            // a user-run papercrane that Windows Firewall blocks on this network
            // says so; with no rule yet, Windows asks on its own as it listens
            if (process.platform === "win32" && tlsIdentity !== null && !process.versions.electron) {
                void windowsFirewallWarning(process.execPath).then((warning) => {
                    if (!warning) return;
                    logger.warn(`[Paperboard Server] ${warning}`);
                    if (tui) tui.setWarning(warning);
                    else console.warn(`\n${warning}\n`);
                });
            }

            resolve({ server, wss, engine, auth, port: actualPort, localPort, host, isOpenToNetwork: () => tlsIdentity !== null || network.current() !== null, cloud, stop: lifecycle.stop });
        };

        const onListening = () => {
            // adopted only once the port is ours: an attempt that loses
            // it to a stale daemon holds no supervisor
            engine.recoverRunningSupervisors().catch((err) => {
                logger.error("[Paperboard Server] Failed to recover running supervisors:", err);
            });
            const addr = server.address();
            const actualPort = typeof addr === "object" && addr ? addr.port : port;
            if (!localServer) {
                onReady(actualPort, actualPort);
                return;
            }
            localServer.once("error", onListenError);
            localServer.listen(0, "127.0.0.1", () => {
                const local = localServer.address();
                onReady(actualPort, typeof local === "object" && local ? local.port : 0);
            });
        };

        try {
            server.listen(port, listenHost(host), onListening);
        } catch (err) {
            onListenError(err);
        }
    });
}
