import type { Server, Settings } from "./server";
import { errorMessage } from "./api";
import { sanitizeFileName, listDirectory } from "./filesystem";
import {
    buildWorldInfos,
    collectWorldDirs,
    getWorldDirsToDelete,
    planWorldActivation,
    WORLD_NAME_PATTERN,
    assertShellSafeLevelName,
    type WorldInfo,
} from "../core/worlds";
import { parseProperties, extractLevelName } from "../core/properties";
import { PANEL_ID } from "./types";
import { writeServerProperties } from "./serverProperties";
import { makeTrashRemoveDeps } from "./trashDeps";
import { trashRemovePathsWith } from "./trash";

export { WORLD_NAME_PATTERN };
export type { WorldInfo };

// Created-but-never-started worlds have no directory yet, so disk listing
// cannot find them. They used to be remembered only as the active
// level-name, which meant switching away dropped them from the UI. Persist
// their names until they generate (or are deleted) so a created world does
// not vanish on switch.
const MAX_PENDING_WORLDS = 100;

// A missing config reads as null (no created worlds yet). An unreadable
// one throws: listing it as "no created worlds" would hide them, and
// writing over it would replace the whole panel config (software,
// version, …) with just this list.
function pendingWorldsOf(settings: Settings): string[] {
    const list = settings.pendingWorlds;
    if (!Array.isArray(list)) return [];
    return list.filter(
        (name): name is string =>
            typeof name === "string" && WORLD_NAME_PATTERN.test(name),
    );
}

// against the latest saved list: another window's change meanwhile is kept
async function changePendingWorlds(ctx: Server, change: (names: string[]) => string[]): Promise<void> {
    await ctx.updateSettings((current) => ({ ...current, pendingWorlds: change(pendingWorldsOf(current)).slice(0, MAX_PENDING_WORLDS) }));
}

export async function listWorldDirs(ctx: Server): Promise<string[]> {
    const entries = await listDirectory(ctx, "");
    return collectWorldDirs({
        entries,
        sanitize: sanitizeFileName,
        exists: (path) => ctx.files.exists(path, PANEL_ID),
    });
}

export async function deleteActiveWorldDirs(
    ctx: Server,
    levelName: string,
): Promise<void> {
    // enforce offline here, at the owner, not only in the action that calls it
    assertServerOffline(ctx);
    // <level>, <level>_nether and <level>_the_end, trashed, never deleted
    await trashRemovePathsWith(makeTrashRemoveDeps(ctx), getWorldDirsToDelete(levelName));
    const kept = (names: string[]) => names.filter((n) => n.toLowerCase() !== levelName.toLowerCase());
    const pending = pendingWorldsOf(ctx.settings);
    if (kept(pending).length !== pending.length) await changePendingWorlds(ctx, kept);
}

// world mutations are offline-only: the server holds open handles on the
// active world's region files and regenerates missing dirs on boot, so a
// switch or delete issued while running either silently no-ops or eats
// the fresh generation. The boundary is here, not the component — the UI
// disables the buttons too, but a forged bridge call still refuses.
export function assertServerOffline(ctx: Server): void {
    if (ctx.state.serverStatus !== "offline") {
        throw new Error("Stop the server before managing worlds");
    }
}

// rich listing for the manager: every on-disk world with its active flag
// and which dimensions have generated data. Dimension presence is a
// level.dat check per dimension — a world whose nether was never entered
// honestly reports "not generated" instead of pretending.
export async function listWorlds(ctx: Server): Promise<WorldInfo[]> {
    const [generated, active] = await Promise.all([listWorldDirs(ctx), resolveLevelName(ctx)]);
    const pending = pendingWorldsOf(ctx.settings);
    // prune names that have since generated, keeping the pending list bounded
    const generatedKeys = new Set(generated.map((name) => name.toLowerCase()));
    const notGenerated = (names: string[]) => names.filter((name) => !generatedKeys.has(name.toLowerCase()));
    const pendingOnly = notGenerated(pending);
    // awaited: a failed write is a config Paperboard couldn't save, and the
    // listing must say so instead of looking fine until the next read
    if (pendingOnly.length !== pending.length) {
        try {
            await changePendingWorlds(ctx, notGenerated);
        } catch (err) {
            const reason = errorMessage(err);
            throw new Error(`Couldn't save the list of created worlds: ${reason}`);
        }
    }
    // every generated directory and every not-yet-generated created world;
    // the level-name only marks which of them is active
    const infos = buildWorldInfos(
        [
            ...generated.map((name) => ({ name, generated: true })),
            ...pendingOnly.map((name) => ({ name, generated: false })),
        ],
        active,
    );
    await Promise.all(
        infos
            .filter((info) => info.generated)
            .map(async (info) => {
                const [nether, end] = await Promise.all([
                    ctx.files.exists(`${info.name}_nether/level.dat`, PANEL_ID),
                    ctx.files.exists(`${info.name}_the_end/level.dat`, PANEL_ID),
                ]);
                info.hasNether = nether;
                info.hasEnd = end;
            }),
    );
    return infos;
}

export interface SetActiveWorldResult {
    activated: string;
    created: boolean;
}

// makes `levelName` the boot target: an existing directory switches,
// a fresh name generates on next start (with the given seed when set).
// seed on an existing world is refused — level-seed only applies to
// generation, silently writing it would lie about what it does.
// createOnly refuses an existing name outright: the New World flow must
// never degrade into a silent switch when its listing was stale.
export async function setActiveWorld(
    ctx: Server,
    levelName: string,
    seed?: string,
    createOnly = false,
): Promise<SetActiveWorldResult> {
    assertServerOffline(ctx);
    const [existing, active] = await Promise.all([listWorldDirs(ctx), resolveLevelName(ctx)]);
    const plan = planWorldActivation(levelName, existing, active);
    if (plan.kind === "noop-active") {
        if (createOnly) {
            throw new Error(`A world named "${plan.name}" already exists`);
        }
        return { activated: plan.name, created: false };
    }
    const cleanSeed = String(seed ?? "").trim();
    if (plan.kind === "switch") {
        if (createOnly) {
            throw new Error(`A world named "${plan.name}" already exists`);
        }
        if (cleanSeed) {
            throw new Error(`"${plan.name}" already exists — a seed only applies to a new world`);
        }
    }
    if (cleanSeed && /[\r\n]/.test(cleanSeed)) {
        throw new Error("Refusing multi-line seed");
    }

    // an unreadable file fails the switch: writing "fresh" over it would
    // drop every other setting the server had
    await writeServerProperties(ctx, { "level-name": plan.name, ...(plan.kind === "create" ? { "level-seed": cleanSeed } : {}) });
    if (plan.kind === "create") {
        await changePendingWorlds(ctx, (pending) =>
            pending.some((n) => n.toLowerCase() === plan.name.toLowerCase()) ? pending : [...pending, plan.name]);
    }
    return { activated: plan.name, created: plan.kind === "create" };
}

// the server's actual level-name from server.properties — the Worlds tab
// lets the user rename it, so deletes must follow the file, not a
// hardcoded "world". Missing file means a fresh server ("world"). An
// unreadable file throws: guessing "world" would point a reset, a player
// delete or an export at a world the server isn't using. A present but
// shell-unsafe name refuses loudly instead of deleting the wrong directory.
export async function resolveLevelName(ctx: Server): Promise<string> {
    let content: string | null;
    try {
        content = await ctx.files.read("server.properties", PANEL_ID);
    } catch (err) {
        const reason = errorMessage(err);
        throw new Error(`Couldn't read server.properties to find the active world: ${reason}`);
    }
    if (!content) return "world";
    const raw = extractLevelName(parseProperties(content));
    if (!raw) return "world";
    return assertShellSafeLevelName(raw);
}
