// A bot's commands: made and removed the one way, from the Commands tab or
// a Blocks flow alike. Each is saved, gets its Blocks event, and is set on
// the bot's platform.
import { t } from "./lang";
import { randomUUID } from "node:crypto";
import { commandEventId } from "./blocks/events";
import { PLATFORM_INFO } from "./platforms";
import {
    GLOBAL_SCOPE,
    MAX_COMMANDS_PER_SCOPE,
    MAX_COMMAND_OPTIONS,
    SNOWFLAKE_PATTERN,
    describeCommandProblem,
    describeCommandOptionProblem,
    normalizeCommandName,
    type SlashCommandDefinition,
    type SlashCommandOption,
    type CommandOptionType,
    type CommandMutationResult,
} from "./types";
import { publish, requireReadable, type BotEntry } from "./registry";
import { changing, readToken, saveBots } from "./persistence";
import { errorMessage } from "@mileniumhq/paperapi";

/**
 * The one way a bot's commands change: `change` makes the new list from the
 * saved one (throwing when it can't), then it's saved, handed to the session,
 * and announced with the bot, so every window's Commands tab shows it.
 */
function setCommands(entry: BotEntry, change: (commands: SlashCommandDefinition[]) => SlashCommandDefinition[]): Promise<SlashCommandDefinition[]> {
    return changing.run(async () => {
        const before = entry.stored.commands;
        const commands = change(before);
        entry.stored = { ...entry.stored, commands };
        try {
            await saveBots();
        } catch (err) {
            entry.stored = { ...entry.stored, commands: before };
            throw err;
        }
        entry.session.commands = commands;
        publish();
        return commands;
    });
}

// one Blocks event per command: registering is part of creating the
// command, so a command whose event is missing is reported, never
// quietly half-created
async function registerCommandTrigger(entry: BotEntry, command: SlashCommandDefinition): Promise<string | null> {
    try {
        if (!entry.blocks) throw new Error(entry.blocksError ?? t("commandsService.noProject"));
        await entry.blocks.register(() => ({ events: [entry.session.commandEvent(command)] }));
        return null;
    } catch (err) {
        console.error(`[BotCreator] registering the Blocks event for /${command.name} failed:`, err);
        return t("commandsService.triggerNotRegistered", { name: command.name, error: errorMessage(err) });
    }
}

async function unregisterCommandTrigger(entry: BotEntry, command: SlashCommandDefinition): Promise<string | null> {
    try {
        if (entry.blocks) await entry.blocks.unregister("event", commandEventId(command));
        return null;
    } catch (err) {
        console.error(`[BotCreator] removing the Blocks event for /${command.name} failed:`, err);
        return t("commandsService.triggerNotRemoved", { name: command.name, error: errorMessage(err) });
    }
}

function parseCommandOptions(raw: unknown): SlashCommandOption[] {
    const list = Array.isArray(raw) ? raw : [];
    if (list.length > MAX_COMMAND_OPTIONS) {
        throw new Error(t("commandsService.tooManyParameters", { max: MAX_COMMAND_OPTIONS }));
    }
    const candidates = list.map((option: any) => ({
        id: typeof option?.id === "string" && option.id ? option.id : randomUUID(),
        name: typeof option?.name === "string" ? normalizeCommandName(option.name) : "",
        description: typeof option?.description === "string" ? option.description.trim() : "",
        type: typeof option?.type === "string" ? option.type : "",
        required: Boolean(option?.required),
    }));
    for (let index = 0; index < candidates.length; index++) {
        const problem = describeCommandOptionProblem(candidates[index], candidates, index);
        if (problem) throw new Error(t("commandsService.parameterProblem", { number: index + 1, problem }));
    }
    return candidates.map((candidate) => ({ ...candidate, type: candidate.type as CommandOptionType }));
}

/** Stores a command, registers its event in the bot's project, and tells its platform. */
export async function createCommand(entry: BotEntry, input: any): Promise<CommandMutationResult> {
    requireReadable();
    const { platform } = entry.stored;
    const name = typeof input?.name === "string" ? normalizeCommandName(input.name) : "";
    const description = typeof input?.description === "string" ? input.description.trim() : "";
    const scope = typeof input?.scope === "string" && input.scope.trim() ? input.scope.trim() : GLOBAL_SCOPE;
    const userInstall = Boolean(input?.userInstall);
    const problem = describeCommandProblem({ name, description }, platform);
    if (problem) throw new Error(problem);
    if (platform !== "discord" && (scope !== GLOBAL_SCOPE || userInstall || (Array.isArray(input?.options) && input.options.length > 0))) {
        throw new Error(t("commandsService.noServerFeatures", { platform: PLATFORM_INFO[platform].name }));
    }
    if (scope !== GLOBAL_SCOPE && !SNOWFLAKE_PATTERN.test(scope)) {
        throw new Error(t("commandsService.unknownScope", { scope }));
    }
    if (userInstall && scope !== GLOBAL_SCOPE) {
        throw new Error(t("commandsService.userAppGlobalOnly"));
    }
    const options = parseCommandOptions(input?.options);

    const definition: SlashCommandDefinition = { id: randomUUID(), name, description, scope, options, userInstall };
    await setCommands(entry, (commands) => {
        if (commands.some((c) => c.scope === scope && c.name === name)) {
            throw new Error(t("commandsService.alreadyExists", { name }));
        }
        if (commands.filter((c) => c.scope === scope).length >= MAX_COMMANDS_PER_SCOPE) {
            throw new Error(platform === "discord" ? t("commandsService.limitDiscord", { platform: PLATFORM_INFO[platform].name, max: MAX_COMMANDS_PER_SCOPE }) : t("commandsService.limit", { platform: PLATFORM_INFO[platform].name, max: MAX_COMMANDS_PER_SCOPE }));
        }
        return [...commands, definition];
    });
    const triggerError = await registerCommandTrigger(entry, definition);
    const sync = await entry.session.syncCommands();
    return { command: definition, ...sync, triggerError };
}

/** Removes a stored command, its event, and its definition on the platform. */
export async function deleteCommand(entry: BotEntry, rawId: unknown): Promise<CommandMutationResult> {
    requireReadable();
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) throw new Error(t("commandsService.idRequired"));
    let target!: SlashCommandDefinition;
    const next = await setCommands(entry, (commands) => {
        const found = commands.find((c) => c.id === id);
        if (!found) throw new Error(t("commandsService.notStored", { id }));
        target = found;
        return commands.filter((c) => c !== found);
    });
    // a scope with no commands left cannot be inferred from the list, so it
    // is explicitly cleared on the platform
    const emptied = !next.some((c) => c.scope === target.scope);
    const triggerError = await unregisterCommandTrigger(entry, target);
    if (!emptied || entry.session.connected()) {
        return { command: target, ...(await entry.session.syncCommands(emptied ? [target.scope] : [])), triggerError };
    }
    // a bot that is off syncs only the scopes it still has commands in when
    // it next logs in, so an emptied one is cleared now with its token, as
    // deleting the bot does
    let syncError: string | null = null;
    try {
        const token = await readToken(entry.stored.id);
        if (!token) throw new Error(t("commandsService.noToken"));
        await entry.session.clearCommands(token, [target.scope]);
    } catch (err) {
        syncError = t("commandsService.staysOn", { error: errorMessage(err), name: target.name, platform: PLATFORM_INFO[entry.stored.platform].name });
    }
    return { command: target, registered: false, syncError, triggerError };
}
