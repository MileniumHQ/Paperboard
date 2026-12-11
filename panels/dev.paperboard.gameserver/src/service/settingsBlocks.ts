// The blocks every game shares for its options and its files. Each runs the
// call the Options and Files tabs run, so a block is checked exactly
// as an edit there is: the game's own rules, a busy server, a file the game
// keeps to itself.
import type { Server } from "./server";
import type { BlockSet } from "@mileniumhq/paperapi";
import { runGameCall } from "./blocks";
import { livePortDeps } from "./portDeps";
import type { GameOption } from "../games/types";
import { t } from "../lang";

/**
 * Refuses a change of the port players join on to a number that's taken now:
 * by Paperboard, another claim or another program. Saved, it would only move
 * at the next start. The ports it runs on are its own: a number among them,
 * or an unchanged one, says nothing new (the start checks them again).
 */
export async function checkJoinPort(ctx: Server, patch: unknown): Promise<void> {
    if (typeof patch !== "object" || patch === null) return;
    const features = ctx.definition.describe({ software: ctx.state.serverSoftware, version: ctx.state.serverVersion, settings: ctx.state.gameSettings });
    const option = features.options.find((o) => o.kind === "number" && o.joinPort && Object.hasOwn(patch, o.id));
    if (!option) return;
    const port: unknown = Reflect.get(patch, option.id);
    // the game's own check says what the option takes
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return;
    for await (const spec of ctx.game.ports(livePortDeps(ctx))) {
        const count = spec.count ?? 1;
        const running = ctx.runPorts.get(spec.name);
        if (port === spec.preferred || (running !== undefined && port < running + count && running < port + count)) return;
        const problem = await ctx.ports.check({ name: spec.name, label: spec.label, protocol: spec.protocol, port, ...(count > 1 ? { count } : {}) });
        if (problem) throw new Error(problem);
        return;
    }
}

/** The options a block can read and set: every one the Options tab edits, its secrets left out. */
function editableOptions(ctx: Server): GameOption[] {
    const features = ctx.definition.describe({ software: ctx.state.serverSoftware, version: ctx.state.serverVersion, settings: ctx.state.gameSettings });
    return features.options.filter((option) => option.kind !== "secret");
}

function optionNamed(ctx: Server, id: string): GameOption {
    const option = editableOptions(ctx).find((o) => o.id === id);
    if (!option) throw new Error(t("blocks.settings.errors.noOption", { game: ctx.definition.name, option: id }));
    return option;
}

/**
 * What a block was given, as the option's own kind: a Text block's "true"
 * for a switch, "20" for a number. Anything else goes to the game's check
 * as it came, which says what the option takes.
 */
export function optionValue(option: GameOption, value: unknown): unknown {
    switch (option.kind) {
        case "boolean":
            return value === "true" ? true : value === "false" ? false : value;
        case "number":
        case "slider":
            return typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
        case "select":
        case "text":
            return typeof value === "number" || typeof value === "boolean" ? String(value) : value;
        case "secret":
            throw new Error(`${option.label} is a secret, which blocks don't set`);
    }
}

export function settingsBlocks(ctx: Server): BlockSet {
    const option = {
        type: "text",
        name: t("blocks.settings.option"),
        choices: () => editableOptions(ctx).map((o) => ({ label: o.label, value: o.id })),
    } as const;
    const file = { type: "text", name: t("blocks.settings.filePath") } as const;
    return {
        values: [
            {
                id: "option",
                name: t("blocks.settings.optionValue.name"),
                category: t("blocks.categories.options"),
                icon: "tune",
                description: t("blocks.settings.optionValue.description"),
                text: t("blocks.settings.optionValue.text"),
                inputs: { option },
                type: "any",
                read: async ({ option: id }: { option: string }) => {
                    const checked = optionNamed(ctx, id);
                    const values = await runGameCall(ctx, "readGameOptions", undefined);
                    if (!Object.hasOwn(values, checked.id)) throw new Error(t("blocks.settings.errors.noValue", { option: checked.label }));
                    return values[checked.id];
                },
            },
            {
                id: "files",
                name: t("blocks.settings.files.name"),
                category: t("blocks.categories.files"),
                icon: "folder",
                description: t("blocks.settings.files.description"),
                text: t("blocks.settings.files.text"),
                inputs: { folder: { type: "text", name: t("blocks.settings.files.folder"), optional: true } },
                type: "list<text>",
                read: async ({ folder }: { folder?: string }) => {
                    const listing = await runGameCall(ctx, "listServerFiles", {
                        path: folder ?? "",
                    });
                    return listing.entries.map((entry) => (entry.kind === "folder" ? `${entry.path}/` : entry.path));
                },
            },
            {
                id: "file-text",
                name: t("blocks.settings.fileText.name"),
                category: t("blocks.categories.files"),
                icon: "draft",
                description: t("blocks.settings.fileText.description"),
                text: t("blocks.settings.fileText.text"),
                inputs: { file },
                type: "text",
                read: async ({ file: path }: { file: string }) => {
                    const content = await runGameCall(ctx, "readServerFile", { path });
                    if (content.kind === "unavailable") throw new Error(content.reason ?? t("blocks.settings.errors.notReadable", { path }));
                    if (content.kind !== "text" || content.text === undefined) throw new Error(t("blocks.settings.errors.notTextFile", { path }));
                    return content.text;
                },
            },
        ],
        commands: [
            {
                id: "set-option",
                name: t("blocks.settings.set.name"),
                category: t("blocks.categories.options"),
                icon: "tune",
                description: t("blocks.settings.set.description"),
                text: t("blocks.settings.set.text"),
                inputs: { option, value: { type: "any", name: t("blocks.settings.set.value") } },
                run: async ({ option: id, value }: { option: string; value: unknown }) => {
                    const checked = optionNamed(ctx, id);
                    const patch = { [checked.id]: optionValue(checked, value) };
                    await checkJoinPort(ctx, patch);
                    await runGameCall(ctx, "writeGameOptions", { patch });
                },
            },
            {
                id: "write-file",
                name: t("blocks.settings.write.name"),
                category: t("blocks.categories.files"),
                icon: "save",
                description: t("blocks.settings.write.description"),
                text: t("blocks.settings.write.text"),
                inputs: { text: { type: "text", name: t("blocks.settings.write.textInput") }, file },
                run: async ({ text, file: path }: { text: string; file: string }) => {
                    const content = await runGameCall(ctx, "readServerFile", { path });
                    if (content.kind === "unavailable") throw new Error(content.reason ?? t("blocks.settings.errors.notWritable", { path }));
                    if (content.kind !== "text" || !content.version) throw new Error(t("blocks.settings.errors.notTextFile", { path }));
                    await runGameCall(ctx, "writeServerFile", { path, text, version: content.version });
                },
            },
        ],
    };
}
