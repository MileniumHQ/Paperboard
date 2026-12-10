// The secrets blocks hand on (PaperAPI's blockSecrets.ts). A service gives a
// secret's text here and gets back a BlockSecret, a small handle with a
// random ref, which travels through block calls as any value does; the text
// stays in this daemon's memory, never on its disk, until nobody needs it.
//
// Who may read one: the panel that made it, and each panel a block call
// hands it to, as with block files (blockFiles.ts): a call's request is
// walked for secrets the caller may read, which become the callee's, and its
// answer for those the callee gives back, which become the caller's. A host
// credential reads all. A ref names nothing else: it's 128 random bits.
//
// A secret kept by another computer is brought here when a call hands it to
// a panel on this one, over the pairing, and is forgotten once the call
// ends, unless the call gives it back.
//
// How long one is kept: until whoever has it lets go of it (Blocks does when
// its flow's run ends), or a day after it was last made, handed on or read.
import * as crypto from "crypto";
import { BLOCK_FILE_REF, MAX_BLOCK_SECRET_RELEASE, blockSecretsIn, isBlockSecret, type BlockSecret } from "@mileniumhq/paperapi/blocksSchema";
import { ErrorCode } from "../core/protocol";
import { unrefTimer } from "../core/storage";
import type { Peers } from "../peers/peers";
import { PeerRefusal } from "../peers/askPeer";
import { Refusal } from "../rpc/errors";
import type { FileReader } from "./blockFiles";

/** how long a secret nobody let go of is kept after it was last used */
export const BLOCK_SECRET_KEEP_MS = 24 * 60 * 60_000;
const SWEEP_MS = 60 * 60_000;
/** the longest secret kept: far more than any key, token or password */
const MAX_SECRET_LENGTH = 64 * 1024;

interface Kept {
    value: string;
    readers: Set<string>;
    usedAt: number;
}

const gone = () => new Refusal("That secret is no longer kept. A secret a block gives lasts until its flow ends, or a day", ErrorCode.NOT_FOUND);

export class BlockSecrets {
    private kept = new Map<string, Kept>();
    private sweeper: ReturnType<typeof setInterval> | null = null;
    private peers: Pick<Peers, "askComputer"> | null = null;

    constructor(
        /** the id every paired computer knows this one by */
        private readonly ownId: () => string,
        private readonly now: () => number = Date.now,
    ) {}

    open(peers: Pick<Peers, "askComputer"> | null): void {
        this.peers = peers;
        if (!this.sweeper) {
            this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
            unrefTimer(this.sweeper);
        }
    }

    /** The daemon stops: every secret is forgotten. */
    stop(): void {
        if (this.sweeper) clearInterval(this.sweeper);
        this.sweeper = null;
        this.kept.clear();
    }

    /** Forgets what wasn't used for a day. */
    sweep(): void {
        const before = this.now() - BLOCK_SECRET_KEEP_MS;
        for (const [ref, kept] of this.kept) if (kept.usedAt < before) this.kept.delete(ref);
    }

    /** One kept here that `as` may read, used now; a refusal otherwise, the same whether it's gone or never theirs. */
    private readable(ref: string, as: FileReader): Kept {
        const kept = BLOCK_FILE_REF.test(ref) ? this.kept.get(ref) : undefined;
        if (!kept || (as !== null && !kept.readers.has(as))) throw gone();
        kept.usedAt = this.now();
        return kept;
    }

    private add(value: string, as: FileReader): string {
        const ref = crypto.randomBytes(16).toString("hex");
        this.kept.set(ref, { value, readers: new Set(as === null ? [] : [as]), usedAt: this.now() });
        return ref;
    }

    // ── what panels give and read ──

    /** Keeps a secret's text; the handle to it, for its giver. */
    keep(value: string, as: FileReader): BlockSecret {
        if (!value) throw new Refusal("A secret needs its text", ErrorCode.INVALID_PARAMS);
        if (value.length > MAX_SECRET_LENGTH) throw new Refusal(`A secret is at most ${MAX_SECRET_LENGTH} characters`, ErrorCode.INVALID_PARAMS);
        return { secret: this.add(value, as), computer: this.ownId() };
    }

    /** The text of a secret `as` may read. */
    read(secret: BlockSecret, as: FileReader): string {
        if (secret.computer !== this.ownId()) throw new Refusal("That secret is kept by another computer. Hand it to a block there", ErrorCode.NOT_FOUND);
        return this.readable(secret.secret, as).value;
    }

    /** Lets go of secrets: whoever may read one may forget it. Another computer's are let go of there, for `as`. How many went. */
    async release(secrets: readonly BlockSecret[], as: FileReader): Promise<number> {
        if (secrets.length > MAX_BLOCK_SECRET_RELEASE) throw new Refusal(`One release names at most ${MAX_BLOCK_SECRET_RELEASE} secrets`, ErrorCode.INVALID_PARAMS);
        let released = 0;
        const elsewhere = new Map<string, BlockSecret[]>();
        for (const secret of secrets) {
            if (secret.computer !== this.ownId()) {
                elsewhere.set(secret.computer, [...(elsewhere.get(secret.computer) ?? []), secret]);
                continue;
            }
            const kept = this.kept.get(secret.secret);
            if (!kept || (as !== null && !kept.readers.has(as))) continue;
            this.kept.delete(secret.secret);
            released++;
        }
        const there = await Promise.all(
            [...elsewhere].map(async ([computer, theirs]) => {
                if (!this.peers) throw new Refusal("Secrets kept by another computer can't be let go of: this one has none paired", ErrorCode.NOT_FOUND);
                const { answer } = await this.peers.askComputer(computer, "blocks:secret-release", { secrets: theirs, ...(as === null ? {} : { as }) });
                return (answer as { released: number }).released;
            }),
        );
        return released + there.reduce((sum, n) => sum + n, 0);
    }

    /** A secret's text, for another computer's daemon bringing it to `panelId` there, which must be able to read it. */
    lend(ref: string, panelId: FileReader): { value: string } {
        return { value: this.readable(ref, panelId).value };
    }

    // ── block calls ──

    /**
     * The request of a call `caller` makes to `callee`, with its secrets given
     * to `callee`: one kept by another computer is brought here first. What
     * was brought is forgotten by `settle`, once the call ends.
     */
    async handOn(request: unknown, caller: FileReader, callee: string, signal?: AbortSignal): Promise<{ request: unknown; brought: string[] }> {
        const secrets = blockSecretsIn(request);
        if (secrets.length === 0) return { request, brought: [] };
        const brought: string[] = [];
        const swap = new Map<string, BlockSecret>();
        try {
            for (const secret of secrets) {
                if (swap.has(secret.secret)) continue;
                if (secret.computer === this.ownId()) {
                    this.readable(secret.secret, caller).readers.add(callee);
                    continue;
                }
                const here = await this.bring(secret, caller, signal);
                brought.push(here.secret);
                this.kept.get(here.secret)!.readers.add(callee);
                swap.set(secret.secret, here);
            }
        } catch (err) {
            for (const ref of brought) this.kept.delete(ref);
            throw err;
        }
        return { request: swap.size ? replaceSecrets(request, swap) : request, brought };
    }

    /** The answer `callee` gave `caller`: its secrets are given to the caller, and what was brought for the call goes unless the answer holds it. */
    settle(brought: readonly string[], answer: unknown, callee: string, caller: FileReader): void {
        const answered = new Set<string>();
        for (const secret of blockSecretsIn(answer)) {
            if (secret.computer !== this.ownId()) continue;
            const kept = this.kept.get(secret.secret);
            if (!kept || !kept.readers.has(callee)) continue;
            answered.add(secret.secret);
            kept.usedAt = this.now();
            if (caller !== null) kept.readers.add(caller);
        }
        for (const ref of brought) if (!answered.has(ref)) this.kept.delete(ref);
    }

    /** A secret another computer keeps, brought here for a call; `caller` must be able to read it there. */
    private async bring(secret: BlockSecret, caller: FileReader, signal?: AbortSignal): Promise<BlockSecret> {
        signal?.throwIfAborted();
        if (!this.peers) throw new Refusal("A secret is kept by another computer, and this one has none paired", ErrorCode.NOT_FOUND);
        let value: string;
        try {
            const { answer } = await this.peers.askComputer(secret.computer, "blocks:secret-lend", { secret: secret.secret, panelId: caller });
            value = (answer as { value: string }).value;
        } catch (err) {
            if (err instanceof PeerRefusal || err instanceof Refusal) throw new Refusal(`A secret: ${err.message}`, ErrorCode.NOT_FOUND);
            throw new Refusal("A secret is kept by a computer that can't be reached. Make sure it's on and connected", ErrorCode.UNAVAILABLE);
        }
        signal?.throwIfAborted();
        return { secret: this.add(value, caller), computer: this.ownId() };
    }
}

/** A value with each secret named in `swap` in its place. */
function replaceSecrets(value: unknown, swap: Map<string, BlockSecret>): unknown {
    if (!value || typeof value !== "object") return value;
    if (isBlockSecret(value)) return swap.get(value.secret) ?? value;
    if (Array.isArray(value)) return value.map((v) => replaceSecrets(v, swap));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceSecrets(v, swap)]));
}

const stores = new WeakMap<object, BlockSecrets>();

/** The one store of a daemon, by its engine. */
export function blockSecretsFor(engine: object, make?: () => BlockSecrets): BlockSecrets {
    let store = stores.get(engine);
    if (!store) {
        if (!make) throw new Error("The block secrets aren't open yet");
        store = make();
        stores.set(engine, store);
    }
    return store;
}
