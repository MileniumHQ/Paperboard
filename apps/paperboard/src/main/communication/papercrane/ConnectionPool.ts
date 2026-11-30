import { EventEmitter } from "events";
import * as os from "os";
import * as path from "path";
import { DEFAULT_PORT, getDetailedOsInfo, getNetworkIp } from "daemon";
import {
    readStateFileSync,
    writeJsonAtomicSync,
    sanitizeId,
} from "daemon/core/storage";
import { getLocalDir } from "daemon/core/paths";
import { logger } from "daemon/core/logger";
import { certFingerprint, pinnedRequest } from "daemon/security/pinnedTls";
import { readTlsCert } from "daemon/security/tlsIdentity";
import { remoteHosts } from "daemon/system/remotes";
import { bareHost, bracketHost, checkProbeTarget, isLoopback } from "./probeTarget";
import { PaperCraneClient } from "./PaperCraneClient";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { PEERS_EVENT } from "@mileniumhq/paperapi/channels";
import type { PeerIntroduction, PeerRecord } from "@mileniumhq/paperapi/protocol";
import type { IdentityPart } from "@mileniumhq/paperapi";
import type { ComputerInfo, ComputerReachResult, DiscoveredComputer } from "../../../shared/shellContract";

export interface StoredComputer {
    id: string;
    name: string;
    /** the address the computer is dialed at first: its .local name when it answers to one */
    host: string;
    /** the IP it last answered at, dialed alongside a .local host (absent when host is the IP) */
    address?: string;
    port: number;
    token?: string;
    // remote daemon certificate, pinned at pairing (remote computers only)
    cert?: string;
    os?: string;
    osVersion?: string;
    distroId?: string;
    distroName?: string;
    flavor?: IdentityPart;
    machine?: IdentityPart;
    board?: string;
    operator?: IdentityPart;
    arch?: string;
    isLocal?: boolean;
    /** paired both ways: this computer's daemon holds the pairing (its local/peers.json), and says when it's over */
    peer?: boolean;
}

type OsFacts = Pick<StoredComputer, "os" | "osVersion" | "distroId" | "distroName" | "flavor" | "machine" | "board" | "operator">;

/** What a daemon says the computer is: a layer it no longer reports is gone. */
function osFactsOf(from: OsFacts): OsFacts {
    return {
        os: from.os,
        osVersion: from.osVersion,
        distroId: from.distroId,
        distroName: from.distroName,
        flavor: from.flavor,
        machine: from.machine,
        board: from.board,
        operator: from.operator,
    };
}

// timeout = lost in transit, refusal = nothing listening there
export function classifyProbeError(err: any): string {
    const msg = String(err?.message || "");
    if (err?.name === "TimeoutError" || /aborted|timeout/i.test(msg)) {
        return "Timed out with no response. The computer may be offline, on a different network, or its firewall is blocking the Paperboard server daemon";
    }
    const code = (err as any)?.cause?.code || (err as any)?.code;
    if (code === "ECONNREFUSED") {
        return "Connection refused. The Paperboard server daemon isn't running on that computer";
    }
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
        return "Host not found. Check the address";
    }
    if (code === "EHOSTUNREACH" || code === "ENETUNREACH") {
        return "Network unreachable. Is this device on the same network?";
    }
    if (isPlaintextAnswer(err)) return NOT_THE_DAEMON;
    return msg || "Unreachable";
}

const NOT_THE_DAEMON = "Something other than Paperboard answered there. Check the port";
// a daemon started with --host 127.0.0.1 serves plain HTTP, which only this computer's own app may use
const LOOPBACK_DAEMON = "That server only accepts this computer. Start it with --host 0.0.0.0";

const OLDER_DAEMON = "Its Paperboard Server is too old to pair both ways. Update it, then try again";
const isUnknownAction = (err: unknown) => /^Unknown action/.test(errorMessage(err));

const OWN_DAEMON = "That's this computer's own Paperboard server, not another computer";

/** a plain (unencrypted) server answered where a paired daemon's TLS was expected */
function isPlaintextAnswer(err: any): boolean {
    const code = err?.cause?.code || err?.code;
    return code === "EPROTO" || /SSL|TLS|WRONG_VERSION_NUMBER/.test(String(err?.message || ""));
}

/** a name the computer answers to over mDNS, as opposed to an IP or a DNS name */
function isMdnsName(host: string): boolean {
    return /\.local$/i.test(host);
}

/** where a paired computer might be now; each is believed only once its pinned certificate answers there */
interface Sighting {
    name?: string;
    address?: string;
    port?: number;
}

export const LOCAL_COMPUTER_NAME = "This Computer";
const COMPUTER_NAME_MAX = 64;

// a name is shown on the rail and in every header; blank or huge is refused
export function checkComputerName(name: unknown): string {
    if (typeof name !== "string") throw new Error("A computer name must be text.");
    const trimmed = name.trim();
    if (!trimmed) throw new Error("A computer needs a name.");
    if (trimmed.length > COMPUTER_NAME_MAX) {
        throw new Error(`A computer name can be at most ${COMPUTER_NAME_MAX} characters.`);
    }
    return trimmed;
}

// every computer, including local, is served by a daemon
export class ConnectionPool extends EventEmitter {
    private computers: Map<string, StoredComputer> = new Map();
    private clients: Map<string, PaperCraneClient> = new Map();
    private activeId: string = "local";
    private configPath: string;
    // the newest sighting checked per computer: an older check's answer is dropped
    private sightings = new Map<string, number>();
    private sightingCounter = 0;
    // the newest look at the daemon's peers: an older one's answer is dropped
    private peersLook = 0;
    // computers being paired or removed here, whose records a look leaves alone
    private changingPeers = 0;
    /** resolves once this computer's record carries its OS details, or to why it can't */
    public readonly localRecorded: Promise<string | null>;

    constructor() {
        super();
        this.configPath = path.join(getLocalDir(), "paired_computers.json");
        this.loadConfig();
        this.localRecorded = this.ensureLocalComputer();
    }

    public async init(): Promise<void> {
        // warm local daemon so panels find a live endpoint
        try {
            await this.getClient("local").connect("127.0.0.1");
        } catch (err) {
            // the rail shows this computer offline, with the reason
            logger.warn("[ConnectionPool] the local Paperboard server is not answering yet:", err);
        }
        const failure = await this.localRecorded;
        if (failure) throw new Error(`This computer's OS details couldn't be read: ${failure}`);
    }

    private loadConfig() {
        // corrupt = quarantined (paired tokens and pinned certs kept for
        // recovery), never read as "no computers" and overwritten
        const raw = readStateFileSync<{
            activeId?: string;
            computers?: StoredComputer[];
        }>(this.configPath, {}, "paired computers") ?? {};
        this.activeId = raw.activeId || "local";
        if (Array.isArray(raw.computers)) {
            for (const c of raw.computers) {
                // skip corrupt records so one bad entry can't poison the pool
                if (!c || typeof c !== "object") continue;
                const id = sanitizeId(c.id);
                if (!id) continue;
                if (typeof c.host !== "string" || !c.host) continue;
                if (typeof c.port !== "number" || !Number.isFinite(c.port)) continue;
                // a pairing kept before hosts were stored bare may say "[::1]"
                this.computers.set(id, { ...c, id, host: bareHost(c.host) });
            }
        }
    }

    // throws: a pairing, rename or removal that was not saved must not
    // report success (the caller's IPC answer carries the failure)
    private saveConfig() {
        const data = {
            activeId: this.activeId,
            computers: Array.from(this.computers.values()),
        };
        writeJsonAtomicSync(this.configPath, data, { mode: 0o600 });
    }

    // this computer is always listed, so a failure to read its OS details
    // (init() throws it) never turns into "Unknown computer: local"
    private ensureLocalComputer(): Promise<string | null> {
        const localComp: StoredComputer = {
            id: "local",
            // a name the person gave this computer outlives the refresh
            name: this.computers.get("local")?.name || LOCAL_COMPUTER_NAME,
            host: "127.0.0.1",
            port: DEFAULT_PORT,
            isLocal: true,
            arch: os.arch(),
        };
        this.computers.set("local", localComp);
        return getDetailedOsInfo().then((info) => {
            Object.assign(localComp, osFactsOf(info));
            return null;
        }, (err) => errorMessage(err));
    }

    // a remote re-sends what it is on every sign-in: an OS upgrade, or
    // detection a newer daemon learned, shows without pairing again. Its
    // .local name is learned the same way, so a computer paired by IP moves
    // to its name once the name answers here.
    private refreshFacts(id: string, facts: OsFacts & { mdnsName?: string }) {
        const comp = this.computers.get(id);
        if (comp && facts.mdnsName) void this.follow(id, [{ name: facts.mdnsName }]);
        // a daemon too old to answer with facts keeps what pairing recorded
        if (!comp || !facts.os) return;
        const next = osFactsOf(facts);
        if (JSON.stringify(osFactsOf(comp)) === JSON.stringify(next)) return;
        Object.assign(comp, next);
        this.emit("change");
        this.saveLearned("refreshed OS details");
    }

    // what a computer said about itself, or where it was seen: memory holds
    // it, and the next sign-in or sighting saves it again
    private saveLearned(what: string) {
        try { this.saveConfig(); }
        catch (err) { logger.warn(`[ConnectionPool] a computer's ${what} were not saved:`, err); } // quiet: memory holds them, and the next sign-in or sighting saves them again
    }

    /** why the computer with this pinned certificate doesn't answer at host:port, or null when it does */
    private async healthAt(host: string, port: number, cert: string): Promise<string | null> {
        try {
            const res = await pinnedRequest(`https://${bracketHost(host)}:${port}/health`, cert, { timeoutMs: 3000 });
            return res.ok ? null : `Something other than the Paperboard server daemon answered (HTTP ${res.status})`;
        } catch (err) {
            return classifyProbeError(err);
        }
    }

    /**
     * A paired computer was seen somewhere: its daemon named itself, or
     * mDNS found its certificate's fingerprint at an address. Each new name,
     * address or port is kept only once the pinned certificate answers
     * there, so whoever else answers to a name or copies a fingerprint
     * never takes the record. The client then dials the new addresses.
     */
    // every sighting is probed (a copy of the public fingerprint can be
    // advertised too); the first whose certificate answers is followed
    private async follow(id: string, sightings: Sighting[]): Promise<void> {
        const comp = this.computers.get(id);
        if (!comp?.cert || comp.isLocal) return;
        const cert = comp.cert;
        const fresh = sightings.map((seen) => {
            const port = seen.port ?? comp.port;
            const name = seen.name && (seen.name !== comp.host || port !== comp.port) ? seen.name : undefined;
            const address = seen.address && (seen.address !== comp.address && seen.address !== comp.host || port !== comp.port) ? seen.address : undefined;
            return { port, name, address };
        }).filter((seen) => seen.name || seen.address);
        if (fresh.length === 0) return;
        const token = ++this.sightingCounter;
        this.sightings.set(id, token);
        const probed = await Promise.all(fresh.map(async (seen) => {
            const [nameOk, addressOk] = await Promise.all([
                seen.name ? this.healthAt(seen.name, seen.port, cert).then((why) => why === null) : false,
                seen.address ? this.healthAt(seen.address, seen.port, cert).then((why) => why === null) : false,
            ]);
            return { ...seen, nameOk, addressOk };
        }));
        // a newer sighting, a re-pairing or a removal came first
        if (this.sightings.get(id) !== token || this.computers.get(id) !== comp || comp.cert !== cert) return;
        this.sightings.delete(id);
        const answered = probed.find((seen) => seen.nameOk || seen.addressOk);
        if (!answered) return;
        const { port, name, address, nameOk, addressOk } = answered;
        let host = comp.host;
        let known = comp.address;
        if (nameOk && name) {
            // an IP or typed name it was dialed at stays as the address, until a sighting brings a newer one
            if (!isMdnsName(host)) known = known ?? host;
            host = name;
        }
        if (addressOk && address) {
            if (isMdnsName(host)) known = address;
            else host = address;
        }
        if (known === host) known = undefined;
        if (host === comp.host && known === comp.address && port === comp.port) return;
        comp.host = host;
        comp.address = known;
        comp.port = port;
        logger.info(`[ConnectionPool] ${comp.name} is now reached at ${remoteHosts(comp).join(" or ")}, port ${port}`);
        this.saveLearned("new address");
        if (comp.peer) {
            this.getClient("local").call("peer:moved", { cert, host, address: known, port })
                .catch((err) => logger.warn(`[ConnectionPool] ${comp.name}'s new address wasn't kept by the daemon:`, err)); // quiet: the next sighting says it again
        }
        this.clients.get(id)?.retarget(remoteHosts(comp), port);
        this.emit("change");
    }

    /**
     * Nearby computers changed: a paired one seen under its certificate's
     * fingerprint at a new address, name or port is followed there.
     * Settles once every sighting was checked.
     */
    public async followDiscovered(found: DiscoveredComputer[]): Promise<void> {
        if (!found.some((d) => d.fingerprint)) return;
        const checks: Promise<void>[] = [];
        for (const comp of this.computers.values()) {
            if (comp.isLocal || !comp.cert) continue;
            let fingerprint: string;
            try {
                fingerprint = certFingerprint(comp.cert);
            } catch {
                continue; // quiet: a certificate that doesn't parse fails that computer's own connection, which says so
            }
            const seen = found.filter((d) => d.fingerprint === fingerprint);
            if (seen.length) checks.push(this.follow(comp.id, seen.map((d) => ({ name: d.mdnsName, address: d.host, port: d.port }))));
        }
        await Promise.all(checks);
    }

    /**
     * Whether a paired computer answers, at any address it is known by and
     * under its pinned certificate: a different machine at its old address
     * is not it.
     */
    public async reach(id: string): Promise<ComputerReachResult> {
        const comp = this.computers.get(id);
        if (!comp) throw new Error("Paperboard doesn't know this computer anymore.");
        if (comp.isLocal) {
            const status = this.getClient(id).getStatus();
            return status.connected ? { reachable: true } : { reachable: false, error: status.error ?? "This computer's Paperboard Server isn't answering" };
        }
        if (!comp.cert) return { reachable: false, error: `${comp.host} has no pinned certificate. Remove this computer and pair it again` };
        const why = await Promise.all(remoteHosts(comp).map((h) => this.healthAt(h, comp.port, comp.cert!)));
        // the first address's reason: the name it is known by, when it has one
        return why.includes(null) ? { reachable: true } : { reachable: false, error: why[0]! };
    }

    // never a default id: operations must not land on the wrong machine.
    // The first ask connects.
    public getClient(id: string): PaperCraneClient {
        const comp = this.computers.get(id);
        if (!comp) throw new Error(`Unknown computer: ${id}`);
        let client = this.clients.get(id);
        if (!client) {
            client = new PaperCraneClient();
            client.on("status", (status: { connected: boolean }) => {
                this.emit("change");
                // a paired computer that dropped may have moved: look for it again
                if (id !== "local" && !status.connected) this.emit("unreachable", id);
            });
            if (id !== "local") client.on("facts", (facts: OsFacts & { mdnsName?: string }) => this.refreshFacts(id, facts));
            this.clients.set(id, client);
            if (id === "local") {
                client.on("status", (status: { connected: boolean }) => {
                    if (!status.connected) return;
                    client!.call("events:subscribe", { events: [PEERS_EVENT] })
                        .then(() => this.syncPeers())
                        .catch((err) => logger.warn("[ConnectionPool] this computer's peers couldn't be followed:", err)); // quiet: the rail shows this computer offline, and its next connection follows them
                });
                client.on("push", (event: string) => {
                    if (event === PEERS_EVENT) this.lookAtPeers();
                });
                // credentials resolved internally via handshake/embedded
                client.connect("127.0.0.1").catch((err) => logger.debug("[ConnectionPool] local connect failed:", err));
            } else {
                client.connect(remoteHosts(comp), comp.port, comp.token, comp.cert).catch((err) => logger.debug("[ConnectionPool] remote connect failed:", err));
            }
        }
        return client;
    }

    public getActiveId(): string {
        return this.activeId;
    }

    /**
     * Running panel services across every connected computer, for the tray.
     * A paired remote that is offline runs nothing reachable and is skipped;
     * the local daemon, or a connected computer that fails to answer, still
     * fails the count.
     */
    public async runningServiceCount(): Promise<number> {
        let total = 0;
        for (const client of this.clients.values()) {
            const status = client.getStatus();
            if (status.isRemote && !status.connected) continue;
            total += await client.runningServiceCount();
        }
        return total;
    }

    public setActive(id: string): boolean {
        if (!this.computers.has(id)) return false;
        const previous = this.activeId;
        this.activeId = id;
        try { this.saveConfig(); }
        catch (err) { this.activeId = previous; throw err; }
        this.getClient(id);
        this.emit("change");
        return true;
    }

    /** what the shell shows of each computer: never a pairing's token or pinned certificate */
    public listComputers(): ComputerInfo[] {
        return Array.from(this.computers.values()).map(({ token: _token, cert: _cert, ...c }) => {
            const client = this.clients.get(c.id);
            const status =
                c.id === "local"
                    ? client?.getStatus() ?? { connected: false, isRemote: false, host: "127.0.0.1", port: DEFAULT_PORT }
                    : client
                      ? client.getStatus()
                      : { connected: false, isRemote: true, host: c.host, port: c.port };
            // the local daemon is dialed on loopback, which is no address
            // another machine can use; remote hosts are already the address
            // they were paired with. Computed per call: it follows the network.
            return { ...c, status, ...(c.id === "local" ? { networkAddress: getNetworkIp() } : {}) };
        });
    }

    // plain {id,name} list for updater
    public listAll(): { id: string; name: string }[] {
        return Array.from(this.computers.values()).map(({ id, name }) => ({ id, name }));
    }

    // the updater's fan-out: `visit` on every paired computer, eight at a time
    public async forEachComputer(visit: (computer: { id: string; name: string }) => Promise<void>): Promise<void> {
        const computers = this.listAll();
        for (let offset = 0; offset < computers.length; offset += 8) {
            await Promise.all(computers.slice(offset, offset + 8).map(visit));
        }
    }

    // port arrives as typed, so a bad one is an answer, not a quiet default
    public async probe(
        host: string,
        port: number | string = DEFAULT_PORT,
    ): Promise<{ reachable: boolean; hostname?: string; error?: string; invalidAddress?: boolean }> {
        const checked = checkProbeTarget(host, port);
        if ("error" in checked) return checked;
        try {
            // reachability only: no credential crosses this request, so the
            // not-yet-pinned certificate is not checked here
            const res = await pinnedRequest(`https://${bracketHost(host)}:${checked.port}/health`, null, { timeoutMs: 2000 });
            if (res.ok) {
                // /health carries liveness + version only; hostname arrives
                // over the authenticated pair/verify handshake instead
                return { reachable: true };
            }
            // the daemon always answers /health with 200, so any other
            // status came from a different server on that port
            return {
                reachable: false,
                error: `Something other than the Paperboard server daemon answered on that port (HTTP ${res.status}). Check the port number`,
            };
        } catch (err: any) {
            return { reachable: false, error: isLoopback(host) && isPlaintextAnswer(err) ? LOOPBACK_DAEMON : classifyProbeError(err) };
        }
    }

    /** the daemon's peers are the list's: one that paired with this computer joins it, one that is over leaves */
    private async syncPeers(): Promise<void> {
        const look = ++this.peersLook;
        if (this.changingPeers > 0) return; // looked at again once the change is done
        let peers: PeerRecord[];
        let over: Set<string>;
        try {
            const listed = await this.getClient("local").call("peer:list", {});
            peers = listed.peers;
            over = new Set(listed.over);
        } catch (err) {
            // TODO(remove after v0.6): a server daemon of this computer's own from before pairing both ways
            if (isUnknownAction(err)) return;
            throw err;
        }
        if (look !== this.peersLook || this.changingPeers > 0) return;
        const kept = new Set<string>();
        const retarget: string[] = [];
        let changed = false;
        for (const peer of peers) {
            const fingerprint = certFingerprint(peer.cert);
            const known = this.byFingerprint(fingerprint);
            kept.add(known?.id ?? peer.id);
            if (known?.peer && known.token === peer.token) continue;
            const { name, host, address, port, cert, token } = peer;
            // paired anew from there: the old token is over, the name given here stays
            this.computers.set(known?.id ?? peer.id, { ...known, id: known?.id ?? peer.id, name: known?.name ?? name, host, address, port, cert, token, isLocal: false, peer: true });
            if (known) retarget.push(known.id);
            changed = true;
        }
        for (const comp of [...this.computers.values()]) {
            if (!comp.peer || !comp.cert || kept.has(comp.id) || !over.has(certFingerprint(comp.cert))) continue;
            this.dropComputer(comp.id);
            changed = true;
        }
        if (!changed) return;
        for (const id of retarget) {
            this.clients.get(id)?.disconnect();
            this.clients.delete(id);
        }
        for (const id of kept) this.getClient(id);
        this.emit("change");
        this.saveLearned("pairing");
    }

    private lookAtPeers(): void {
        this.syncPeers().catch((err) => logger.warn("[ConnectionPool] this computer's peers couldn't be read:", err)); // quiet: the rail shows this computer offline, and its next connection looks again
    }

    private byFingerprint(fingerprint: string): StoredComputer | undefined {
        return [...this.computers.values()].find((c) => !c.isLocal && c.cert && certFingerprint(c.cert) === fingerprint);
    }

    private dropComputer(id: string): void {
        this.clients.get(id)?.disconnect();
        this.clients.delete(id);
        this.computers.delete(id);
        if (this.activeId === id) this.activeId = "local";
    }

    /** other computers can already reach this one */
    public async isOpenToNetwork(): Promise<boolean> {
        return (await this.getClient("local").call("peer:list", {})).open;
    }

    // the address, port and name are checked as probe and updateComputer
    // check them: a record saved with a bad port is skipped on the next
    // load, which loses the pairing
    public async pairComputer(
        host: string,
        port: number | string = DEFAULT_PORT,
        code: string,
        customName?: unknown,
        // the certificate the computer must answer with, when something it
        // trusts already named it (`papercrane pair --json` over SSH)
        expect?: { fingerprint: string },
    ): Promise<StoredComputer & { notice?: string }> {
        const checked = checkProbeTarget(host, port);
        if ("error" in checked) throw new Error(checked.error);
        const name = customName === undefined ? undefined : checkComputerName(customName);
        // kept as sockets dial it: "[::1]" as typed is ::1
        host = bareHost(host);
        const tempClient = new PaperCraneClient();
        const local = this.getClient("local");
        // opened to the other computer, for as long as the pairing stands
        let invited = false;
        // what the other computer let this one in with, to be given back if pairing stops
        let letIn: { host: string; port: number; cert: string; token: string } | undefined;
        this.changingPeers++;
        try {
            await tempClient.connectForPairing(host, checked.port);
            const cert = tempClient.getCert();
            if (!cert) throw new Error("Pairing failed: the computer presented no certificate");
            // checked before the code goes out: whoever else answers there never sees it
            if (expect && certFingerprint(cert) !== expect.fingerprint) {
                throw new Error(`Pairing stopped: ${host}:${checked.port} answered with a certificate other than the one its Paperboard Server named over SSH, so the code wasn't sent.`);
            }
            // who answered is told by its certificate, never by the address:
            // an ssh tunnel and this computer's own daemon share 127.0.0.1
            const own = readTlsCert(getLocalDir());
            if (own && certFingerprint(own) === certFingerprint(cert)) throw new Error(OWN_DAEMON);
            // send our hostname, never the server name; customName stays local-only
            const introduction: PeerIntroduction = await local.call("peer:invite", {}).catch((err) => {
                throw isUnknownAction(err) ? new Error("This computer's own Paperboard Server is too old to pair both ways. Update it, then try again", { cause: err }) : err;
            });
            invited = true;
            const pairRes = await tempClient.pair(code, os.hostname().replace(/\.local$/i, "") || "Paperboard App");
            if (!pairRes.success || !pairRes.token) {
                throw new Error("Pairing rejected: invalid code or daemon refused");
            }
            letIn = { host, port: checked.port, cert, token: pairRes.token };
            await tempClient.call("peer:introduce", { from: introduction }).catch((err) => {
                throw isUnknownAction(err) ? new Error(OLDER_DAEMON, { cause: err }) : err;
            });

            // a computer paired here before is paired again, not added twice:
            // it keeps its id (and so its tabs and panels) and its name
            const fingerprint = certFingerprint(cert);
            const before = this.byFingerprint(fingerprint);
            // explicit identity: millisecond timestamps collide; a random
            // suffix keeps two paired-in-a-blink computers distinct
            const id = before?.id ?? `remote-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            // its .local name, when that name leads to this same certificate
            // from here; else the address it was paired at
            const named = pairRes.mdnsName && pairRes.mdnsName !== host && (await this.healthAt(pairRes.mdnsName, checked.port, cert)) === null;
            const comp: StoredComputer = {
                id,
                name: name || before?.name || pairRes.hostname || host,
                host: named ? pairRes.mdnsName! : host,
                ...(named ? { address: host } : {}),
                port: checked.port,
                token: pairRes.token,
                cert,
                ...osFactsOf(pairRes),
                arch: pairRes.arch,
                isLocal: false,
                peer: true,
            };
            await local.call("peer:keep", {
                peer: { id, name: comp.name, host: comp.host, address: comp.address, port: comp.port, cert, token: pairRes.token },
                issued: introduction.token,
            });

            // the pairing socket trusted whatever certificate it was shown;
            // from here on the computer is dialed pinned, by a client that
            // reconnects on its own
            tempClient.disconnect();
            this.computers.set(id, comp);
            try { this.saveConfig(); }
            catch (err) {
                // keep memory equal to disk (the pairing did not stick here)
                if (before) this.computers.set(id, before);
                else this.computers.delete(id);
                await local.call("peer:forget", { computer: letIn });
                letIn = undefined;
                throw new Error(`Paired, but this computer could not save the pairing: ${errorMessage(err)}`);
            }
            // both hold the pairing: nothing is given back from here on
            letIn = undefined;
            invited = false;
            // the connection on the old token makes way for one on the new,
            // and the old token is given back so it isn't left valid there
            const old = before ? this.clients.get(id) : undefined;
            if (old) {
                this.clients.delete(id);
                // its going is no news: the computer stays connected on the new one
                old.removeAllListeners("status");
                old.removeAllListeners("facts");
                void old.call("auth:revoke-self", {}, 5000)
                    // quiet: the new pairing stands either way; an old token left behind is listed on that computer
                    .catch((err) => logger.warn(`[ConnectionPool] ${id}'s old token wasn't given back:`, err))
                    .finally(() => old.disconnect());
            }
            const client = this.getClient(id);
            this.emit("change");
            // the other way, tried now: a firewall is easier to open while it's on the person's mind
            const back = await client.call("peer:call-back", {}, 30_000)
                .catch((err): { reachable: boolean; error?: string } => ({ reachable: false, error: errorMessage(err) }));
            if (back.reachable) return comp;
            logger.warn(`[ConnectionPool] ${comp.name} can't reach this computer: ${back.error}`);
            return { ...comp, notice: `You can use ${comp.name} from here, but it couldn't reach this computer. A firewall or router may be in the way.` };
        } catch (err) {
            tempClient.disconnect();
            if (invited) {
                await local.call("peer:abandon", letIn ? { other: letIn } : {})
                    .catch((undo) => logger.error("[ConnectionPool] a pairing that stopped couldn't be undone:", undo)); // quiet: the pairing's own failure is the one said
            }
            throw err;
        } finally {
            this.changingPeers--;
            this.lookAtPeers();
        }
    }

    // the name the rail and every header show; false for a computer that's gone
    public renameComputer(id: string, name: unknown): boolean {
        const checked = checkComputerName(name);
        const comp = this.computers.get(id);
        if (!comp) return false;
        const before = comp.name;
        comp.name = checked;
        try { this.saveConfig(); }
        catch (err) {
            comp.name = before;
            throw err;
        }
        this.emit("change");
        return true;
    }

    /**
     * The rail's order, which is the order of the paired computers file.
     * The ids must be exactly the stored computers: a list that drops or
     * invents one is refused, so a stale renderer can never lose a pairing.
     */
    public reorderComputers(ids: string[]): void {
        const current = Array.from(this.computers.keys());
        const unique = new Set(ids);
        if (unique.size !== ids.length || ids.length !== current.length || current.some((id) => !unique.has(id))) {
            throw new Error("The computer list changed while you were reordering it. Try again.");
        }
        const before = new Map(this.computers);
        this.computers = new Map(ids.map((id) => [id, before.get(id)!]));
        try { this.saveConfig(); }
        catch (err) {
            this.computers = before;
            throw err;
        }
        this.emit("change");
    }

    /**
     * Forgets a paired computer: gone from here at once, its access with it.
     * This computer's daemon asks it to do the same, for a week while it
     * can't be reached (peers.ts).
     */
    public async unpairComputer(id: string): Promise<void> {
        if (id === "local") throw new Error("This computer can't be forgotten.");
        const comp = this.computers.get(id);
        if (!comp) throw new Error("Paperboard doesn't know this computer anymore.");
        const { host, address, port, cert, token } = comp;
        this.changingPeers++;
        try {
            if (cert && token) await this.getClient("local").call("peer:forget", { computer: { host, address, port, cert, token } });
            const previousActive = this.activeId;
            this.dropComputer(id);
            try { this.saveConfig(); }
            catch (err) {
                // disk still lists it: memory must too, or it reappears on
                // the next launch without anyone having been told
                this.computers.set(id, comp);
                this.activeId = previousActive;
                throw err;
            }
            this.emit("change");
        } finally {
            this.changingPeers--;
            this.lookAtPeers();
        }
    }

    // the machine woke or the network changed: recheck every computer now
    public wake(): void {
        for (const client of this.clients.values()) client.wake();
    }

    public getComputer(id: string): StoredComputer | undefined {
        return this.computers.get(id);
    }

    // remote supervised processes intentionally survive
    public dispose(): void {
        for (const client of this.clients.values()) {
            // stop embedded daemons so supervised children terminate
            client.stopEmbeddedServer();
            client.disconnect();
        }
        this.clients.clear();
    }
}

export const connectionPool = new ConnectionPool();
export default connectionPool;
