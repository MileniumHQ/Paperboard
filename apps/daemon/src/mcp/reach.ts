// Where the MCP finds and runs blocks: this computer's registry, in this
// process, or a paired computer's daemon, over the pairing. A computer that
// is off is refused at once and nothing is queued for it: an agent hears so
// and decides what to do.
import type { BlockInfo, BlockProjectInfo } from "@mileniumhq/paperapi/blocks";
import type { BlockSecret } from "@mileniumhq/paperapi/blocksSchema";
import { errorMessage } from "@mileniumhq/paperapi/errors";
import type { PaperCraneEngine } from "../engine/index";
import { PeerUnreachable } from "../peers/askPeer";
import type { Peers } from "../peers/peers";
import { blocksRegistry } from "../server/actions";
import { blockSecretsFor } from "../server/blockSecrets";
import { callBlock, listedBlocks } from "../rpc/blocks";

export interface Computer {
    id: string;
    name: string;
    isThis: boolean;
}

/** One computer's blocks. */
export interface Reach {
    computer: Computer;
    list(): Promise<BlockInfo[]>;
    projects(): Promise<BlockProjectInfo[]>;
    /** calls a block as a host credential does; stops when `signal` aborts */
    call(panelId: string, entry: string, request: unknown, signal: AbortSignal): Promise<unknown>;
    /** keeps text as a secret on this computer, for a block's secret input */
    keepSecret(text: string): Promise<BlockSecret>;
    releaseSecrets(secrets: BlockSecret[]): Promise<void>;
}

export interface Computers {
    /** this computer first */
    list(): Computer[];
    /** a paired computer known to be off right now */
    isDown(id: string): boolean;
    reach(computer: Computer): Reach;
}

export function daemonComputers(engine: PaperCraneEngine, peers: Peers): Computers {
    return {
        list: () => peers.computers().map(({ id, name, isThis }) => ({ id, name, isThis })),
        isDown: (id) => peers.isDown(id),
        reach: (computer) => (computer.isThis ? hereReach(engine, peers, computer) : pairedReach(peers, computer)),
    };
}

/**
 * The same computers narrowed to this one: a Cloud MCP grant names one
 * computer, so the tools it drives can't list or reach any other.
 */
export function thisComputerOnly(computers: Computers): Computers {
    return {
        list: () => computers.list().filter((c) => c.isThis),
        isDown: (id) => computers.isDown(id),
        reach: (computer) => {
            if (!computer.isThis) throw new Error(`${computer.name} isn't this computer, and this connection reaches only this one.`);
            return computers.reach(computer);
        },
    };
}

function hereReach(engine: PaperCraneEngine, peers: Peers, computer: Computer): Reach {
    const secrets = blockSecretsFor(engine);
    return {
        computer,
        list: async () => listedBlocks(),
        projects: async () => blocksRegistry.listProjects(),
        call: (panelId, entry, request, signal) => callBlock(engine, peers, panelId, entry, request, { caller: null, ws: null, signal }),
        keepSecret: async (text) => secrets.keep(text, null),
        releaseSecrets: async (kept) => {
            await secrets.release(kept, null);
        },
    };
}

function pairedReach(peers: Peers, computer: Computer): Reach {
    const ask = async (action: string, params: Record<string, unknown>, options?: { waitMs: null; signal: AbortSignal }) => {
        // known to be off: said now, not after a dial that times out
        if (peers.isDown(computer.id)) throw offline(computer);
        try {
            return (await peers.askComputer(computer.id, action, params, options)).answer;
        } catch (err) {
            if (err instanceof PeerUnreachable) throw offline(computer, err.message);
            throw err;
        }
    };
    return {
        computer,
        list: async () => ((await ask("blocks:list", {})) as { entries: BlockInfo[] }).entries,
        projects: async () => ((await ask("blocks:projects", {})) as { projects: BlockProjectInfo[] }).projects,
        call: async (panelId, entry, request, signal) => ((await ask("blocks:call", { panelId, entry, request }, { waitMs: null, signal })) as { result: unknown }).result,
        keepSecret: async (value) => (await ask("blocks:secret-keep", { value })) as BlockSecret,
        releaseSecrets: async (kept) => {
            await ask("blocks:secret-release", { secrets: kept });
        },
    };
}

/** A computer that can't be reached: nothing ran there, and nothing waits to. */
export function offline(computer: Computer, why?: string): Error {
    return new Error(`${computer.name} is off or can't be reached${why ? ` (${why})` : ""}. Nothing ran there, and nothing is queued for it.`);
}

/** A failure as the agent reads it. */
export const failure = (err: unknown) => errorMessage(err) || String(err);
