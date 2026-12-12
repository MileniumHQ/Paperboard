import { createSignal, Show, For, Index } from "solid-js";
import {
    PaperFlex,
    PaperText,
    PaperQuote,
    PaperButton,
    PaperIcon,
    PaperBadge,
    PaperCard,
    PaperEmptyState,
    PaperError,
    PaperInput,
    PaperModal,
    PaperEffect,
    PaperPageHeader,
    PaperSettingList,
    PaperSettingItem,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperCheckbox,
    PaperCopyButton,
    PaperLink,
    showError,
} from "@mileniumhq/paperui";
import type { BotSummary } from "../bots";
import { PLATFORM_INFO, type Platform } from "../platforms";
import { useBot } from "../client";
import {
    GLOBAL_SCOPE,
    COMMAND_DESCRIPTION_MAX_LENGTH,
    COMMAND_OPTION_TYPES,
    COMMAND_OPTION_TYPE_ICONS,
    commandOptionTypeLabel,
    describeCommandDescriptionProblem,
    describeCommandNameProblem,
    describeCommandOptionProblem,
    describeCommandProblem,
    describeOptionDescriptionProblem,
    describeOptionNameProblem,
    isOptionOrderValid,
    normalizeCommandName,
    type CommandMutationResult,
    type CommandOptionType,
    type GuildSummary,
    type SlashCommandDefinition,
    type SlashCommandOption,
} from "../types";
import { t } from "../lang";


// local-only ids for builder rows; never sent to Discord
let nextOptionId = 1;
function newOptionId(): string {
    return `opt-${Date.now().toString(36)}-${nextOptionId++}`;
}

/** What a command's platform says when one is added, beside the form. */
function subtitleFor(platform: Platform): string {
    switch (platform) {
        case "discord":
            return t("commands.subtitle.discord");
        case "telegram":
            return t("commands.subtitle.telegram");
        case "slack":
            return t("commands.subtitle.slack");
    }
}

export default function Commands(props: { bot: () => BotSummary }) {
    const service = useBot();
    const bot = () => props.bot().id;
    const platform = () => props.bot().platform;
    // servers, parameters and user apps are Discord's
    const discord = () => platform() === "discord";
    // the service announces the bot's commands with every change, wherever it
    // was made (this tab, a Blocks flow, another window): the list is the
    // panel's store, reconciled by command id, so a row that didn't change
    // stays as it is
    const commands = (): readonly SlashCommandDefinition[] => props.bot().commands;
    // the servers a command can be scoped to, announced with the bot as it
    // joins, leaves or renames one; reconciled by server id like the commands
    const guilds = (): readonly GuildSummary[] => props.bot().guilds;

    const [createOpen, setCreateOpen] = createSignal(false);
    // a field shows as wrong only once it has been used: a form that opens empty isn't a mistake
    const [touched, setTouched] = createSignal<ReadonlySet<string>>(new Set<string>());
    const touch = (field: string) => setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));
    const wrong = (field: string, problem: string | null) => (touched().has(field) && problem) || undefined;
    const [name, setName] = createSignal("");
    const [description, setDescription] = createSignal("");
    const [scope, setScope] = createSignal(GLOBAL_SCOPE);
    const [userInstall, setUserInstall] = createSignal(false);
    const [options, setOptions] = createSignal<SlashCommandOption[]>([]);
    const [busy, setBusy] = createSignal(false);

    const [deleteTarget, setDeleteTarget] = createSignal<SlashCommandDefinition | null>(
        null,
    );

    // the last sync's outcome is announced with the bot, so it is said
    // however the commands changed, above them, until a sync goes through
    const syncError = () => (props.bot().connected ? props.bot().commandSyncError : null);
    // a command saved whose flow trigger Blocks didn't take
    const sayTrigger = (result: CommandMutationResult) => {
        if (result.triggerError) showError(t("commands.triggerNotRegistered"), result.triggerError);
    };

    const scopeLabel = (value: string) => {
        if (value === GLOBAL_SCOPE) return t("commands.scopeGlobal");
        return guilds().find((g) => g.id === value)?.name ?? value;
    };

    const openCreate = () => {
        setTouched(new Set<string>());
        setName("");
        setDescription("");
        // if the bot is only in one server, scope the command there by
        // default: guild commands register instantly, global ones can take
        // up to an hour to appear
        setScope(discord() && guilds().length === 1 ? guilds()[0].id : GLOBAL_SCOPE);
        setUserInstall(false);
        setOptions([]);
        setCreateOpen(true);
    };

    // a command being created can't be taken back: the form stays for its answer
    const closeCreate = () => {
        if (!busy()) setCreateOpen(false);
    };

    const isDuplicate = () => {
        const candidate = normalizeCommandName(name());
        if (!candidate) return false;
        return commands().some(
            (c) => c.scope === scope() && c.name === candidate,
        );
    };

    const optionProblems = () =>
        options().map((option, index) =>
            describeCommandOptionProblem(option, options(), index),
        );

    // the same rules the service rejects with, said under the field that breaks them
    const nameProblem = () => describeCommandNameProblem(name(), platform()) ?? (isDuplicate() ? t("commands.alreadyExists") : null);
    const optionNameProblem = (index: number) => {
        const option = options()[index];
        return option ? describeOptionNameProblem(option.name, options()) : null;
    };
    const optionDescriptionProblem = (index: number) => {
        const option = options()[index];
        return option ? describeOptionDescriptionProblem(option.description) : null;
    };

    const formProblem = () => {
        const problem = describeCommandProblem({
            name: name(),
            description: description(),
        }, platform());
        if (problem) return problem;
        if (isDuplicate()) return t("commands.alreadyExists");
        const optionProblem = optionProblems().find((p) => Boolean(p));
        if (optionProblem) return optionProblem;
        return "";
    };

    const addOption = () => {
        setOptions((prev) => [
            ...prev,
            {
                id: newOptionId(),
                name: "",
                description: "",
                type: "string",
                required: false,
            },
        ]);
    };

    const updateOption = (id: string, patch: Partial<SlashCommandOption>) => {
        setOptions((prev) =>
            prev.map((option) => (option.id === id ? { ...option, ...patch } : option)),
        );
    };

    const removeOption = (id: string) => {
        setOptions((prev) => prev.filter((option) => option.id !== id));
    };

    const moveOption = (index: number, delta: number) => {
        setOptions((prev) => {
            const target = index + delta;
            if (target < 0 || target >= prev.length) return prev;
            const next = [...prev];
            [next[index], next[target]] = [next[target], next[index]];
            return next;
        });
    };

    const submitCreate = async () => {
        // the fields that are wrong say so, and Create is off until they're right
        if (formProblem()) return;
        setBusy(true);
        try {
            const result = await service.calls.createCommand({
                bot: bot(),
                name: name(),
                description: description(),
                scope: scope(),
                options: options(),
                userInstall: userInstall(),
            });
            setCreateOpen(false);
            sayTrigger(result);
        } catch (err) {
            // the form stays open with what was typed
            showError(t("commands.createFailed"), err);
        } finally {
            setBusy(false);
        }
    };

    const confirmDelete = async () => {
        const target = deleteTarget();
        setDeleteTarget(null);
        if (!target) return;
        setBusy(true);
        try {
            const result = await service.calls.deleteCommand({ bot: bot(), id: target.id });
            // a bot that is on says what its sync refused above; one that is
            // off clears the command now, and says here if it couldn't
            const kept = props.bot().connected ? null : result.syncError;
            if (kept) showError(t("commands.stillOn", { name: target.name, platform: PLATFORM_INFO[platform()].name }), [kept, result.triggerError].filter(Boolean).join(" "));
            else sayTrigger(result);
        } catch (err) {
            showError(t("commands.deleteFailed", { name: target.name }), err);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <PaperPageHeader
                icon="terminal"
                title={t("commands.title")}
                subtitle={subtitleFor(platform())}
            >
                <PaperEffect variant="success">
                    <PaperButton variant="success" onClick={openCreate}>
                        <PaperIcon>add</PaperIcon>
                        {t("commands.create")}
                    </PaperButton>
                </PaperEffect>
            </PaperPageHeader>

            <Show when={!props.bot().connected}>
                <PaperQuote variant="warning" icon="cloud_off" title={t("commands.offline.title")}>
                    {t("commands.offline.body")}
                </PaperQuote>
            </Show>

            <Show when={syncError()}>
                {(why) => <PaperError title={t("commands.registerFailed", { platform: PLATFORM_INFO[platform()].name })} error={why()} />}
            </Show>

            {/* Slack's API can't register a slash command: its app's settings do */}
            <Show when={platform() === "slack"}>
                <PaperQuote variant="primary" icon="info" title={t("commands.slack.title")}>
                    {t.parts("commands.slack.body", {
                        link: (
                            <PaperLink href={`https://api.slack.com/apps/${props.bot().applicationId}/slash-commands`} target="_blank">
                                {t("commands.slack.link")}
                            </PaperLink>
                        ),
                    })}
                </PaperQuote>
            </Show>

            <Show
                when={commands().length > 0}
                fallback={
                    <PaperCard>
                        <PaperEmptyState
                            icon="terminal"
                            title={discord() ? t("commands.empty.titleDiscord") : t("commands.empty.title")}
                            description={t("commands.empty.description")}
                        />
                    </PaperCard>
                }
            >
                <PaperSettingList autoHeight>
                    <For each={commands()}>
                        {(command) => (
                            <PaperSettingItem
                                title={
                                    <PaperText preset="label" family="code">
                                        /{command.name}
                                    </PaperText>
                                }
                                description={command.description}
                            >
                                <PaperFlex direction="row" gap="half" align="center" wrap>
                                    <Show when={command.options.length > 0}>
                                        <PaperBadge>{t("commands.parameters", { count: command.options.length })}</PaperBadge>
                                    </Show>
                                    <Show when={command.userInstall}>
                                        <PaperBadge>
                                            {t("commands.userApp")}
                                        </PaperBadge>
                                    </Show>
                                    <Show when={discord()}>
                                        <PaperBadge
                                            variant={
                                                command.scope === GLOBAL_SCOPE
                                                    ? "monochrome"
                                                    : "primary"
                                            }
                                        >
                                            {scopeLabel(command.scope)}
                                        </PaperBadge>
                                    </Show>
                                    <PaperCopyButton
                                        text={`/${command.name}`}
                                        title={t("commands.copy")}
                                    />
                                    <PaperButton size="tiny"
                                        icon
                                        variant="danger"
                                        title={t("commands.deleteTitle")}
                                        disabled={busy()}
                                        onClick={() => setDeleteTarget(command)}>
                                        <PaperIcon>delete</PaperIcon>
                                    </PaperButton>
                                </PaperFlex>
                            </PaperSettingItem>
                        )}
                    </For>
                </PaperSettingList>
            </Show>

            <PaperModal
                open={createOpen()}
                onClose={closeCreate}
                title={discord() ? t("commands.form.titleDiscord") : t("commands.form.title")}
                size={discord() ? "large" : "medium"}
                footer={
                    <>
                        <PaperButton variant="text" disabled={busy()} onClick={closeCreate}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="success"
                            disabled={busy() || Boolean(formProblem())}
                            onClick={() => void submitCreate()}>
                            <PaperIcon>{busy() ? "hourglass_top" : "add"}</PaperIcon>
                            {busy() ? t("commands.form.creating") : t("commands.form.create")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="full">
                    <PaperFlex direction="column" gap="half">
                        <PaperInput
                            fullWidth
                            label={t("commands.form.command")}
                            placeholder={t("commands.form.commandPlaceholder")}
                            // one extra char so the optional leading slash fits
                            maxLength={33}
                            value={name()}
                            error={wrong("name", nameProblem())}
                            onBlur={() => touch("name")}
                            // "/Ping" is accepted and saved as "ping": the
                            // list shows the name as Discord has it
                            onInput={(e) => (touch("name"), setName(e.currentTarget.value))}
                        />
                        <PaperInput
                            fullWidth
                            label={t("commands.form.description")}
                            maxLength={COMMAND_DESCRIPTION_MAX_LENGTH}
                            value={description()}
                            error={wrong("description", describeCommandDescriptionProblem(description()))}
                            onBlur={() => touch("description")}
                            onInput={(e) => (touch("description"), setDescription(e.currentTarget.value))}
                        />

                        <Show when={discord()}>
                            <PaperSelectMenu
                                name="commandScope"
                                fullWidth
                                value={scope()}
                                onValueChange={(val) => {
                                    const next = String(val);
                                    setScope(next);
                                    // Discord only honors installation contexts
                                    // on global commands
                                    if (next !== GLOBAL_SCOPE) setUserInstall(false);
                                }}
                            >
                                <PaperSelectMenuItem value={GLOBAL_SCOPE} icon="public">
                                    {t("commands.form.globalScope")}
                                </PaperSelectMenuItem>
                                <For each={guilds()}>
                                    {(guild) => (
                                        <PaperSelectMenuItem value={guild.id} icon="dns">
                                            {t("commands.form.thisServerOnly", { server: String(guild.name) })}
                                        </PaperSelectMenuItem>
                                    )}
                                </For>
                            </PaperSelectMenu>

                            <Show when={scope() === GLOBAL_SCOPE}>
                                <PaperQuote variant="warning" icon="schedule" title={t("commands.form.propagation.title")}>
                                    {t("commands.form.propagation.body")}
                                </PaperQuote>
                            </Show>

                            <Show when={scope() === GLOBAL_SCOPE}>
                                <PaperCheckbox
                                    checked={userInstall()}
                                    label={t("commands.form.userApp")}
                                    onChange={(checked) => setUserInstall(checked)}
                                />
                                <Show when={userInstall()}>
                                    <PaperText preset="hint">
                                        {t("commands.form.userAppHint")}
                                    </PaperText>
                                </Show>
                            </Show>
                        </Show>
                    </PaperFlex>

                    <Show when={discord()}>
                        <PaperFlex direction="column" gap="half">
                            <PaperFlex direction="row" justify="space-between" align="center">
                                <PaperText preset="heading">
                                    {t("commands.form.parameters")}
                                </PaperText>
                                <PaperButton onClick={addOption}>
                                    <PaperIcon>add</PaperIcon>
                                    {t("commands.form.addParameter")}
                                </PaperButton>
                            </PaperFlex>

                            <Show when={options().length === 0}>
                                <PaperText preset="hint">
                                    {t("commands.form.noParameters")}
                                </PaperText>
                            </Show>

                            <Index each={options()}>
                                {(option, index) => {
                                    const orderProblem = () =>
                                        !isOptionOrderValid(options(), index);
                                    return (
                                        <PaperCard padding="full" gap="half">
                                                <PaperFlex direction="row" gap="half" align="end" wrap>
                                                    <PaperFlex width="field">
                                                        <PaperSelectMenu
                                                            name={`optionType-${option().id}`}
                                                            value={option().type}
                                                            onValueChange={(val) =>
                                                                updateOption(option().id, {
                                                                    type: String(val) as CommandOptionType,
                                                                })
                                                            }
                                                        >
                                                            <For each={COMMAND_OPTION_TYPES}>
                                                                {(type) => (
                                                                    <PaperSelectMenuItem
                                                                        value={type}
                                                                        icon={COMMAND_OPTION_TYPE_ICONS[type]}
                                                                    >
                                                                        {commandOptionTypeLabel(type)}
                                                                    </PaperSelectMenuItem>
                                                                )}
                                                            </For>
                                                        </PaperSelectMenu>
                                                    </PaperFlex>
                                                    <PaperFlex flex minWidth="field-medium">
                                                        <PaperInput
                                                            fullWidth
                                                            label={t("commands.form.parameterName")}
                                                            value={option().name}
                                                            error={wrong(`${option().id}:name`, optionNameProblem(index))}
                                                            onBlur={() => touch(`${option().id}:name`)}
                                                            onInput={(e) =>
                                                                (touch(`${option().id}:name`), updateOption(option().id, {
                                                                    name: e.currentTarget.value,
                                                                }))
                                                            }
                                                        />
                                                    </PaperFlex>
                                                    <PaperFlex direction="row" gap="onefourth">
                                                        <PaperButton size="tiny"
                                                            icon
                                                            title={t("commands.form.moveUp")}
                                                            disabled={index === 0}
                                                            onClick={() => moveOption(index, -1)}>
                                                            <PaperIcon>arrow_upward</PaperIcon>
                                                        </PaperButton>
                                                        <PaperButton size="tiny"
                                                            icon
                                                            title={t("commands.form.moveDown")}
                                                            disabled={index === options().length - 1}
                                                            onClick={() => moveOption(index, 1)}>
                                                            <PaperIcon>arrow_downward</PaperIcon>
                                                        </PaperButton>
                                                        <PaperButton size="tiny"
                                                            icon
                                                            variant="danger"
                                                            title={t("commands.form.removeParameter")}
                                                            onClick={() => removeOption(option().id)}>
                                                            <PaperIcon>delete</PaperIcon>
                                                        </PaperButton>
                                                    </PaperFlex>
                                                </PaperFlex>

                                                <PaperInput
                                                    fullWidth
                                                    label={t("commands.form.parameterDescription")}
                                                    value={option().description}
                                                    error={wrong(`${option().id}:description`, optionDescriptionProblem(index))}
                                                    onBlur={() => touch(`${option().id}:description`)}
                                                    onInput={(e) =>
                                                        (touch(`${option().id}:description`),
                                                        updateOption(option().id, {
                                                            description: e.currentTarget.value,
                                                        }))
                                                    }
                                                />

                                                <PaperCheckbox
                                                    checked={option().required}
                                                    label={t("commands.form.required")}
                                                    onChange={(checked) =>
                                                        updateOption(option().id, {
                                                            required: checked,
                                                        })
                                                    }
                                                />

                                                <Show when={orderProblem()}>
                                                    <PaperText preset="hint">
                                                        {t("commands.form.requiredFirst")}
                                                    </PaperText>
                                                </Show>
                                        </PaperCard>
                                    );
                                }}
                            </Index>
                        </PaperFlex>
                    </Show>

                </PaperFlex>
            </PaperModal>

            <PaperModal
                open={deleteTarget() !== null}
                onClose={() => setDeleteTarget(null)}
                title={t("commands.delete.title", { name: deleteTarget()?.name ?? "" })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setDeleteTarget(null)}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="danger"
                            disabled={busy()}
                            onClick={() => void confirmDelete()}>
                            {t("common.delete")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="text">
                    {t("commands.delete.body")}
                </PaperText>
            </PaperModal>
        </>
    );
}

