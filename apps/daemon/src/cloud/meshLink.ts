// Keeps this computer's Cloud link what its mesh's is. Every paired computer
// holds the same "cloud" line (peers/cloudLine.ts), so signing in on one links
// them all at once, unlinking ends it for all of them, and a computer that
// pairs later or was off takes it as it hears the list. A computer is linked
// while the line lists it with its own token's hash; a linked one has Cloud
// list every computer of the mesh, and take off the ones removed from it, then
// writes what Cloud lists back into the line.
import { logger } from "../core/logger";
import { unrefTimer } from "../core/storage";
import type { CloudFacts, CloudLine } from "../peers/cloudLine";
import type { CloudTrustStore } from "./trustStore";

const CLOUD_TIMEOUT_MS = 20_000;
const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;

/** What the mesh link needs of the paired computers (Peers). */
export interface MeshPeers {
    ownId(): string;
    cloudLink(): CloudLine | null;
    setCloudLink(link: CloudLine): void;
    endCloudLink(): void;
    cloudComputers(): { present: Map<string, { name: string; cloud?: CloudFacts }>; removed: Set<string> };
}

export interface CloudMeshLinkOptions {
    trustStore: CloudTrustStore;
    peers: MeshPeers;
    /** this computer took a link, or a changed one: go online with it */
    onLinked(): void;
    /** this computer isn't linked anymore: go offline */
    onUnlinked(): void;
    fetchImpl?: typeof fetch;
}

export class CloudMeshLink {
    private running = false;
    private current: Promise<void> | null = null;
    private again = false;
    private refusal = false;
    private retry: ReturnType<typeof setTimeout> | null = null;
    private retryMs = RETRY_FIRST_MS;
    /** why the last pass failed, until one goes through */
    private failure: Error | null = null;
    /** computers Cloud wouldn't list in this mesh (another account holds them), by id, with the token hash it was asked for */
    private turnedDown = new Map<string, string>();
    private turnedDownFor = "";

    constructor(private readonly opts: CloudMeshLinkOptions) {}

    start(): void {
        this.running = true;
        void this.check();
    }

    stop(): void {
        this.running = false;
        if (this.retry) clearTimeout(this.retry);
        this.retry = null;
    }

    /** Brings this computer in line with the mesh's link; resolves once a pass that began after the call is done. */
    check(): Promise<void> {
        if (!this.running) return Promise.resolve();
        if (this.current) {
            this.again = true;
            return this.current;
        }
        this.current = this.loop().finally(() => {
            this.current = null;
        });
        return this.current;
    }

    /** Why the mesh link couldn't be followed last, or null. */
    lastFailure(): Error | null {
        return this.failure;
    }

    /** Cloud refused this computer's token: it no longer lists it. */
    refused(): void {
        this.refusal = true;
        void this.check();
    }

    private async loop(): Promise<void> {
        do {
            this.again = false;
            try {
                await this.pass();
                this.failure = null;
                this.retryMs = RETRY_FIRST_MS;
            } catch (err) {
                // quiet: no one to tell from the background; it's tried again soon, and the account shows the computer as offline meanwhile
                this.failure = err instanceof Error ? err : new Error(String(err));
                logger.warn("[CloudMeshLink] couldn't follow the mesh's Cloud link:", this.failure.message);
                this.retryLater();
            }
        } while (this.again && this.running);
    }

    private retryLater(): void {
        if (this.retry || !this.running) return;
        this.retry = setTimeout(() => {
            this.retry = null;
            void this.check();
        }, this.retryMs);
        unrefTimer(this.retry);
        this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
    }

    private async pass(): Promise<void> {
        const { trustStore, peers } = this.opts;
        const own = peers.ownId();
        if (this.refusal) {
            this.refusal = false;
            this.dropSelf(own);
        }
        const mesh = peers.cloudLink();
        if (!mesh || mesh.computers[own] !== trustStore.daemonTokenHash()) {
            if (trustStore.getLink()) {
                trustStore.clear();
                this.opts.onUnlinked();
            }
            return;
        }
        if (await trustStore.adopt(own, mesh)) this.opts.onLinked();
        await this.enroll(own, mesh);
    }

    // Cloud doesn't list this computer anymore: it goes offline, and the
    // mesh's link stops saying it does, so a linked peer lists it again. When
    // none is left, Cloud lists none of them: the mesh was unlinked.
    private dropSelf(own: string): void {
        const { trustStore, peers } = this.opts;
        if (trustStore.getLink()) {
            trustStore.clear();
            this.opts.onUnlinked();
        }
        const mesh = peers.cloudLink();
        if (!mesh || !(own in mesh.computers)) return;
        const computers = { ...mesh.computers };
        delete computers[own];
        if (Object.keys(computers).length === 0) peers.endCloudLink();
        else peers.setCloudLink({ ...mesh, computers });
    }

    /** Has Cloud list every computer of the mesh as its line says, and take off the ones removed from it. */
    private async enroll(own: string, mesh: CloudLine): Promise<void> {
        const link = this.opts.trustStore.getLink();
        if (!link) return;
        const meshKey = `${mesh.accountId}\n${mesh.cloudOrigin}\n${mesh.meshId}`;
        if (this.turnedDownFor !== meshKey) {
            this.turnedDown.clear();
            this.turnedDownFor = meshKey;
        }
        const { present, removed } = this.opts.peers.cloudComputers();
        const computers = [...present]
            .filter(([id, computer]) => id !== own && computer.cloud && mesh.computers[id] !== computer.cloud.daemonTokenHash
                && this.turnedDown.get(id) !== computer.cloud.daemonTokenHash)
            .map(([id, { name, cloud }]) => ({ computerId: id, name, ...cloud! }));
        const gone = Object.keys(mesh.computers).filter((id) => id !== own && removed.has(id) && !present.has(id));
        if (computers.length === 0 && gone.length === 0) return;

        const res = await (this.opts.fetchImpl ?? fetch)(`${link.cloudOrigin}/v1/meshes/${encodeURIComponent(mesh.meshId)}/computers`, {
            method: "POST",
            headers: { Authorization: `Bearer ${link.daemonToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ computers, removed: gone, pinnedPasskeyCount: mesh.passkeys.length }),
            signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS),
        });
        const text = await res.text();
        if (res.status === 401 && cloudError(text) === "invalid_daemon_token") {
            this.dropSelf(own);
            return;
        }
        if (!res.ok) throw new Error(`Cloud answered ${res.status}: ${text.slice(0, 300)}`);
        const listed = (JSON.parse(text) as { computers?: unknown }).computers;
        if (!isListing(listed)) throw new Error("Cloud's answer lists no computers");
        for (const computer of computers) {
            if (listed[computer.computerId] === computer.daemonTokenHash) continue;
            this.turnedDown.set(computer.computerId, computer.daemonTokenHash);
            logger.warn(`[CloudMeshLink] Cloud didn't list ${computer.name} in this mesh: another account has it`);
        }
        // the link changed meanwhile: what Cloud listed answers the old one, and the next pass asks again
        const now = this.opts.peers.cloudLink();
        if (!now || now.accountId !== mesh.accountId || now.cloudOrigin !== mesh.cloudOrigin || now.meshId !== mesh.meshId) return;
        this.opts.peers.setCloudLink({ ...now, computers: sorted(listed) });
    }
}

function isListing(value: unknown): value is Record<string, string> {
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((hash) => typeof hash === "string");
}

/** the same listing reads the same, whoever wrote it */
function sorted(computers: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(computers).sort(([a], [b]) => a.localeCompare(b)));
}

/** the error code in a Cloud error answer, if it is one */
function cloudError(body: string): string | undefined {
    try {
        const parsed = JSON.parse(body) as { error?: unknown };
        return typeof parsed.error === "string" ? parsed.error : undefined;
    } catch {
        // quiet: not Cloud's answer, so not a refusal of this computer
        return undefined;
    }
}
