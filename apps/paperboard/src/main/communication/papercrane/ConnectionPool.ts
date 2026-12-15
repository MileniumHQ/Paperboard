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
import { computerId, printOf } from "daemon/peers/computerLine";
import { bareHost, bracketHost, checkProbeTarget, isLoopback } from "./probeTarget";
import { PaperCraneClient } from "./PaperCraneClient";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { PEERS_EVENT } from "@mileniumhq/paperapi/channels";
import { computerIcon, isComputerIcon, type PeerRecord, type RpcResult } from "@mileniumhq/paperapi/protocol";
import type { PaperSymbol, IdentityPart } from "@mileniumhq/paperapi";
import type { ComputerInfo, ComputerProbeResult, ComputerReachResult, DiscoveredComputer, PairingState } from "../../../shared/shellContract";
import { semverGt } from "@mileniumhq/release";
import { PAPERCRANE_VERSION } from "daemon/system/discovery";
import { t } from "../../../shared/lang";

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
    icon?: PaperSymbol;
    /** the icon someone chose for it, on the list every paired computer holds; absent while it shows its kind's */
    customIcon?: PaperSymbol;
    arch?: string;
    isLocal?: boolean;
    /** paired both ways: on the list this computer's daemon shares with the others, which says what it's called and when it's over */
    peer?: boolean;
}

type OsFacts = Pick<StoredComputer, "os" | "osVersion" | "distroId" | "distroName" | "flavor" | "machine" | "board" | "operator" | "icon">;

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
        icon: from.icon,
    };
}

// timeout = lost in transit, refusal = nothing listening there
export function classifyProbeError(err: any): string {
    const msg = String(err?.message || "");
    if (err?.name === "TimeoutError" || /aborted|timeout/i.test(msg)) {
        return t("connection.timedOut");
    }
    const code = (err as any)?.cause?.code || (err as any)?.code;
    if (code === "ECONNREFUSED") {
        return t("connection.refused");
    }
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
        return t("connection.hostNotFound");
    }
    if (code === "EHOSTUNREACH" || code === "ENETUNREACH") {
        return t("connection.networkUnreachable");
    }
    if (isPlaintextAnswer(err)) return t("connection.notTheDaemon");
    return msg || t("connection.unreachable");
}


/** A computer's icon and the one chosen for it, as a daemon lists them; none from a daemon too old to list icons. Throws on one that isn't an icon. */
function listedIcons(listed: { icon?: unknown; customIcon?: unknown }): Pick<StoredComputer, "icon" | "customIcon"> | null {
    // TODO(remove after v0.7): a v0.5 daemon lists no icons
    if (listed.icon === undefined) return null;
    return { icon: computerIcon(listed.icon), customIcon: listed.customIcon === undefined ? undefined : computerIcon(listed.customIcon) };
}

const isUnknownAction = (err: unknown) => /^Unknown action/.test(errorMessage(err));
const ownTooOld = (err: unknown): never => {
    throw isUnknownAction(err) ? new Error(t("connection.ownTooOld"), { cause: err }) : err;
};

/** the person saw what else pairing adds, and didn't want it */
export class PairingTakenBack extends Error {
    constructor() {
        super(t("connection.nothingAdded"));
    }
}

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

// a name is shown wherever the computer is; blank or huge is refused
export function checkComputerName(name: unknown): string {
    if (typeof name !== "string") throw new Error(t("connection.nameNotText"));
    const trimmed = name.trim();
    if (!trimmed) throw new Error(t("connection.nameEmpty"));
    if (trimmed.length > COMPUTER_NAME_MAX) {
        throw new Error(t("connection.nameTooLong", { count: COMPUTER_NAME_MAX }));
    }
    return trimmed;
}

// every computer, including local, is served by a daemon
export class ConnectionPool extends EventEmitter {
    private computers: Map<string, StoredComputer> = new Map();
    private clients: Map<string, PaperCraneClient> = new Map();
    private configPath: string;
    // the newest sighting checked per computer: an older check's answer is dropped
    private sightings = new Map<string, number>();
    private sightingCounter = 0;
    // the newest look at the daemon's peers: an older one's answer is dropped
    private peersLook = 0;
    private looking: Promise<void> = Promise.resolve();
    /** the paired computers couldn't be read: Paperboard must not run as if there were none (index.ts) */
    public readonly loadError: Error | null = null;
    /** resolves once this computer's record carries its OS details, or to why it can't */
    public readonly localRecorded: Promise<string | null>;

    constructor() {
        super();
        this.configPath = path.join(getLocalDir(), "paired_computers.json");
        // built as the app's code loads, before anything can show a failure
        try { this.loadConfig(); }
        catch (err) { this.loadError = new Error(t("connection.listUnreadable", { reason: errorMessage(err) }), { cause: err }); } // quiet: index.ts says it and quits
        this.localRecorded = this.ensureLocalComputer();
    }

    public async init(): Promise<void> {
        // warm local daemon so panels find a live endpoint
        try {
            await this.getClient("local").connect("127.0.0.1");
        } catch (err) {
            // Settings shows it offline, with the reason
            logger.warn("[ConnectionPool] the local Paperboard server is not answering yet:", err);
        }
        const failure = await this.localRecorded;
        if (failure) throw new Error(t("connection.osUnreadable", { reason: failure }));
    }

    private loadConfig() {
        // corrupt = quarantined (paired tokens and pinned certs kept for
        // recovery), never read as "no computers" and overwritten
        const raw = readStateFileSync<{
            computers?: StoredComputer[];
        }>(this.configPath, {}, "paired computers") ?? {};
        if (Array.isArray(raw.computers)) {
            for (const c of raw.computers) {
                // skip corrupt records so one bad entry can't poison the pool
                if (!c || typeof c !== "object") continue;
                const id = sanitizeId(c.id);
                if (!id) continue;
                if (typeof c.host !== "string" || !c.host) continue;
                if (typeof c.port !== "number" || !Number.isFinite(c.port)) continue;
                if (![c.icon, c.customIcon].every((icon) => icon === undefined || isComputerIcon(icon))) {
                    logger.warn(`[ConnectionPool] ${id} was left out: its saved icon isn't one`);
                    continue;
                }
                // a pairing kept before hosts were stored bare may say "[::1]"
                this.computers.set(id, { ...c, id, host: bareHost(c.host) });
            }
        }
    }

    // throws: a pairing, rename or removal that was not saved must not
    // report success (the caller's IPC answer carries the failure)
    private saveConfig() {
        const data = {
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
            icon: this.computers.get("local")?.icon,
            name: this.computers.get("local")?.name || LOCAL_COMPUTER_NAME,
            host: "127.0.0.1",
            port: DEFAULT_PORT,
            isLocal: true,
            arch: os.arch(),
        };
        this.computers.set("local", localComp);
        return getDetailedOsInfo().then((info) => {
            Object.assign(localComp, osFactsOf(info), { icon: localComp.icon ?? info.icon });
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
        // The shared list can have a newer choice than the computer signing in.
        if (comp.peer) next.icon = comp.icon;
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
            return res.ok ? null : t("connection.otherAnswered", { status: res.status });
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

    /** Of the computers found nearby, the ones not already Paperboard's: no paired computer, nor this one. */
    public addable(found: DiscoveredComputer[]): DiscoveredComputer[] {
        const own = readTlsCert(getLocalDir());
        const known = new Set<string>(own ? [certFingerprint(own)] : []);
        for (const comp of this.computers.values()) {
            if (!comp.cert) continue;
            try {
                known.add(certFingerprint(comp.cert));
            } catch {
                continue; // quiet: a certificate that doesn't parse fails that computer's own connection, which says so
            }
        }
        return found.filter((computer) => !computer.fingerprint || !known.has(computer.fingerprint));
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
        if (!comp) throw new Error(t("connection.unknownComputer"));
        if (comp.isLocal) {
            const status = this.getClient(id).getStatus();
            return status.connected ? { reachable: true } : { reachable: false, error: status.error ?? t("connection.localNotAnswering") };
        }
        if (!comp.cert) return { reachable: false, error: t("connection.noCert", { host: comp.host }) };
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
                if (status.connected) this.tellLanguage(id, client!);
            });
            if (id !== "local") client.on("facts", (facts: OsFacts & { mdnsName?: string }) => this.refreshFacts(id, facts));
            this.clients.set(id, client);
            if (id === "local") {
                client.on("status", (status: { connected: boolean }) => {
                    if (!status.connected) return;
                    client!.call("events:subscribe", { events: [PEERS_EVENT] })
                        .then(() => this.syncPeers())
                        .catch((err) => logger.warn("[ConnectionPool] this computer's peers couldn't be followed:", err)); // quiet: Settings shows it offline, and its next connection follows them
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

    /** Tells every connected computer the language this app shows now: what they say, and their panels' services, follow it. */
    public tellLanguageToAll(): void {
        for (const [id, client] of this.clients) if (client.getStatus().connected) this.tellLanguage(id, client);
    }

    // a computer speaks the language of the app that drives it, never its own system's
    private tellLanguage(id: string, client: PaperCraneClient): void {
        client.call("system:language", { language: currentLanguage() })
            .catch((err) => logger.warn(`[ConnectionPool] ${id} wasn't told the language; it shows its own until it connects again:`, err)); // quiet: its words stay readable, in the language it had
    }

    /** Connects to every computer, so a list of them says which answer. */
    public connectAll(): void {
        for (const id of this.computers.keys()) this.getClient(id);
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

    /** what the shell shows of each computer: never a pairing's token or pinned certificate */
    public listComputers(): ComputerInfo[] {
        const own = readTlsCert(getLocalDir());
        return Array.from(this.computers.values()).map(({ token: _token, cert, ...c }) => {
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
            const known = c.isLocal ? own : c.peer ? cert : undefined;
            return { ...c, icon: c.icon ?? "indeterminate_question_box", status, ...(known ? { sharedId: computerId(printOf(known)) } : {}), ...(c.id === "local" ? { networkAddress: getNetworkIp() } : {}) };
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
    ): Promise<ComputerProbeResult> {
        const checked = checkProbeTarget(host, port);
        if ("error" in checked) return checked;
        try {
            // reachability only: no credential crosses this request, so the
            // not-yet-pinned certificate is not checked here
            const res = await pinnedRequest(`https://${bracketHost(host)}:${checked.port}/health`, null, { timeoutMs: 2000 });
            if (res.ok) {
                // /health carries liveness + version only; hostname arrives
                // over the authenticated pair/verify handshake instead. One
                // older than this Paperboard can't pair by code: it's updated first
                let version: unknown;
                try {
                    version = JSON.parse(res.body.toString("utf8"))?.version;
                } catch {
                    version = undefined; // quiet: a server that doesn't say its version is taken as current, and pairing says otherwise
                }
                return { reachable: true, older: typeof version === "string" && semverGt(PAPERCRANE_VERSION, version) ? version : undefined };
            }
            // the daemon always answers /health with 200, so any other
            // status came from a different server on that port
            return {
                reachable: false,
                error: t("connection.otherAnsweredPort", { status: res.status }),
            };
        } catch (err: any) {
            return { reachable: false, error: isLoopback(host) && isPlaintextAnswer(err) ? t("connection.loopbackOnly") : classifyProbeError(err) };
        }
    }

    /** the daemon's peers are the list's: one that paired with this computer joins it, one that is over leaves */
    private syncPeers(): Promise<void> {
        return (this.looking = this.look(++this.peersLook));
    }

    private async look(look: number): Promise<void> {
        let listed: RpcResult<"peer:list">;
        try {
            listed = await this.getClient("local").call("peer:list", {});
        } catch (err) {
            // TODO(remove after v0.6): a server daemon of this computer's own from before pairing both ways
            if (isUnknownAction(err)) return;
            throw err;
        }
        if (look !== this.peersLook) return this.looking;
        // all of them checked before any is taken
        const own = listedIcons(listed);
        const peers = listed.peers.map((peer) => ({ peer, icons: listedIcons(peer) }));
        const over = new Set(listed.over);
        const kept = new Set<string>();
        const retarget: string[] = [];
        const local = this.computers.get("local")!;
        let changed = own !== null && this.takeIcons(local, own);
        for (const { peer, icons } of peers) {
            const fingerprint = certFingerprint(peer.cert);
            const known = this.byFingerprint(fingerprint);
            kept.add(known?.id ?? peer.id);
            if (known?.peer && known.token === peer.token) {
                changed = this.followList(known, peer, icons) || changed;
                continue;
            }
            const { name, host, address, port, cert, token } = peer;
            // paired before Unity, or not here yet: from here on it's dialed as the list has it
            this.computers.set(known?.id ?? peer.id, { ...known, id: known?.id ?? peer.id, name, ...icons, host, address, port, cert, token, isLocal: false, peer: true });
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

    /** A computer already listed: its name, and where its daemon answers when its own address doesn't. */
    private followList(known: StoredComputer, peer: PeerRecord, icons: Pick<StoredComputer, "icon" | "customIcon"> | null): boolean {
        let changed = icons !== null && this.takeIcons(known, icons);
        if (known.name !== peer.name) {
            known.name = peer.name;
            changed = true;
        }
        const moved = peer.host !== known.host || peer.address !== known.address || peer.port !== known.port;
        const client = this.clients.get(known.id);
        if (moved && peer.state === "paired" && !client?.getStatus().connected) {
            known.host = peer.host;
            known.address = peer.address;
            known.port = peer.port;
            client?.retarget(remoteHosts(known), known.port);
            changed = true;
        }
        return changed;
    }

    /** whether the icons a daemon listed for a computer were new */
    private takeIcons(comp: StoredComputer, icons: Pick<StoredComputer, "icon" | "customIcon">): boolean {
        if (comp.icon === icons.icon && comp.customIcon === icons.customIcon) return false;
        comp.icon = icons.icon;
        comp.customIcon = icons.customIcon;
        return true;
    }

    private lookAtPeers(): void {
        this.syncPeers().catch((err) => logger.warn("[ConnectionPool] this computer's peers couldn't be read:", err)); // quiet: Settings shows it offline, and its next connection looks again
    }

    private byFingerprint(fingerprint: string): StoredComputer | undefined {
        return [...this.computers.values()].find((c) => !c.isLocal && c.cert && certFingerprint(c.cert) === fingerprint);
    }

    private dropComputer(id: string): void {
        this.clients.get(id)?.disconnect();
        this.clients.delete(id);
        this.computers.delete(id);
    }

    /** other computers can already reach this one */
    public async isOpenToNetwork(): Promise<boolean> {
        return (await this.getClient("local").call("peer:list", {}).catch(ownTooOld)).open;
    }

    /** lets other computers in with a code */
    public showCode() {
        return this.getClient("local").call("peer:code-show", {}).catch(ownTooOld);
    }

    /** the paired computers, and whether each knows this one yet */
    public async pairingStates(): Promise<PairingState[]> {
        const { peers } = await this.getClient("local").call("peer:list", {});
        return peers.map((peer) => {
            const id = this.byFingerprint(certFingerprint(peer.cert))?.id ?? peer.id;
            return { id, name: peer.name, state: peer.state, ...(peer.error ? { error: peer.error } : {}) };
        });
    }

    // the address and port are checked as probe checks them: a record saved
    // with a bad port is skipped on the next load, which loses the pairing
    public async pairComputer(
        host: string,
        port: number | string = DEFAULT_PORT,
        code: string,
        // the certificate the computer must answer with, when something it
        // trusts already named it (`papercrane pair --json` over SSH)
        expect?: { fingerprint: string },
        // asked before anything is added, when that computer has others: their names
        mayAdd: (names: string[]) => Promise<boolean> = async () => true,
    ): Promise<StoredComputer & { notice?: string }> {
        const checked = checkProbeTarget(host, port);
        if ("error" in checked) throw new Error(checked.error);
        // kept as sockets dial it: "[::1]" as typed is ::1
        host = bareHost(host);
        const tempClient = new PaperCraneClient();
        const local = this.getClient("local");
        // opened to the other computer, for as long as the pairing stands
        let invited = false;
        // the other computer, once it is asked to take this one in
        let joined: { cert: string; host: string; port: number } | undefined;
        try {
            await tempClient.connectForPairing(host, checked.port);
            const cert = tempClient.getCert();
            if (!cert) throw new Error(t("connection.noCertPresented"));
            // checked before anything goes out
            if (expect && certFingerprint(cert) !== expect.fingerprint) {
                throw new Error(t("connection.certMismatch", { host, port: String(checked.port) }));
            }
            // who answered is told by its certificate, never by the address:
            // an ssh tunnel and this computer's own daemon share 127.0.0.1
            const own = readTlsCert(getLocalDir());
            if (own && certFingerprint(own) === certFingerprint(cert)) throw new Error(t("connection.ownDaemon"));
            const invitation = await local.call("peer:invite", {}).catch(ownTooOld);
            invited = true;
            const pairRes = await tempClient.pair(code, os.hostname().replace(/\.local$/i, "") || "Paperboard App");
            if (!pairRes.success || !pairRes.token) {
                throw new Error(t("connection.pairingRejected"));
            }
            // proven: the other computer takes this one in, and its list comes back
            let answer: RpcResult<"peer:join">;
            try {
                const { computers } = await tempClient.call("peer:group", {}).catch((err) => {
                    throw isUnknownAction(err) ? new Error(t("connection.olderDaemon"), { cause: err }) : err;
                });
                const have = new Set([...(await local.call("peer:list", {})).peers.map((peer) => peer.id), invitation.id]);
                const also = computers.filter((computer) => !have.has(computer.id)).map((computer) => computer.name);
                if (also.length > 0 && !(await mayAdd(also))) throw new PairingTakenBack();
                joined = { cert, host, port: checked.port };
                answer = await tempClient.call("peer:join", { from: invitation.cert, lines: invitation.lines });
            } finally {
                // what the code let in is over: from here on both sign in as the list has it
                await tempClient.call("auth:revoke-self", {}, 5000)
                    .catch((err) => logger.warn("[ConnectionPool] the pairing's own token wasn't given back:", err)); // quiet: it is listed on that computer, and the pairing's own outcome is the one said
            }
            // its .local name, when that name leads to this same certificate
            // from here; else the address it was paired at
            const named = pairRes.mdnsName && pairRes.mdnsName !== host && (await this.healthAt(pairRes.mdnsName, checked.port, cert)) === null;
            const before = this.byFingerprint(certFingerprint(cert));
            await local.call("peer:keep", {
                answer,
                cert,
                host: named ? pairRes.mdnsName! : host,
                ...(named ? { address: host } : {}),
                port: checked.port,
            });
            invited = false;
            tempClient.disconnect();
            // paired before Unity: the token it was reached with is given back
            const old = before && !before.peer ? this.clients.get(before.id) : undefined;
            if (old) {
                this.clients.delete(before!.id);
                // its going is no news: the computer stays connected on the new one
                old.removeAllListeners("status");
                old.removeAllListeners("facts");
                void old.call("auth:revoke-self", {}, 5000)
                    // quiet: the new pairing stands either way; an old token left behind is listed on that computer
                    .catch((err) => logger.warn(`[ConnectionPool] ${before!.id}'s old token wasn't given back:`, err))
                    .finally(() => old.disconnect());
            }
            await this.syncPeers();
            const comp = this.byFingerprint(certFingerprint(cert));
            if (!comp) throw new Error(t("connection.leftAgain"));
            Object.assign(comp, osFactsOf(pairRes), { icon: comp.icon, arch: pairRes.arch });
            this.saveLearned("OS details");
            this.emit("change");
            // the other way, tried now: a firewall is easier to open while it's on the person's mind
            const back = await this.getClient(comp.id).call("peer:call-back", {}, 30_000)
                .catch((err): { reachable: boolean; error?: string } => ({ reachable: false, error: errorMessage(err) }));
            if (back.reachable) return comp;
            logger.warn(`[ConnectionPool] ${comp.name} can't reach this computer: ${back.error}`);
            return { ...comp, notice: t("connection.oneWay", { name: comp.name }) };
        } catch (err) {
            tempClient.disconnect();
            if (invited) {
                await local.call("peer:abandon", joined ? { joined } : {})
                    .catch((undo) => logger.error("[ConnectionPool] a pairing that stopped couldn't be undone:", undo)); // quiet: the pairing's own failure is the one said
            }
            throw err;
        }
    }

    // the icon every paired computer shows, kept on their shared list: this
    // computer's own is kept before it pairs too. One paired before Unity is
    // on no list, so it has none to choose; false for a computer that's gone
    public async setComputerIcon(id: string, icon: PaperSymbol | null): Promise<boolean> {
        const comp = this.computers.get(id);
        if (!comp) return false;
        if (!comp.isLocal && !comp.peer) throw new Error(t("connection.iconNotShared"));
        await this.getClient("local").call("peer:set-icon", { cert: comp.cert, icon }).catch((err) => {
            throw isUnknownAction(err) ? new Error(t("connection.iconTooOld"), { cause: err }) : err;
        });
        await this.syncPeers();
        return true;
    }

    // the name every paired computer shows; false for a computer that's gone
    public async renameComputer(id: string, name: unknown): Promise<boolean> {
        const checked = checkComputerName(name);
        const comp = this.computers.get(id);
        if (!comp) return false;
        if (comp.peer || (comp.isLocal && [...this.computers.values()].some((c) => c.peer))) await this.getClient("local").call("peer:rename", { cert: comp.cert, name: checked });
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
     * Removes a paired computer: gone from here at once, its access with it.
     * This computer's daemon tells the others, and it, as it reaches them.
     * unheard names the computers that stay and weren't told in time: the
     * removed one can still reach them until they hear. One paired before
     * Unity is told here: untold is why it couldn't be, for it still lets this
     * computer in until it removes it. Else null.
     */
    public async unpairComputer(id: string): Promise<{ untold: string | null; unheard: string[] }> {
        let untold: string | null = null;
        let unheard: string[] = [];
        if (id === "local") throw new Error(t("connection.cannotForgetLocal"));
        const comp = this.computers.get(id);
        if (!comp) throw new Error(t("connection.unknownComputer"));
        // the daemon waits on the others to hear it, a while for one that's off
        if (comp.peer && comp.cert) ({ unheard } = await this.getClient("local").call("peer:remove", { cert: comp.cert }, 30_000));
        else if (comp.token) {
            // paired before Unity, one way
            try {
                if (!this.getClient(id).getStatus().connected) throw new Error(t("connection.unreachableNow"));
                await this.getClient(id).call("auth:revoke-self", {}, 5000);
            } catch (err) {
                logger.warn(`[ConnectionPool] ${id}'s token wasn't given back:`, err);
                untold = errorMessage(err);
            }
        }
        this.dropComputer(id);
        try { this.saveConfig(); }
        catch (err) {
            // disk still lists it: memory must too, or it reappears on
            // the next launch without anyone having been told
            this.computers.set(id, comp);
            throw err;
        }
        this.emit("change");
        // a look at the list from before it was removed doesn't bring it back
        this.lookAtPeers();
        return { untold, unheard };
    }

    // the machine woke or the network changed: recheck every computer now
    public wake(): void {
        for (const client of this.clients.values()) client.wake();
    }

    public getComputer(id: string): StoredComputer | undefined {
        return this.computers.get(id);
    }

    // remote supervised processes intentionally survive
    public async dispose(): Promise<void> {
        const clients = [...this.clients.values()];
        this.clients.clear();
        await Promise.all(clients.map(async (client) => {
            try {
                // stop embedded daemons so supervised children and panel services terminate
                await client.stopEmbeddedServer();
            } finally {
                client.disconnect();
            }
        }));
    }
}

export const connectionPool = new ConnectionPool();
export default connectionPool;
