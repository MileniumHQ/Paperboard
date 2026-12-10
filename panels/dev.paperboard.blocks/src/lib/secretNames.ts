// The vault names Secret blocks keep their secrets under, and which a
// project's flows name: what a save keeps in Blocks' vault.
import { BUILTIN } from "./names";

/** What a Secret block's vault name starts with: the cleanup on save only forgets these. */
export const SECRET_NAME_PREFIX = "secret.";

/** A new vault name, so a secret replaced never changes one a copied block still names. */
export function newSecretName(): string {
    return `${SECRET_NAME_PREFIX}${crypto.randomUUID()}`;
}

/** Every vault name a project's saved workspace names, in its Secret blocks, shadows too. */
export function secretNamesIn(saved: unknown, into = new Set<string>(), depth = 0): Set<string> {
    if (depth > 256 || !saved || typeof saved !== "object") return into;
    if (Array.isArray(saved)) {
        for (const item of saved) secretNamesIn(item, into, depth + 1);
        return into;
    }
    const block = saved as { type?: unknown; fields?: { SECRET?: unknown } };
    if (block.type === BUILTIN.secret && typeof block.fields?.SECRET === "string" && block.fields.SECRET) into.add(block.fields.SECRET);
    for (const value of Object.values(saved)) secretNamesIn(value, into, depth + 1);
    return into;
}
