// The agreement a game's maker requires before its server runs (GameEula),
// read from and written to the file the game keeps it in. A start is refused
// until it is agreed to, so the server never launches only to quit on it.
import type { BlockSet, BlockTypeDefinition } from "@mileniumhq/paperapi";
import type { Server } from "./server";
import type { GameEula } from "../games/types";
import { PANEL_ID } from "./contract";
import { t } from "../lang";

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
    if (!eula) throw new Error(t("eula.errors.none", { game: ctx.definition.name }));
    // an install or a restore puts the server's files in place, and would put back the old answer
    if (ctx.game.isMutating()) throw new Error(t("eula.errors.installRunning"));
    if (ctx.backupHold === "restore") throw new Error(t("eula.errors.restoreRunning"));
    const text = await ctx.files.read(eula.file, PANEL_ID);
    if (eula.accepted(text)) return;
    await ctx.files.write(eula.file, eula.accept(text), PANEL_ID);
}

/**
 * Refuses a start until the server's agreement is agreed to. A start from
 * Blocks says which block agrees to it; any other says where the panel does.
 */
export async function assertEulaAccepted(ctx: Server, from: "panel" | "blocks" = "panel"): Promise<void> {
    const eula = eulaOf(ctx);
    if (!eula || (await isAccepted(ctx, eula))) return;
    throw new Error(from === "blocks"
        ? t("eula.errors.notAcceptedBlocks", { server: ctx.name, agreement: eula.name, block: t("eula.acceptBlockName") })
        : t("eula.errors.notAcceptedPanel", { server: ctx.name, agreement: eula.name }));
}

export function eulaType(): BlockTypeDefinition {
    return {
        id: "eula",
        name: t("eula.type.name"),
        icon: "gavel",
        description: t("eula.type.description"),
        base: "object",
        fields: {
            name: { type: "text", name: t("common.name") },
            holder: { type: "text", name: t("eula.type.holder"), description: t("eula.type.holderDescription") },
            address: { type: "text", name: t("eula.type.address"), description: t("eula.type.addressDescription") },
            accepted: { type: "boolean", name: t("eula.type.accepted") },
        },
    };
}

/** The agreement's blocks, for a game that has one. */
export function eulaBlocks(ctx: Server): BlockSet {
    const eula = eulaOf(ctx);
    if (!eula) return {};
    return {
        values: [
            {
                id: "eula",
                name: t("eula.type.name"),
                category: t("blocks.categories.server"),
                icon: "gavel",
                description: t("eula.value.description", { agreement: eula.name }),
                type: "eula",
                read: async () => ({ name: eula.name, holder: eula.holder, address: eula.url, accepted: await isAccepted(ctx, eula) }),
            },
        ],
        commands: [
            {
                id: "accept-eula",
                name: t("eula.acceptBlockName"),
                category: t("blocks.categories.server"),
                icon: "gavel",
                description: t("eula.accept.description", { agreement: eula.name, url: eula.url, holder: eula.holder }),
                run: () => acceptEula(ctx),
            },
        ],
    };
}
