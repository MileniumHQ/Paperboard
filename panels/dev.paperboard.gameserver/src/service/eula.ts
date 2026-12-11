// The agreement a game's maker requires before its server runs (GameEula),
// read from and written to the file the game keeps it in. A start is refused
// until it is agreed to, so the server never launches only to quit on it.
import type { BlockSet, BlockTypeDefinition } from "@mileniumhq/paperapi";
import type { Server } from "./server";
import type { GameEula } from "../games/types";
import { PANEL_ID } from "./contract";

/** The agreement as a page and a block show it. */
export interface EulaView {
    name: string;
    holder: string;
    url: string;
    accepted: boolean;
}

function eulaOf(ctx: Server): GameEula | null {
    return ctx.definition.eula ?? null;
}

async function isAccepted(ctx: Server, eula: GameEula): Promise<boolean> {
    return eula.accepted(await ctx.files.read(eula.file, PANEL_ID));
}

/** The server's agreement and whether it is agreed to; null for a game that asks for none. */
export async function readEula(ctx: Server): Promise<EulaView | null> {
    const eula = eulaOf(ctx);
    if (!eula) return null;
    return { name: eula.name, holder: eula.holder, url: eula.url, accepted: await isAccepted(ctx, eula) };
}

/** Agrees to the server's agreement, in the game's own file. */
export async function acceptEula(ctx: Server): Promise<void> {
    const eula = eulaOf(ctx);
    if (!eula) throw new Error(`A ${ctx.definition.name} server has no agreement to accept`);
    // an install or a restore puts the server's files in place, and would put back the old answer
    if (ctx.game.isMutating()) throw new Error("A server install is running; accept the agreement once it finishes");
    if (ctx.backupHold === "restore") throw new Error("A backup is being restored; accept the agreement once it is in place");
    const text = await ctx.files.read(eula.file, PANEL_ID);
    if (eula.accepted(text)) return;
    await ctx.files.write(eula.file, eula.accept(text), PANEL_ID);
}

const ACCEPT_BLOCK_NAME = "Accept the EULA";

/**
 * Refuses a start until the server's agreement is agreed to. A start from
 * Blocks says which block agrees to it; any other says where the panel does.
 */
export async function assertEulaAccepted(ctx: Server, from: "panel" | "blocks" = "panel"): Promise<void> {
    const eula = eulaOf(ctx);
    if (!eula || (await isAccepted(ctx, eula))) return;
    throw new Error(from === "blocks"
        ? `${ctx.name} can't start until the ${eula.name} is accepted: run its "${ACCEPT_BLOCK_NAME}" block first`
        : `${ctx.name} can't start until the ${eula.name} is accepted: press Start on its Overview to read and accept it`);
}

export const EULA_TYPE: BlockTypeDefinition = {
    id: "eula",
    name: "EULA",
    icon: "gavel",
    description: "The agreement a game's maker requires before its server runs",
    base: "object",
    fields: {
        name: { type: "text", name: "Name" },
        holder: { type: "text", name: "Holder", description: "Who it is with" },
        address: { type: "text", name: "Address", description: "Where its text is" },
        accepted: { type: "boolean", name: "Is Accepted" },
    },
};

/** The agreement's blocks, for a game that has one. */
export function eulaBlocks(ctx: Server): BlockSet {
    const eula = eulaOf(ctx);
    if (!eula) return {};
    return {
        values: [
            {
                id: "eula",
                name: "EULA",
                category: "Server",
                icon: "gavel",
                description: `The ${eula.name}, and whether it is accepted; the server starts only once it is`,
                type: "eula",
                read: async () => ({ name: eula.name, holder: eula.holder, address: eula.url, accepted: await isAccepted(ctx, eula) }),
            },
        ],
        commands: [
            {
                id: "accept-eula",
                name: ACCEPT_BLOCK_NAME,
                category: "Server",
                icon: "gavel",
                description: `Agrees to the ${eula.name} (${eula.url}) for this server. Running it is agreeing to ${eula.holder}'s terms`,
                run: () => acceptEula(ctx),
            },
        ],
    };
}
