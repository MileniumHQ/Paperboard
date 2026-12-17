// The computers this one is paired with. Who they are is in the shared list,
// which all of them hold (sharedList.ts): whoever is in it is let in, and a
// computer added to one is added to all. This brings the copies up to date,
// computer to computer: at once when something changes, and every minute for
// whatever was off. What is only this computer's to know (where each one
// answered from here) is in local/peers.json. The list also says which panels
// Paperboard has, which every computer makes its own match (panelKeeper.ts).
// What panels share travels the same way, in lists of its own (panelSync.ts).
//
// Only pairing adds a computer by itself. Any other line that would let one in
// (new, or a new life of one) has to carry the vouch of a computer listed here,
// signed for that life: a removed computer can't raise its own line past its
// removal, nor can one that hasn't heard of it, which never vouched that life.
// Every computer vouches for every other it lists (up to VOUCHES_MAX each), so
// removing one that vouched leaves the others' vouches standing (vouchLine.ts).
import * as crypto from "crypto";
import { EventEmitter } from "events";
import * as path from "path";
import type { PaperSymbol } from "@mileniumhq/paperapi";
import { isComputerIcon, HOME_LAYOUTS, panelList, readValue, type HomeLayoutName, type PanelList, type PeerRecord, type SharedLine, type SharedValues } from "@mileniumhq/paperapi/protocol";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { isRecord, readStateFileSync, unrefTimer, writeJsonAtomicSync } from "../core/storage";
import { ErrorCode } from "../core/protocol";
import { getNetworkIp } from "../core/util";
import type { StoredLocation } from "../backups/config";
import { logger } from "../core/logger";
import type { AuthorizedToken, PaperCraneAuth } from "../security/auth";
import { certFingerprint } from "../security/pinnedTls";
import { secretsMatch } from "../security/secretCompare";
import { loadOrCreateTlsIdentity } from "../security/tlsIdentity";
import { computerHostname, mdnsHostName } from "../server/hostname";
import { PRE_AUTH_MAX_PAYLOAD } from "../server/wsFrames";
import { Refusal } from "../rpc/errors";
import { ODD_ICON } from "../system/identity";
import { remoteHosts, type RemoteEntry } from "../system/remotes";
import { computerIdOf, type Member, MEMBERS_MAX, vouch, vouchHolds, vouchKey } from "@mileniumhq/paperapi/cloud/trust";
import type { LinkPort } from "../cloud/trustStore";
import { askPeer, PeerRefusal, PeerUnreachable, type AskOptions } from "./askPeer";
import type { CloudFacts } from "./cloudLine";
import { computerId, computerKey, factsIn, type ComputerFacts, isAddress, isComputerLine, makesSense, printIn, printOf, withHosts } from "./computerLine";
import type { NetworkPort } from "./networkPort";
import { homeKey, homeMakesSense, isHomeLine } from "./homeLine";
import { isLinkLine, LINK_KEY, linkLineMakesSense } from "./linkLines";
import { isLocationLine, locationIn, locationKey } from "./locationLine";
import { isPanelLine, panelIn, panelKey, panelMakesSense, panelVersionIn, type PanelLineValue } from "./panelLine";
import { semverGt } from "@mileniumhq/release";
import type { PanelSync } from "./panelSync";
import { peerTokens, type PeerTokens } from "./peerToken";
import { LINE_VALUE_MAX, SharedList, wins } from "./sharedList";
import { isVouchLine, type Vouch, vouchIn, vouchLineKey } from "./vouchLine";
import { t } from "../lang";

interface Where {
    host: string;
    address?: string;
    port: number;
}

interface Kept {
    /** where each computer answered from here */
    reach: Record<string, Where>;
    /** the certificates of computers that are over, so the app drops exactly those: a list that lost some (a damaged file) never takes pairings with it */
    over: string[];
    /** computers removed here that haven't heard it yet */
    untold: string[];
    /** this computer's name, given before it had a list to say it in */
    name?: string;
    customIcon?: PaperSymbol | null;
}

/**
 * whether a computer knows this one, as its last answer had it; absent until it was asked.
 * One that couldn't be reached at all, asked or dialed, is unreachable until it answers
 */
type Standing = { state: "paired" } | { state: "waiting"; error: string; unreachable: boolean };

const isPrints = (value: unknown) => value === undefined || (Array.isArray(value) && value.every((print) => typeof print === "string"));
const isKept = (read: unknown) =>
    isRecord(read) && isPrints(read.over) && isPrints(read.untold)
    && (read.reach === undefined || (isRecord(read.reach) && Object.values(read.reach).every(isRecord)))
    && (read.customIcon === undefined || read.customIcon === null || isComputerIcon(read.customIcon))
    && (read.name === undefined || typeof read.name === "string");

function iconIn(line: SharedLine): PaperSymbol {
    const facts = factsIn(line);
    return facts.customIcon ?? facts.icon ?? ODD_ICON;
}

/** what a listing says of a computer's icon: the chosen one only when there is one */
const icons = (icon: PaperSymbol, customIcon: PaperSymbol | null | undefined) => ({ icon, ...(customIcon ? { customIcon } : {}) });

const OVER_MAX = 200;
const CODE_FOR_MS = 10 * 60_000;
const ROUND_EVERY_MS = 60_000;
// how long a removal waits for the computers that stay to hear it before it names the ones that haven't, and a
// starting daemon for its first round before it lets the others in (one that's starting asks this one itself)
const HEAR_WAIT_MS = 15_000;
const TELL_AFTER_MS = 150;
// what a pairing sends of the list fits the frame a socket takes before it
// signs in, beside the certificate and the rest of the call
const INVITE_MAX_BYTES = PRE_AUTH_MAX_PAYLOAD - 64 * 1024;
// how long a computer that joined has to give back what its code let in
const SPENT_AFTER_MS = 30_000;
// how many listed computers vouch for one: enough that removals leave some, and few enough to fit the list
const VOUCHES_MAX = 16;
// vouches already checked, past which the oldest are checked again
const VOUCHED_MAX = 4096;

export interface PeersOptions {
    /** local/ */
    dir: string;
    auth: PaperCraneAuth;
    network: NetworkPort;
    /** what panels share */
    panels: PanelSync;
    /** the panels installed here and their versions, which pairing makes every computer's */
    installed: () => readonly { id: string; version: string }[];
    /** what kind of computer this is, for its icon */
    icon: PaperSymbol;
    /** how often every computer is asked what it knows (tests shorten it) */
    roundEveryMs?: number;
}

/** Emits "change" when the peers changed, and "shared" with a panel's id when what it shares did. */
export class Peers extends EventEmitter {
    private readonly list: SharedList;
    private readonly file: string;
    private kept: Kept;
    private shown: { code: string; timer: ReturnType<typeof setTimeout>; /** what the code let in */ entered?: string } | null = null;
    private letIn: string | null = null;
    // tokens codes let in, until each is given back or taken back here
    private readonly ending = new Map<string, ReturnType<typeof setTimeout>>();
    private standing = new Map<string, Standing>();
    private readonly tokens = new Map<string, PeerTokens>();
    // computers being asked, and those to ask again once that's done
    private asking = new Map<string, boolean>();
    // removals waiting on a computer to be handed the list: each ask that starts after one waits answers it
    private readonly hearing = new Map<string, ((heard: boolean) => void)[]>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running = false;
    private telling: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly options: PeersOptions) {
        super();
        this.list = new SharedList(path.join(options.dir, "shared.json"), lineMakesSense);
        this.file = path.join(options.dir, "peers.json");
        const kept = readStateFileSync<Partial<Kept>>(this.file, {}, "peers", isKept);
        this.kept = {
            customIcon: kept.customIcon,
            reach: kept.reach ?? {},
            over: kept.over ?? [],
            untold: kept.untold ?? [],
            ...(kept.name ? { name: kept.name } : {}),
        };
        options.auth.on("revoked", this.onRevoked);
        options.auth.on("paired", this.onPaired);
        options.auth.on("pairingCancelled", this.codeOver);
        // a computer removed while this one was off still holds a token here: none lets anything in until
        // the first round asked the others what they know (start)
        options.auth.holdPeers();
    }

    /** the daemon runs: the network port it had opens again, and the others are asked what's new */
    async start(): Promise<void> {
        this.running = true;
        // the removal of this computer was saved, and it ended before it left
        if (this.isRemoved() && this.others().length > 0) this.leave();
        else this.letInListed();
        // the first round's answers, each within HEAR_WAIT_MS; those that are off don't hold the others up longer
        const first = Promise.all(this.others().map((line) => this.heard(printIn(line))));
        try {
            if (this.options.network.isKept()) {
                if (this.inUse()) await this.options.network.open();
                else await this.options.network.close();
            }
        } finally {
            this.round();
            void first.then(() => this.options.auth.releasePeers());
        }
    }

    stop(): void {
        this.running = false;
        this.options.auth.off("revoked", this.onRevoked);
        this.options.auth.off("paired", this.onPaired);
        this.options.auth.off("pairingCancelled", this.codeOver);
        if (this.shown) clearTimeout(this.shown.timer);
        this.shown = null;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (this.telling) clearTimeout(this.telling);
        this.telling = null;
        for (const [token, timer] of this.ending) {
            clearTimeout(timer);
            this.revoke(token);
        }
        this.ending.clear();
        this.options.network.stop();
    }

    /** every other computer, and the certificate fingerprints of those that are over */
    peers(): { icon: PaperSymbol; customIcon?: PaperSymbol; peers: PeerRecord[]; over: string[] } {
        return {
            ...icons(this.ownIcon(), this.customIcon()),
            peers: this.others().map((line) => {
                const print = printIn(line);
                const { name, cert } = factsIn(line);
                const standing = this.standing.get(print);
                return {
                    id: computerId(print),
                    name,
                    ...icons(iconIn(line), factsIn(line).customIcon),
                    ...this.where(line),
                    cert,
                    token: this.tokensFor(cert).theirs,
                    state: standing?.state ?? "pairing",
                    ...(standing?.state === "waiting" ? { error: standing.error } : {}),
                };
            }),
            over: this.kept.over,
        };
    }

    /** every computer as a panel sees it, this one first */
    computers(): { id: string; name: string; icon: PaperSymbol; isThis: boolean; online: boolean }[] {
        const others = this.group().sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        return [
            { id: this.ownId(), name: this.ownName(), icon: this.ownIcon(), isThis: true, online: true },
            ...others.map((other) => ({ ...other, isThis: false, online: !this.isDown(other.id) })),
        ];
    }

    /** what every paired computer knows this one by */
    ownId(): string {
        return computerId(this.ownPrint());
    }

    // ── Paperboard Cloud ──

    /** What this computer's line says for Cloud, which its peers list it with; it says it from the next announcement on. */
    setOwnCloud(facts: CloudFacts): void {
        this.ownCloud = facts;
        const line = this.list.get(computerKey(this.ownPrint()));
        if (line && !line.gone && this.list.set(line.key, { ...factsIn(line), cloud: facts }, this.ownPrint())) this.settle();
    }
    private ownCloud: CloudFacts | undefined;

    /** Every computer the list has had, this one too, with what it says for Cloud and its life as a member (cloudMembers). */
    cloudComputers(): { name: string; cloud?: CloudFacts; life: number; gone: boolean }[] {
        const members = this.memberLives();
        return this.list.all().filter(isComputerLine).map((line) => {
            const { name, cloud } = factsIn(line);
            const gone = line.gone === true;
            const member = cloud && members.get(cloud.identityPublicKey);
            return { name, ...(cloud && { cloud }), life: member && !gone ? member.life : line.life, gone };
        });
    }

    /**
     * The link lines (linkLines.ts) as the trust store reads and writes them:
     * only it writes them, and a write goes to every paired computer.
     */
    linkPort(): LinkPort {
        return {
            lines: () => this.list.all().filter(isLinkLine),
            write: (changes) => {
                const own = this.ownPrint();
                this.list.edit(() => {
                    for (const change of changes) {
                        if (!isLinkLine({ key: change.key } as SharedLine)) throw new Error(`Not a link line: ${change.key}`);
                        // a new life each time: a new link touch outlives a removal made meanwhile at the old one
                        if ("end" in change) this.list.end(change.key, own);
                        else this.list.start(change.key, change.value, own, this.list.get(change.key)?.life ?? 0);
                    }
                });
                this.settle();
            },
            members: () => this.cloudMembers(),
            identityKey: async (cloudId) => {
                // this computer, paired or not: only pairing puts its line on the list
                if (this.ownCloud && (await computerIdOf(this.ownCloud.identityPublicKey)) === cloudId) return this.ownCloud.identityPublicKey;
                for (const line of this.list.all()) {
                    const key = !line.gone && isComputerLine(line) ? factsIn(line).cloud?.identityPublicKey : undefined;
                    if (key && (await computerIdOf(key)) === cloudId) return key;
                }
                return null;
            },
            onChange: (listener) => {
                this.on("change", listener);
                return () => this.off("change", listener);
            },
        };
    }

    /**
     * The paired computers by identity key, this one too (present even
     * while it has no line, or a gone one), each at the lives of its lines added
     * up and whether it is gone: what a link or unlock touch covers.
     * One key on a present line and on a gone one (a computer that paired
     * again under a new certificate) counts as present, past the removal
     * (memberLives).
     */
    private cloudMembers(): Member[] {
        // past the most a touch covers, the present ones and the latest removals
        const kept = [...this.memberLives().values()].sort((a, b) => Number(a.gone) - Number(b.gone) || b.life - a.life).slice(0, MEMBERS_MAX);
        return kept.sort((a, b) => (a.key < b.key ? -1 : 1));
    }

    private memberLives(): Map<string, Member> {
        // a key's life adds up the lives of every line it was on, gone or
        // present: pairing again or under a new certificate only ever raises
        // it, and a removal lands on the life it ends, where gone wins
        const lives = new Map<string, { life: number; gone: boolean }>();
        for (const line of this.list.all()) {
            const key = isComputerLine(line) ? factsIn(line).cloud?.identityPublicKey : undefined;
            if (!key) continue;
            const was = lives.get(key) ?? { life: 0, gone: true };
            lives.set(key, { life: was.life + line.life, gone: was.gone && line.gone === true });
        }
        // this computer counts itself, paired or not: only pairing puts its line
        // on the list, and one that was removed is past that removal
        const own = this.ownCloud?.identityPublicKey;
        if (own) {
            const self = lives.get(own) ?? { life: 0, gone: true };
            if (self.gone) lives.set(own, { life: self.life + 1, gone: false });
        }
        return new Map([...lives].map(([key, { life, gone }]) => [key, { key, life, gone }]));
    }

    /** All the lines this computer holds, with its vouches, for Cloud to keep sealed for the others. */
    async sharedLines(): Promise<SharedLine[]> {
        await this.vouch();
        return this.list.all();
    }

    /** Lines another computer of the mesh left with Cloud, kept as if it had said them here. */
    async mergeSharedLines(lines: readonly SharedLine[]): Promise<boolean> {
        await this.vet(lines);
        return this.take(this.admitted(lines));
    }

    /**
     * Whether a listed computer couldn't be reached when it was last asked or
     * dialed. One that is off is asked again meanwhile, so one that's back is
     * known as soon as it answers.
     */
    isDown(id: string): boolean {
        const line = this.others().find((other) => computerId(printIn(other)) === id);
        if (!line) return false;
        const print = printIn(line);
        const standing = this.standing.get(print);
        if (standing?.state !== "waiting" || !standing.unreachable) return false;
        if (!this.asking.has(print)) this.ask(print);
        return true;
    }

    /** A tunnel to a listed computer couldn't reach it, for `why`. */
    missed(id: string, why: string): void {
        const line = this.others().find((other) => computerId(printIn(other)) === id);
        if (line) this.stand(printIn(line), { state: "waiting", error: why, unreachable: true });
    }

    /** how a listed computer is dialed, by its id */
    remote(id: string): RemoteEntry | undefined {
        const line = this.others().find((other) => computerId(printIn(other)) === id);
        if (!line) return undefined;
        const { name, cert } = factsIn(line);
        return { id, name, ...this.where(line), cert, token: this.tokensFor(cert).theirs };
    }

    // ── adding one, from here ──

    /** Opens this computer to the network, and says what it and its other computers are. Nothing is trusted until keep(). */
    async invite(): Promise<{ lines: SharedLine[]; cert: string; id: string }> {
        const { cert } = await this.options.network.open();
        this.announce({ back: true });
        this.bringPanels();
        const lines = this.list.all();
        // they go out on the pairing socket, before it signs in
        if (Buffer.byteLength(JSON.stringify(lines)) > INVITE_MAX_BYTES) {
            await this.closeUnused();
            throw new Refusal(t("pairing.inviteTooLarge", { kb: Math.floor(INVITE_MAX_BYTES / 1024) }));
        }
        return { lines, cert, id: this.ownId() };
    }

    /**
     * The computer whose code was entered took this one in, and answered with
     * its list. What can refuse it is asked before anything is kept.
     */
    async keep(answer: { lines: SharedLine[]; fresh?: boolean }, cert: string, where: Where): Promise<string> {
        // something else may have closed it since invite(), and it stays open from here on
        await this.options.network.open();
        const print = printOf(cert);
        const key = computerKey(print);
        const said = answer.lines.filter((line) => line.key === key && this.list.allows(line));
        if (!said.some((line) => !line.gone)) throw new Refusal(t("pairing.otherUnnamed"));
        // what stands once its list is taken: a removal heard here before outlives what it said
        const known = answer.fresh ? undefined : this.list.get(key);
        const stands = [...said, ...(known ? [known] : [])].reduce((a, b) => (wins(b, a) ? b : a));
        const leftAgain = () => new Refusal(t("pairing.leftAgain"));
        if (stands.gone) throw leftAgain();
        this.joined(print);
        // the list is saved once, as it all leaves it
        let left: SharedLine[] = [];
        this.list.edit(() => {
            // it was removed from these computers' list, or this one from its: the old ones are over
            if (answer.fresh) left = this.forget();
            const was = this.others();
            // this one was removed meanwhile: it leaves them all
            if (this.list.take(answer.lines) && this.isRemoved() && (was.length > 0 || this.others().length > 0)) left = [...left, ...this.forget()];
            if (this.isPresent(key)) this.bringPanels();
        });
        if (!this.isPresent(key)) {
            this.settle(left);
            throw leftAgain();
        }
        this.save({ reach: { ...this.kept.reach, [print]: where }, untold: this.kept.untold.filter((p) => p !== print) });
        this.settle(left);
        this.learn(print, [where.host, where.address]);
        return computerId(print);
    }

    /**
     * Pairing stopped: the network closes again when nothing else uses it.
     * When it stopped after the other computer took this one in, and before
     * this one kept it, that computer is asked to forget this one.
     */
    async abandon(joined?: { cert: string; where: Where }): Promise<void> {
        if (joined && !this.isPresent(computerKey(printOf(joined.cert)))) await this.unjoin(joined.cert, joined.where);
        await this.closeUnused();
    }

    private async unjoin(cert: string, where: Where): Promise<void> {
        try {
            await askPeer({ hosts: remoteHosts(where), port: where.port, cert, token: this.tokensFor(cert).theirs }, "auth:revoke-self");
        } catch (err) {
            // it never took this one in: there is nothing to forget
            if (err instanceof PeerRefusal && err.code === ErrorCode.AUTH_REQUIRED) return;
            // quiet: the pairing's own failure is the one said; pairing again sets that computer right
            logger.warn("[peers] the computer a pairing stopped with wasn't told to forget this one:", errorMessage(err));
        }
        // That computer saves this one as stopped (leaves()), which pairing
        // again doesn't take for a removal this one missed: its line starts a
        // new life then, on that computer's word.
    }

    // ── being added, from the other computer ──

    /** Opens this computer to the network and shows a code for another one to enter, for a while. */
    async showCode(): Promise<{ code: string; name: string; address: string; until: number }> {
        const { port } = await this.options.network.open();
        this.announce({ back: true });
        this.bringPanels();
        const code = this.options.auth.startPairing();
        if (this.shown) clearTimeout(this.shown.timer);
        this.shown = { code, timer: this.codeEndsIn(CODE_FOR_MS) };
        this.letIn = null;
        return { code, name: this.ownName(), address: `${getNetworkIp()}:${port}`, until: Date.now() + CODE_FOR_MS };
    }

    /** whether the code still waits, and who entered it when it doesn't */
    codeStatus(): { waiting: boolean; paired: string | null } {
        return { waiting: this.shown !== null, paired: this.letIn };
    }

    hideCode(): void {
        // another code shows by now (papercrane pair): that one isn't this one's to end
        if (this.shown && this.options.auth.getPairingCode() === this.shown.code) this.options.auth.cancelPairing();
        else this.codeOver();
    }

    private codeEndsIn(ms: number): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => this.hideCode(), ms);
        unrefTimer(timer);
        return timer;
    }

    // its code was entered: whoever did is shown what joining adds, and joins or takes it back
    private readonly onPaired = (entry: AuthorizedToken) => {
        if (!this.shown) return;
        clearTimeout(this.shown.timer);
        this.shown = { ...this.shown, entered: entry.token };
        // not joined nor taken back by its end (auth takes it back then), it
        // is over, hidden or not, which ends the code too (onRevoked)
    };

    /** The others a computer that entered the code is added to. */
    group(): { id: string; name: string; icon: PaperSymbol }[] {
        return this.others().map((line) => ({ id: computerId(printIn(line)), name: factsIn(line).name, icon: iconIn(line) }));
    }

    // its code was used, hidden, or ended by wrong guesses: nobody else is waited for
    private readonly codeOver = () => {
        if (!this.shown) return;
        clearTimeout(this.shown.timer);
        this.shown = null;
        this.closeUnused().catch((err) => logger.error("[peers] the network port did not close:", err));
    };

    /**
     * A computer that entered the code joins, with the others it has: from
     * here on they are all one list. One that was removed from it before and
     * hadn't heard brings only itself.
     */
    join(from: string, handed: SharedLine[], remoteAddress: string): { lines: SharedLine[]; fresh?: boolean } {
        const theirs = handed.filter((line) => this.list.allows(line));
        const own = this.ownPrint();
        const print = printOf(from);
        if (print === own) throw new Refusal(t("pairing.withItself"));
        const key = computerKey(print);
        const theirSelf = theirs.find((line) => line.key === key && !line.gone);
        if (!theirSelf) throw new Refusal(t("pairing.pairingUnnamed"));
        // the list is saved once, as it all leaves it: a crash can't leave a line started here and not yet ended
        let left: SharedLine[] = [];
        const fresh = this.list.edit(() => {
            this.announce({ back: true });

            // removed from there, and not heard until now: this computer's others are over
            const self = this.list.get(computerKey(own));
            if (!self || self.gone) throw new Refusal(t("pairing.unreachable"));
            const removedThere = theirs.find((line) => line.key === self.key && line.gone && !factsIn(line).stopped);
            if (removedThere && removedThere.life >= self.life) {
                left = this.forget();
                this.announce({ back: true, past: removedThere.life });
            }
            this.bringPanels();
            const known = this.list.get(key);
            const together = known !== undefined && !known.gone;
            const fresh = known?.gone === true && !factsIn(known).stopped && known.life >= theirSelf.life;
            const brought = fresh ? [theirSelf] : theirs;
            // Home stays this group's: what was here before
            const homes = together ? [] : this.list.all().filter((line) => isHomeLine(line) && !line.gone);
            // and so does its Cloud link, once it ever had one; a group that never linked takes the one that joins
            const link = together || !this.list.get(LINK_KEY) ? [] : this.list.all().filter((line) => isLinkLine(line));
            this.list.take(brought.filter((line) => !(line.gone && joins(line) && this.isPresent(line.key) && !together)));
            // two lists become one: a computer or panel either still has, the other's old removal doesn't take
            if (!together) {
                for (const line of brought) {
                    if (!joins(line) || line.gone) continue;
                    if (this.list.get(line.key)?.gone) this.list.start(line.key, line.value, own);
                }
                for (const line of theirs) {
                    const mine = this.list.get(line.key);
                    if (line.gone && joins(line) && mine && !mine.gone && mine.life <= line.life) this.list.start(line.key, mine.value, own, line.life);
                }
                // The computer that entered the code takes this group's Home; its
                // own comes only where the group has none. A new
                // life of each such line here outlives what it handed over, all of
                // it, even on a fresh start that brings only itself.
                for (const home of homes) {
                    const came = theirs.find((line) => line.key === home.key);
                    this.list.start(home.key, home.value, own, Math.max(home.life, came?.life ?? 0));
                }
                // its link lines as they were, unlinked ones too, each past what the one joining handed
                for (const line of link) {
                    const came = theirs.find((other) => other.key === line.key);
                    this.list.start(line.key, line.value, own, Math.max(line.life, came?.life ?? 0));
                    if (line.gone) this.list.end(line.key, own);
                }
            }
            return fresh;
        });
        this.save({ untold: this.kept.untold.filter((p) => p !== print) });
        this.learn(print, [seenAs(remoteAddress)]);
        this.joined(print);
        this.settle(left);
        if (this.shown) {
            this.letIn = factsIn(theirSelf).name;
            this.codeOver();
        }
        return { lines: this.list.all(), ...(fresh ? { fresh } : {}) };
    }

    /** What the code let in has joined: it gives its token back, and is let in by the list from here on. */
    spent(token: string): void {
        if (this.lineOf(token)) return;
        this.revokeIn(token, SPENT_AFTER_MS);
    }

    private revokeIn(token: string, ms: number): void {
        const timer = setTimeout(() => {
            this.ending.delete(token);
            this.revoke(token);
        }, ms);
        unrefTimer(timer);
        clearTimeout(this.ending.get(token));
        this.ending.set(token, timer);
    }

    private revoke(token: string): void {
        try { this.options.auth.revokeToken(token); }
        catch (err) { logger.error("[peers] a pairing's own token wasn't taken back:", err); }
    }

    // what the others knew was before this one joined: each is asked anew
    private joined(print: string): void {
        this.standing.clear();
        this.standing.set(print, { state: "paired" });
    }

    // ── keeping up ──

    /** Another computer says what it knows, and hears what this one does. */
    async sync(token: string, lines: SharedLine[], remoteAddress: string): Promise<{ lines: SharedLine[] }> {
        if (!this.lineOf(token)) throw new Refusal(t("pairing.notOnList"), ErrorCode.FORBIDDEN);
        await Promise.all([this.vet(lines), this.vouch()]);
        // it may have been removed meanwhile
        const line = this.lineOf(token);
        if (!line) throw new Refusal(t("pairing.notOnList"), ErrorCode.FORBIDDEN);
        const print = printIn(line);
        this.stand(print, { state: "paired" });
        this.learn(print, [seenAs(remoteAddress)]);
        // its lines are kept before it's answered (one that can't keep them
        // says so, and the other doesn't count it as told), and what they do
        // follows the answer: it can end what carries the answer
        const was = this.others();
        const changed = this.list.take(this.admitted(lines, print));
        const answer = { lines: this.list.all() };
        setImmediate(() => {
            try { if (changed) this.took(was); }
            catch (err) { logger.error("[peers] what another computer knows wasn't followed:", err); }
        });
        return answer;
    }

    /** What a removed computer hears instead of "unknown": its own line, gone. */
    removedLine(token: unknown): SharedLine | null {
        if (typeof token !== "string") return null;
        return this.list.all().find((line) => line.gone && isComputerLine(line) && secretsMatch(this.tokensFor(factsIn(line).cert).ours, token)) ?? null;
    }

    /** Whether the computer holding this token answers when called back, or why it doesn't. */
    async callBack(token: string): Promise<{ reachable: boolean; error?: string }> {
        const line = this.lineOf(token);
        if (!line) throw new Refusal(t("pairing.notOnList"), ErrorCode.NOT_FOUND);
        try {
            await this.call(line, "auth:verify");
            return { reachable: true };
        } catch (err) {
            return { reachable: false, error: errorMessage(err) };
        }
    }

    // ── the panels Paperboard has ──

    /**
     * Every panel the list knows: while Paperboard has it, the version every computer runs (null on a
     * v0.4 computer's line, which names none); null once it was removed.
     */
    panels(): Map<string, { version: string | null } | null> {
        return new Map(this.list.all().filter(isPanelLine).map((line) => [panelIn(line), line.gone ? null : { version: panelVersionIn(line) }]));
    }

    /** A panel was added here, at this version: every computer gets it. One on its own brings its panels when it is paired. */
    addPanel(panelId: string, version: string | undefined): void {
        if (!version) return;
        const line = this.list.get(panelKey(panelId));
        if (line && !line.gone) return this.raisePanel(panelId, version);
        // one the list knows as removed would go from here again, alone or not
        if (!line && this.others().length === 0) return;
        this.list.start(panelKey(panelId), { version } satisfies PanelLineValue, this.ownPrint());
        this.settle();
    }

    /** A panel here runs this version: when it's newer than what the others run, or they name none, every computer updates to it. */
    raisePanel(panelId: string, version: string | undefined): void {
        const line = this.list.get(panelKey(panelId));
        if (!version || !line || line.gone) return;
        const runs = panelVersionIn(line);
        if (runs !== null && !semverGt(version, runs)) return;
        if (this.list.set(line.key, { version } satisfies PanelLineValue, this.ownPrint())) this.settle();
    }

    /** A panel here was installed older on purpose (PanelKeeper.installHere): what every computer runs is that now. */
    lowerPanel(panelId: string, version: string): void {
        const line = this.list.get(panelKey(panelId));
        if (!line || line.gone) return;
        if (this.list.set(line.key, { version } satisfies PanelLineValue, this.ownPrint())) this.settle();
    }

    /** A panel was removed here: it goes from every computer. */
    removePanel(panelId: string): void {
        if (this.list.end(panelKey(panelId), this.ownPrint())) this.settle();
    }

    // Computers that pair have each other's panels. Whether that is news here.
    private bringPanels(): boolean {
        const news = this.options.installed().filter(({ id }) => !this.isPresent(panelKey(id)));
        for (const { id, version } of news) this.list.start(panelKey(id), { version } satisfies PanelLineValue, this.ownPrint());
        return news.length > 0;
    }

    // ── the backup locations ──

    /** Every backup location the computers share. */
    locations(): StoredLocation[] {
        return this.list.all().filter((line) => isLocationLine(line) && !line.gone).flatMap((line) => locationIn(line) ?? []);
    }

    /** whether the list ever knew a location, there or gone */
    knowsLocation(id: string): boolean {
        return this.list.get(locationKey(id)) !== undefined;
    }

    /** Adds a location, or changes it, for every computer. */
    putLocation(location: StoredLocation): void {
        const key = locationKey(location.id);
        if (this.isPresent(key) ? this.list.set(key, location, this.ownPrint()) : (this.list.start(key, location, this.ownPrint()), true)) this.settle();
    }

    removeLocation(id: string): void {
        if (this.list.end(locationKey(id), this.ownPrint())) this.settle();
    }

    // ── Home ──

    /** Each of Home's arrangements, as last saved on any computer; null where none was. */
    home(): Record<HomeLayoutName, unknown> {
        return Object.fromEntries(HOME_LAYOUTS.map((layout) => {
            const line = this.list.get(homeKey(layout));
            return [layout, line && !line.gone ? line.value : null];
        })) as Record<HomeLayoutName, unknown>;
    }

    /** Arranges Home, for every computer. */
    setHome(layout: HomeLayoutName, value: unknown): void {
        const key = homeKey(layout);
        if (!isRecord(value)) throw new Refusal("Home's layout must be an object");
        if (JSON.stringify(value).length > LINE_VALUE_MAX) throw new Refusal(`Home's layout holds at most ${LINE_VALUE_MAX / 1024} KB`);
        if (this.isPresent(key) ? this.list.set(key, value, this.ownPrint()) : (this.list.start(key, value, this.ownPrint()), true)) this.settle();
    }

    /** Asks a listed computer something; says where it answered. */
    askComputer(id: string, action: string, params?: Record<string, unknown>, options?: AskOptions): Promise<{ answer: unknown; host: string; port: number; cert: string; token: string }> {
        const line = this.others().find((other) => computerId(printIn(other)) === id);
        if (!line) throw new Refusal(t("pairing.notPairedAnymore"), ErrorCode.NOT_FOUND);
        const { cert } = factsIn(line);
        return this.call(line, action, params, options).then((answered) => ({ ...answered, cert, token: this.tokensFor(cert).theirs }));
    }

    // ── what panels share ──

    /** What a panel shares, by field and name. */
    shared(panelId: string): SharedValues {
        return this.options.panels.values(panelId);
    }

    /** Changes one shared value, for every computer; null takes it out. */
    setShared(panelId: string, field: string, name: string, value: unknown): void {
        if (this.options.panels.set(panelId, field, name, value)) this.sharedChanged(panelId);
    }

    /** Takes out all a panel shares, for every computer. */
    clearShared(panelId: string): void {
        if (this.options.panels.clear(panelId)) this.sharedChanged(panelId);
    }

    /** Another computer says what it holds of each panel, and hears which differ here. */
    differing(token: string, fingerprints: Record<string, string>): { differ: string[] } {
        this.requireListed(token);
        return { differ: this.options.panels.differing(fingerprints) };
    }

    /** Another computer's list of a panel, for the one both hold from here on. */
    exchange(token: string, panelId: string, list: PanelList): { list: PanelList } {
        this.requireListed(token);
        this.takePanel(panelId, list);
        return { list: this.options.panels.list(panelId) };
    }

    /** Refuses a token that isn't a listed computer's. */
    requireListed(token: string): void {
        if (!this.lineOf(token)) throw new Refusal(t("pairing.notOnList"), ErrorCode.FORBIDDEN);
    }

    private takePanel(panelId: string, list: PanelList): void {
        if (this.options.panels.take(panelId, list)) this.sharedChanged(panelId);
    }

    private sharedChanged(panelId: string): void {
        this.emit("shared", panelId);
        this.tellSoon();
    }

    // only the panels that differ are handed over
    private async syncPanels(line: SharedLine): Promise<void> {
        const { answer } = await this.call(line, "peer:panels", { fingerprints: this.options.panels.fingerprints() });
        const differ = (answer as { differ?: unknown } | null)?.differ;
        for (const panelId of Array.isArray(differ) ? differ.filter(isPanelId) : []) {
            if (!this.running || !this.isPresent(line.key)) return;
            try {
                const { answer } = await this.call(line, "peer:panel", { panelId, list: this.options.panels.list(panelId) });
                if (!this.running || !this.isPresent(line.key)) return;
                this.takePanel(panelId, readValue(panelList(), (answer as { list?: unknown } | null)?.list, "the answer"));
            } catch (err) {
                // one panel's trouble isn't the next one's
                logger.warn(`[peers] what ${panelId} shares wasn't brought up to date with ${factsIn(line).name}:`, errorMessage(err)); // quiet: the next round tries again
            }
        }
    }

    // a few changes at once travel together
    private tellSoon(): void {
        if (!this.running || this.telling) return;
        this.telling = setTimeout(() => {
            this.telling = null;
            for (const line of this.others()) this.ask(printIn(line));
        }, TELL_AFTER_MS);
        unrefTimer(this.telling);
    }

    // ── changing the list ──

    /** Names a computer, for all of them; no certificate: this one. */
    rename(cert: string | undefined, name: string): void {
        this.updateComputer(cert, { name });
    }

    setIcon(cert: string | undefined, customIcon: PaperSymbol | null): void {
        this.updateComputer(cert, { customIcon });
    }

    private updateComputer(cert: string | undefined, change: { name: string } | { customIcon: PaperSymbol | null }): void {
        const line = this.list.get(computerKey(cert ? printOf(cert) : this.ownPrint()));
        if (!line || line.gone) {
            if (cert) throw new Refusal(t("pairing.notPairedAnymore"), ErrorCode.NOT_FOUND);
            // Before pairing, or after leaving a group, keep the choice for the next announcement.
            const before = this.kept;
            this.save(change);
            if (before !== this.kept) this.emit("change");
            return;
        }
        if (this.list.set(line.key, { ...factsIn(line), ...change }, this.ownPrint())) this.settle();
    }

    /**
     * Takes a computer off the list: out at once here, out everywhere as the others hear of it, itself included.
     * Resolves with the names of the computers that stay and weren't handed the list in time: until they
     * hear it from one that was, they still let the removed computer in.
     */
    async remove(cert: string): Promise<{ unheard: string[] }> {
        const print = printOf(cert);
        if (!this.isPresent(computerKey(print))) return { unheard: [] };
        const staying = this.others().filter((line) => printIn(line) !== print);
        // a daemon that stopped tells nobody
        if (!this.running) {
            this.takeOut(print, true);
            return { unheard: staying.map((line) => factsIn(line).name) };
        }
        // waiting before it's taken out: the round that takes it out is the one that tells them
        const heard = staying.map((line) => this.heard(printIn(line)));
        this.takeOut(print, true);
        const told = await Promise.all(heard);
        return { unheard: staying.filter((_, i) => !told[i]).map((line) => factsIn(line).name) };
    }

    // whether the next ask of this computer hands it this computer's list, within HEAR_WAIT_MS
    private heard(print: string): Promise<boolean> {
        return new Promise((resolve) => {
            const told = (heard: boolean) => {
                clearTimeout(timer);
                resolve(heard);
            };
            // one that never answers isn't waited on past it, nor kept
            const timer = setTimeout(() => {
                const left = (this.hearing.get(print) ?? []).filter((one) => one !== told);
                if (left.length > 0) this.hearing.set(print, left);
                else this.hearing.delete(print);
                resolve(false);
            }, HEAR_WAIT_MS);
            unrefTimer(timer);
            this.hearing.set(print, [...(this.hearing.get(print) ?? []), told]);
        });
    }

    /** A computer asked to be forgotten: its pairing stopped half way. */
    leaves(token: string): void {
        const line = this.lineOf(token);
        if (line) this.takeOut(printIn(line), false, true);
    }

    /** A computer answers somewhere new. */
    moved(cert: string, where: Where): void {
        const print = printOf(cert);
        if (!this.isPresent(computerKey(print))) return;
        this.save({ reach: { ...this.kept.reach, [print]: where } });
        this.learn(print, [where.host, where.address]);
        // the app just reached it there: it isn't off, whatever it says once it's asked again
        const standing = this.standing.get(print);
        if (standing?.state === "waiting" && standing.unreachable) {
            this.stand(print, { ...standing, unreachable: false });
            this.ask(print);
        }
    }

    private takeOut(print: string, tell: boolean, stopped = false): void {
        const key = computerKey(print);
        if (!this.isPresent(key)) return;
        if (tell) this.save({ untold: [...this.kept.untold, print].slice(-OVER_MAX) });
        this.list.end(key, this.ownPrint(), stopped ? { ...factsIn(this.list.get(key)!), stopped: true } : undefined);
        this.settle();
    }

    // a token was revoked here (the terminal screen, say): its computer is out
    private readonly onRevoked = (entry: AuthorizedToken) => {
        if (entry.panelId) return;
        clearTimeout(this.ending.get(entry.token));
        this.ending.delete(entry.token);
        // it was entered, and taken back
        if (this.shown?.entered === entry.token) this.codeOver();
        const line = this.lineOf(entry.token);
        if (line) this.takeOut(printIn(line), true);
        else this.closeUnused().catch((err) => logger.error("[peers] the network port did not close:", err));
    };

    /** Lines from another computer; whether any stands. */
    private take(lines: readonly SharedLine[]): boolean {
        const was = this.others();
        if (!this.list.take(lines)) return false;
        this.took(was);
        return true;
    }

    // what lines just kept do, `was` being the others before them
    private took(was: readonly SharedLine[]): void {
        // this computer was removed: the others are over for it, those that were just heard of too
        if (this.isRemoved() && (was.length > 0 || this.others().length > 0)) this.leave();
        else this.settle();
    }

    private isRemoved(): boolean {
        return this.list.get(computerKey(this.ownPrint()))?.gone === true;
    }

    private leave(): void {
        this.settle(this.forget());
    }

    // Only this computer's own line stays, so that it comes back as more than
    // was removed, the backup locations, which its backups still go to, and
    // Home as it was arranged. The Cloud link goes: it is the group's, and
    // this computer is unlinked. The others it had are what it returns, for
    // settle() to let go of.
    private forget(): SharedLine[] {
        const left = this.others();
        const key = computerKey(this.ownPrint());
        const own = this.list.get(key);
        if (own) this.save({ customIcon: factsIn(own).customIcon ?? null });
        this.list.edit(() => {
            this.list.end(key, this.ownPrint());
            this.list.keepOnly([key, ...this.list.all().filter((line) => isLocationLine(line) || isHomeLine(line)).map((line) => line.key)]);
        });
        return left;
    }

    // The list changed: exactly its computers are let in, the app hears, and
    // the others are told.
    private settle(left: readonly SharedLine[] = []): void {
        const gone = [...this.list.all().filter((line) => line.gone && isComputerLine(line) && printIn(line) !== this.ownPrint()), ...left];
        const present = this.others().map((line) => certFingerprint(factsIn(line).cert));
        const over = gone.map((line) => certFingerprint(factsIn(line).cert)).filter((print) => !present.includes(print));
        this.save({
            over: [...new Set([...this.kept.over.filter((print) => !present.includes(print)), ...over])].slice(-OVER_MAX),
            untold: this.kept.untold.filter((print) => !this.isPresent(computerKey(print))),
        });
        for (const line of gone) {
            if (this.isPresent(line.key)) continue;
            this.standing.delete(printIn(line));
        }
        this.letInListed();
        this.emit("change");
        this.closeUnused().catch((err) => logger.error("[peers] the network port did not close:", err));
        this.round();
    }

    // Every token a computer was let in with that the list no longer has is
    // taken back, whichever write a daemon that ended last got to.
    private letInListed(): void {
        const listed = new Map(this.others().map((line) => [this.tokensFor(factsIn(line).cert).ours, factsIn(line).name]));
        for (const token of this.options.auth.peerGrants()) if (!listed.has(token)) this.options.auth.revokeToken(token);
        for (const [ours, name] of listed) {
            if (this.options.auth.hasToken(ours)) continue;
            try { this.options.auth.grant(ours, name); }
            catch (err) { logger.error(`[peers] ${name} isn't let in:`, err); }
        }
    }

    // ── the rounds ──

    /** Asks every computer what it knows, now and then every minute. */
    private round(): void {
        if (!this.running) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.round(), this.options.roundEveryMs ?? ROUND_EVERY_MS);
        unrefTimer(this.timer);
        try { this.announce(); }
        catch (err) { logger.error("[peers] where this computer is wasn't kept:", err); }
        for (const line of this.others()) this.ask(printIn(line));
        for (const print of this.kept.untold) this.ask(print);
    }

    private ask(print: string): void {
        if (this.asking.has(print)) {
            this.asking.set(print, true);
            return;
        }
        this.asking.set(print, false);
        this.askOnce(print)
            .catch((err) => logger.error("[peers] what another computer knows wasn't kept:", err))
            .finally(() => {
                const again = this.asking.get(print);
                this.asking.delete(print);
                if (again && this.running) this.ask(print);
            });
    }

    private async askOnce(print: string): Promise<void> {
        // the removals waiting when this ask starts: it carries the list they wrote
        const waiting = this.hearing.get(print) ?? [];
        this.hearing.delete(print);
        // answered once it took the list, not after the panels are compared too
        let answered = false;
        const answer = (heard: boolean) => {
            if (answered) return;
            answered = true;
            for (const told of waiting) told(heard);
        };
        try {
            await this.syncWith(print, () => answer(true));
        } finally {
            answer(false);
        }
    }

    // hands a computer this computer's list and takes what it knows; handed() once it took the list.
    // What it answers is taken right after, with no await between: those waiting on handed() (the
    // startup hold among them) go on only once a removal it carried is in force here
    private async syncWith(print: string, handed: () => void): Promise<void> {
        const line = this.list.get(computerKey(print));
        if (!line || !this.running) return;
        if (line.gone) return this.tell(print, line);
        let lines: SharedLine[];
        try {
            await this.vouch();
            const { answer, host, port } = await this.call(line, "peer:sync", { lines: this.list.all() });
            lines = (answer as { lines?: SharedLine[] } | null)?.lines ?? [];
            await this.vet(lines);
            handed();
            if (!this.running || !this.isPresent(line.key)) return;
            this.reached(print, line, host, port);
            this.stand(print, { state: "paired" });
        } catch (err) {
            if (!this.running || !this.isPresent(line.key)) return;
            const unknown = err instanceof PeerRefusal && err.code === ErrorCode.AUTH_REQUIRED;
            // one that answered, refusing, is there
            this.stand(print, { state: "waiting", error: unknown ? t("pairing.notHeardOf") : errorMessage(err), unreachable: !(err instanceof PeerRefusal) });
            return;
        }
        this.take(this.admitted(lines, print));
        if (!this.isPresent(line.key)) return;
        try { await this.syncPanels(line); }
        catch (err) {
            // quiet: it was reached a moment ago, and the next round asks again
            logger.warn(`[peers] what panels share wasn't compared with ${factsIn(line).name}:`, errorMessage(err));
        }
    }

    // a removed computer is told its own line, until it has heard it
    private async tell(print: string, line: SharedLine): Promise<void> {
        try {
            await this.call(line, "peer:sync", { lines: [line] });
        } catch (err) {
            // it doesn't know this computer: it has heard already
            if (!(err instanceof PeerRefusal && err.code === ErrorCode.AUTH_REQUIRED)) {
                logger.debug(`[peers] ${factsIn(line).name} hasn't been told it is removed:`, errorMessage(err));
                return;
            }
        }
        this.save({ untold: this.kept.untold.filter((p) => p !== print) });
    }

    private stand(print: string, standing: Standing): void {
        const before = this.standing.get(print);
        this.standing.set(print, standing);
        // whether it's online is said too, not only whether it's paired
        const down = (s?: Standing) => s?.state === "waiting" && s.unreachable;
        if (before?.state !== standing.state || down(before) !== down(standing)) this.emit("change");
    }

    // what answered is where it is dialed first from now on
    private reached(print: string, line: SharedLine, host: string, port: number): void {
        const { host: first, address, port: at } = this.where(line);
        if (port !== at || (host !== first && host !== address)) {
            const name = /\.local$/i.test(first) && port === at ? first : undefined;
            this.save({ reach: { ...this.kept.reach, [print]: name ? { host: name, address: host, port } : { host, port } } });
        }
        this.learn(print, [host]);
    }

    /** a computer was seen at these addresses, which the others could reach it at too */
    private learn(print: string, hosts: (string | undefined | null)[]): void {
        const line = this.list.get(computerKey(print));
        if (!line || line.gone) return;
        const facts = factsIn(line);
        if (this.list.set(line.key, { ...facts, hosts: withHosts(facts.hosts, hosts) }, this.ownPrint())) this.settle();
    }

    // ── vouching ──

    /** Vouches for every other computer listed here, at its line's life, unless enough listed ones do already. */
    private async vouch(): Promise<void> {
        const own = this.ownPrint();
        const vouches = vouchesIn(this.list.all());
        const owed = this.others().filter((line) => {
            const standing = (vouches.get(printIn(line)) ?? []).filter((v) => v.life === line.life && this.isPresent(computerKey(v.by)));
            return standing.length < VOUCHES_MAX && !standing.some((v) => v.by === own);
        });
        if (owed.length === 0) return;
        const key = await (this.vouchingKey ??= vouchKey(new Uint8Array(crypto.createPrivateKey(this.identity().key).export({ type: "pkcs8", format: "der" }))));
        const signed = await Promise.all(owed.map(async (line) => ({ line, sig: await vouch(key, printIn(line), line.life) })));
        this.list.edit(() => {
            // the list as it stands after the signing
            for (const { line, sig } of signed) {
                if (this.isPresent(line.key) && this.list.get(line.key)!.life === line.life) this.list.start(vouchLineKey(printIn(line), own), { sig }, own, line.life - 1);
            }
        });
    }
    private vouchingKey: Promise<CryptoKey> | undefined;

    /** Checks the vouches handed over with the lines that would let a computer in, for admitted() to count. */
    private async vet(lines: readonly SharedLine[]): Promise<void> {
        const asking = lines.filter((line) => this.wouldLetIn(line));
        if (asking.length === 0) return;
        const certs = new Map<string, string>();
        for (const line of [...this.list.all(), ...lines]) {
            if (isComputerLine(line) && !certs.has(printIn(line)) && makesSense(line)) certs.set(printIn(line), factsIn(line).cert);
        }
        const vouches = vouchesIn(lines);
        for (const line of asking) {
            for (const v of vouches.get(printIn(line)) ?? []) {
                const id = vouchId(v);
                const cert = certs.get(v.by);
                if (v.life !== line.life || !cert || this.vouched.has(id)) continue;
                const spki = new Uint8Array(new crypto.X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }));
                if (!(await vouchHolds(spki, v.subject, v.life, v.sig))) continue;
                if (this.vouched.size >= VOUCHED_MAX) this.vouched.clear();
                this.vouched.add(id);
            }
        }
    }
    private readonly vouched = new Set<string>();

    /**
     * The lines that stand here of these: those that would let a computer in
     * only with a vouch vet() checked, by a computer listed once the rest
     * stand. One let in that way counts for the next. `from` is the listed
     * computer that handed them over itself, when one did.
     */
    private admitted(lines: readonly SharedLine[], from?: string): SharedLine[] {
        const asking = new Set(lines.filter((line) => this.wouldLetIn(line)));
        if (asking.size === 0) return [...lines];
        const listed = new Set(this.list.all().filter((line) => isComputerLine(line) && !line.gone).map(printIn));
        for (const line of lines) {
            if (!isComputerLine(line) || !line.gone) continue;
            const known = this.list.get(line.key);
            if (!known || wins(line, known)) listed.delete(printIn(line));
        }
        // TODO(remove after v0.7): a v0.5 computer vouches for nobody, so one
        // it paired would never count here. A listed computer that hands its
        // lines over itself, vouching for none of them, is taken at its word
        // for a computer at its first life that this one has never had a line
        // for: never for itself, nor for a later life, which still needs a
        // vouch (it gets one once that computer updates), so a removal, which
        // ends a life no lower, still holds.
        const vouches = vouchesIn(lines);
        const unvouching = from !== undefined && listed.has(from) && ![...vouches.values()].flat().some((v) => v.by === from);
        const onItsWord = (line: SharedLine) => unvouching && line.life === 1 && printIn(line) !== from && !this.list.get(line.key);
        const counts = (line: SharedLine) => onItsWord(line)
            || (vouches.get(printIn(line)) ?? []).some((v) => v.life === line.life && listed.has(v.by) && this.vouched.has(vouchId(v)));
        const let_ = new Set<SharedLine>();
        for (let more = true; more;) {
            more = false;
            for (const line of asking) {
                if (let_.has(line) || !counts(line)) continue;
                let_.add(line);
                listed.add(printIn(line));
                more = true;
            }
        }
        return lines.filter((line) => !asking.has(line) || let_.has(line));
    }

    // a computer's line that's new here, or a new life of one: what only pairing or a vouch lets in
    private wouldLetIn(line: SharedLine): boolean {
        if (!isComputerLine(line) || line.gone || !makesSense(line)) return false;
        const known = this.list.get(line.key);
        return !known || (known.gone ? wins(line, known) : line.life > known.life);
    }

    // ── this computer's own line ──

    /** Says where this computer is. Only pairing puts it on the list, or back on it. */
    private announce({ back = false, past = 0 }: { back?: boolean; past?: number } = {}): void {
        const at = this.options.network.current();
        if (!at) return;
        const print = printOf(at.cert);
        const line = this.list.get(computerKey(print));
        if ((!line || line.gone) && !back) return;
        // a line coming back isn't stopped any more
        const { stopped: _, ...before } = line ? factsIn(line) : ({} as Partial<ComputerFacts>);
        const facts = {
            ...before,
            name: before.name ?? (this.kept.name || computerHostname() || "Paperboard"),
            cert: at.cert,
            port: at.port,
            icon: this.options.icon,
            customIcon: this.customIcon(),
            hosts: withHosts(before.hosts ?? [], [mdnsHostName(), getNetworkIp()]),
            ...(this.ownCloud && { cloud: this.ownCloud }),
        };
        if (!line || line.gone) this.list.start(computerKey(print), facts, print, past);
        else if (this.list.set(line.key, facts, print)) this.emit("change");
    }

    private customIcon(): PaperSymbol | null {
        const line = this.list.get(computerKey(this.ownPrint()));
        return line && !line.gone ? factsIn(line).customIcon ?? null : this.kept.customIcon ?? null;
    }

    ownIcon(): PaperSymbol {
        return this.customIcon() ?? this.options.icon;
    }

    /** what this computer is called */
    ownName(): string {
        const line = this.list.get(computerKey(this.ownPrint()));
        return line ? factsIn(line).name : this.kept.name || computerHostname() || "Paperboard";
    }

    // ── reading it ──

    private others(): SharedLine[] {
        const lines = this.list.all().filter((line) => isComputerLine(line) && !line.gone);
        if (lines.length === 0) return lines;
        const own = this.ownPrint();
        return lines.filter((line) => printIn(line) !== own);
    }

    private isPresent(key: string): boolean {
        const line = this.list.get(key);
        return line !== undefined && !line.gone;
    }

    private lineOf(token: string): SharedLine | undefined {
        return this.others().find((line) => this.tokensFor(factsIn(line).cert).ours === token);
    }

    private where(line: SharedLine): Where {
        const { hosts, port } = factsIn(line);
        const kept = this.kept.reach[printIn(line)];
        if (kept) return kept;
        const name = hosts.find((host) => /\.local$/i.test(host));
        const address = hosts.find((host) => host !== name);
        return { host: name ?? address ?? "", ...(name && address ? { address } : {}), port };
    }

    // where it answered last, then everywhere else it was ever reached
    private async call(line: SharedLine, action: string, params?: Record<string, unknown>, options?: AskOptions) {
        const { hosts, port, cert } = factsIn(line);
        const where = this.where(line);
        const peer = { cert, token: this.tokensFor(cert).theirs };
        const first = where.host ? remoteHosts(where) : [];
        const rest = port === where.port ? hosts.filter((host) => !first.includes(host)) : hosts;
        if (first.length === 0) throw new Error(t("pairing.noAddress"));
        try {
            return await askPeer({ ...peer, hosts: first, port: where.port }, action, params, options);
        } catch (err) {
            // asked once already, it isn't asked again: a block it ran would run twice
            if (!(err instanceof PeerUnreachable) || rest.length === 0) throw err;
            return await askPeer({ ...peer, hosts: rest, port }, action, params, options);
        }
    }

    private identity() {
        return (this.ownIdentity ??= loadOrCreateTlsIdentity(this.options.dir));
    }
    private ownIdentity: ReturnType<typeof loadOrCreateTlsIdentity> | undefined;

    private ownPrint(): string {
        return (this.print ??= printOf(this.identity().cert));
    }
    private print: string | undefined;

    private tokensFor(cert: string): PeerTokens {
        let tokens = this.tokens.get(cert);
        if (!tokens) this.tokens.set(cert, (tokens = peerTokens(this.identity(), cert)));
        return tokens;
    }

    // ── the network, and the file ──

    // the last computer is gone: this one listens to itself again
    private async closeUnused(): Promise<void> {
        if (!this.inUse()) await this.options.network.close(() => this.inUse());
    }

    private inUse(): boolean {
        return this.shown !== null || this.others().length > 0 || this.options.auth.hasPairedClients();
    }

    private save(change: Partial<Kept>): void {
        const next = { ...this.kept, ...change };
        if (JSON.stringify(next) === JSON.stringify(this.kept)) return;
        writeJsonAtomicSync(this.file, next, { mode: 0o600 });
        this.kept = next;
    }
}

const lineMakesSense = (line: SharedLine): boolean =>
    isPanelLine(line) ? panelMakesSense(line) : isLocationLine(line) ? locationIn(line) !== null : isHomeLine(line) ? homeMakesSense(line)
    : isLinkLine(line) ? linkLineMakesSense(line) : isVouchLine(line) ? vouchIn(line) !== null : makesSense(line);

const vouchId = (v: Vouch) => `${v.by}:${v.subject}:${v.life}:${v.sig}`;

/** the vouches among these lines, by whom they are for */
function vouchesIn(lines: readonly SharedLine[]): Map<string, Vouch[]> {
    const all = new Map<string, Vouch[]>();
    for (const line of lines) {
        const v = isVouchLine(line) ? vouchIn(line) : null;
        if (v) all.set(v.subject, [...(all.get(v.subject) ?? []), v]);
    }
    return all;
}

/** what two computers' lists say together once they pair, whatever one of them removed before */
const joins = (line: SharedLine): boolean => isComputerLine(line) || isPanelLine(line) || isLocationLine(line);

/** the address a call came from, when another computer could use it too */
function seenAs(remoteAddress: string): string | undefined {
    const seen = remoteAddress.replace(/^::ffff:/i, "");
    // a zone (fe80::1%eth0) is this computer's own, and means nothing on another
    return isAddress(seen) && !seen.includes("%") ? seen : undefined;
}
