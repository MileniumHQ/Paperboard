// The agent's settings: who it is, its brain, its computer and the
// conversation. Each change saves as it's made, through the service, which
// validates it; a refused change says why and shows what's still saved.

import { For, Match, Show, Switch, createEffect, createSignal, on } from "solid-js";
import {
    PaperButton,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperModal,
    PaperSelectMenu,
    PaperSectionHeader,
    PaperSelectMenuItem,
    PaperSeparator,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    createAction,
    createSavedValue,
    showError,
} from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import BrainLogo from "../lib/BrainLogo";
import ColorPicker from "../lib/ColorPicker";
import { BRAINS, COMPACTIONS, DEFAULT_MODEL, HARNESSES, LIMITS, SIGN_IN_REQUIRED, type AgentColor, type Compaction, type Harness, type Settings as Saved } from "../contract";
import type { Agent } from "../lib/agent";
import { SEARCH_MODELS_FROM, brainCli, createModels, loadedModels } from "../lib/brains";
import { BrainButtons, BrainSetupModal, BrainStatus, SignInModal, brainLine, createBrainActions } from "./Brain";
import Providers from "./Providers";

export default function Settings(props: { agent: Agent }) {
    return (
        <PaperFlex gap="full">
            <AgentSettings agent={props.agent} />
            <PaperSeparator />
            <BrainsSettings agent={props.agent} />
            <PaperSeparator />
            <ComputerSettings agent={props.agent} />
            <PaperSeparator />
            <ConversationSettings agent={props.agent} />
            <PaperSeparator />
            <AutomationSettings agent={props.agent} />
        </PaperFlex>
    );
}

function AgentSettings(props: { agent: Agent }) {
    const current = () => props.agent.state.settings!;
    // the name is typed, so it saves when the field is left; the rest save when picked
    const [name, setName] = createSignal(current().name);
    const [model, setModel] = createSignal(current().model ?? "");
    const models = createModels(props.agent, () => current().harness);
    // as the harness lists them: its current models, then its older ones
    const listed = () => loadedModels(models) ?? [];
    const unlisted = () => {
        const id = current().model;
        const all = loadedModels(models);
        return id && all && !all.some((m) => m.id === id) ? id : null;
    };
    // a change made elsewhere (in another window) shows here
    createEffect(on(() => current().name, (n) => setName(n)));
    createEffect(on(() => current().model, (m) => setModel(m ?? "")));
    // saved through the agent's one queue, each built from the settings as they stand when its turn comes
    const save = (patch: Partial<Saved>) =>
        props.agent.saveSettings((cur) => {
            const next = { ...cur, ...patch };
            return next.name === cur.name && next.color === cur.color && next.harness === cur.harness && next.model === cur.model ? null : next;
        });
    // a pick shows at once, while it saves
    const color = createSavedValue(() => current().color, (c: AgentColor) => save({ color: c }));
    const harness = createSavedValue(() => current().harness, (h: Harness) => save({ harness: h, model: null }));
    const picked = createSavedValue(() => current().model ?? DEFAULT_MODEL, (v: string) => save({ model: v === DEFAULT_MODEL ? null : v }));
    const report = (title: string, saving: Promise<void>) => {
        saving.catch((e) => {
            showError(title, e);
            // a name stays as typed, to be saved again; a choice goes back to what's saved
            setModel(current().model ?? "");
        });
    };
    const saveName = () => {
        const n = name().trim();
        if (!n) {
            showError("Couldn't save the name", "It needs a name.");
            setName(current().name);
            return;
        }
        report("Couldn't save the name", save({ name: n }));
    };
    // only a brain that is installed and signed in can think: picking another sets it up first, and it's chosen once it can
    const isReady = (h: Harness) => {
        const b = props.agent.state.brains[h];
        return h === current().harness || (b.phase === "ready" && (b.signedIn || !SIGN_IN_REQUIRED[h]));
    };
    const [settingUp, setSettingUp] = createSignal<Harness | null>(null);
    const [providers, setProviders] = createSignal(false);
    const brainActions = createBrainActions(props.agent);
    const pickBrain = (h: Harness) => {
        if (h === current().harness) return;
        if (isReady(h)) report("Couldn't change the brain", harness.set(h));
        else setSettingUp(h);
    };

    return (
        <PaperFlex gap="full" role="region" aria-label="Agent">
            <PaperSectionHeader icon="badge" title="Agent" role="heading" aria-level={2} />
            <PaperSettingList autoHeight>
                <PaperSettingItem title="Name" description="What it's called, and what it calls itself.">
                    <PaperInput
                        name="name"
                        label="Name"
                        value={name()}
                        maxLength={LIMITS.name}
                        onInput={(e) => setName(e.currentTarget.value)}
                        onChange={saveName}
                        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    />
                </PaperSettingItem>
                <PaperSettingItem title="Color" description="The color of your agent.">
                    <ColorPicker value={color.value()} onPick={(c) => report("Couldn't change the color", color.set(c))} />
                </PaperSettingItem>
                <PaperSettingItem title="Brain" description="The agent harness that thinks for it. Each keeps its own thread of your conversation.">
                    <PaperSelectMenu
                        name="harness"
                        aria-label="Brain"
                        value={harness.value()}
                        // a model belongs to its harness: the new brain starts on its own default
                        onValueChange={(v) => pickBrain(v as Harness)}
                    >
                        <For each={HARNESSES}>
                            {(h) => (
                                <PaperSelectMenuItem value={h} icon={<BrainLogo harness={h} />} description={isReady(h) ? brainCli(h) : `Not set up · ${brainCli(h)}`}>
                                    {BRAINS[h].name}
                                </PaperSelectMenuItem>
                            )}
                        </For>
                    </PaperSelectMenu>
                    <BrainSetupModal
                        agent={props.agent}
                        harness={settingUp()}
                        actions={brainActions}
                        onProviders={() => setProviders(true)}
                        onReady={(h) => report("Couldn't change the brain", harness.set(h))}
                        onClose={() => setSettingUp(null)}
                    />
                    <Providers agent={props.agent} open={providers()} onClose={() => setProviders(false)} />
                </PaperSettingItem>
                <PaperSettingItem
                    title="Model"
                    description={
                        // a list that stands failed is said in its own row, beside the field to type in and the button that asks again
                        models.error()
                            ? `Couldn't list the models: ${errorMessage(models.error()).split("\n")[0]!.replace(/\.$/, "")}. Type a model's id instead, or leave it empty for the default.`
                            : "Leave it on the default to use whatever the harness is set to already."
                    }
                >
                    <Show
                        when={!models.error()}
                        fallback={
                            <PaperFlex direction="row" gap="half" align="end">
                                <PaperInput
                                    name="model"
                                    label="Model"
                                    placeholder="Default"
                                    value={model()}
                                    maxLength={LIMITS.model}
                                    onInput={(e) => setModel(e.currentTarget.value)}
                                    onChange={() => report("Couldn't change the model", save({ model: model().trim() || null }))}
                                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                                />
                                <PaperButton icon variant="outline" title="Try listing the models again" aria-label="Try again" disabled={models.loading()} onClick={() => void models.reload()}>
                                    <PaperIcon>refresh</PaperIcon>
                                </PaperButton>
                            </PaperFlex>
                        }
                    >
                        <PaperSelectMenu
                            name="model"
                            aria-label="Model"
                            value={picked.value()}
                            disabled={!loadedModels(models)}
                            searchable={listed().length >= SEARCH_MODELS_FROM}
                            onValueChange={(v) => report("Couldn't change the model", picked.set(String(v)))}
                        >
                            <PaperSelectMenuItem value={DEFAULT_MODEL} icon="tune" description={`Whatever ${BRAINS[current().harness].program} is set to use`}>
                                Default
                            </PaperSelectMenuItem>
                            <For each={listed()}>
                                {(m) => (
                                    <PaperSelectMenuItem value={m.id} description={m.older ? "Older" : (m.description ?? undefined)}>
                                        {m.name}
                                    </PaperSelectMenuItem>
                                )}
                            </For>
                            {/* a model saved by id that the harness no longer lists stays chosen, as typed */}
                            <Show when={unlisted()}>
                                {(id) => <PaperSelectMenuItem value={id()}>{id()}</PaperSelectMenuItem>}
                            </Show>
                        </PaperSelectMenu>
                    </Show>
                </PaperSettingItem>
            </PaperSettingList>
        </PaperFlex>
    );
}

/** ChatGPT (Codex CLI), Gemini (Antigravity CLI), Claude (Claude CLI) and Other provider (OpenCode CLI): each is installed here from its maker and signed in with its own login, except Gemini, which shares its computer's Antigravity sign-in (SHARED_SIGN_IN). */
function BrainsSettings(props: { agent: Agent }) {
    const actions = createBrainActions(props.agent);
    const [providers, setProviders] = createSignal(false);
    // a sign-in happens in its modal; the list shows only the brains' other work and trouble
    const [signingIn, setSigningIn] = createSignal<Harness | null>(null);
    // a brain that stopped with a problem says why under the list, and its row has Try again
    const busy = (h: Harness) => ["installing", "unsupported", "failed"].includes(props.agent.state.brains[h].phase) && h !== signingIn();
    return (
        <PaperFlex gap="full" role="region" aria-label="Brains">
            <PaperSectionHeader icon="psychology" title="Brains" role="heading" aria-level={2} />
            <PaperSettingList autoHeight>
                <For each={HARNESSES}>
                    {(h) => (
                        <PaperSettingItem
                            title={BRAINS[h].name}
                            description={`${brainLine(h, props.agent.state.brains[h], props.agent.where())} · ${brainCli(h)}`}
                        >
                            <BrainButtons agent={props.agent} harness={h} actions={actions} onProviders={() => setProviders(true)} onSignIn={setSigningIn} />
                        </PaperSettingItem>
                    )}
                </For>
            </PaperSettingList>
            <For each={HARNESSES.filter(busy)}>
                {(h) => (
                    <PaperFlex gap="half">
                        <PaperText preset="section">{BRAINS[h].name}</PaperText>
                        <BrainStatus agent={props.agent} harness={h} actions={actions} />
                    </PaperFlex>
                )}
            </For>
            <Providers agent={props.agent} open={providers()} onClose={() => setProviders(false)} />
            <SignInModal agent={props.agent} harness={signingIn()} actions={actions} onClose={() => setSigningIn(null)} />
        </PaperFlex>
    );
}

function ComputerSettings(props: { agent: Agent }) {
    const c = () => props.agent.state.computer;
    const name = () => props.agent.state.settings!.name;
    const action = createAction();
    const busy = action.busy;
    const [confirming, setConfirming] = createSignal(false);
    // a refused erase is a toast over the confirmation, which stays open
    const erase = () =>
        action.run("Couldn't erase the computer", async () => {
            await props.agent.calls.installComputer();
            setConfirming(false);
        });
    const status = () =>
        ({
            none: "Not set up",
            unsupported: "Can't run here",
            installing: "Setting up…",
            starting: "Starting…",
            ready: "On",
            stopping: "Stopping…",
            stopped: "Off",
            failed: "Stopped with a problem",
        })[c().phase];

    return (
        <PaperFlex gap="full" role="region" aria-label="Computer">
            <PaperSectionHeader icon="computer" title="Computer" role="heading" aria-level={2} />
            <Switch>
                <Match when={c().phase === "unsupported"}>
                    <PaperText preset="hint" inset>
                        {c().error}
                    </PaperText>
                </Match>
                <Match when={!c().installed && c().phase !== "installing"}>
                    <PaperSettingList autoHeight>
                        <PaperSettingItem title={`${name()}'s own computer`} description="A web browser of its own it uses for its work, about 400 MB of storage. It reaches the internet, never your files or your network.">
                            <PaperButton variant="primary" disabled={busy()} onClick={() => void action.run("Couldn't set up the computer", props.agent.calls.installComputer)}>
                                <PaperIcon>computer</PaperIcon> Set up
                            </PaperButton>
                        </PaperSettingItem>
                    </PaperSettingList>
                </Match>
                <Match when={true}>
                    <PaperSettingList autoHeight>
                        <PaperSettingItem title="Status" description={c().phase === "failed" ? (c().error ?? undefined) : `${status()}.`}>
                            <Switch>
                                <Match when={c().phase === "ready"}>
                                    <PaperButton disabled={busy()} onClick={() => void action.run("Couldn't turn off the computer", props.agent.calls.stopComputer)}>
                                        <PaperIcon>power_settings_new</PaperIcon> Turn off
                                    </PaperButton>
                                </Match>
                                <Match when={c().phase === "stopped" || c().phase === "failed"}>
                                    <PaperButton disabled={busy()} onClick={() => void action.run("Couldn't turn on the computer", props.agent.calls.startComputer)}>
                                        <PaperIcon>power_settings_new</PaperIcon> {c().phase === "failed" ? "Try again" : "Turn on"}
                                    </PaperButton>
                                </Match>
                            </Switch>
                        </PaperSettingItem>
                        <PaperSettingItem title="Set up again" description={`Erases ${name()}'s computer, with everything on it, and builds a fresh one.`}>
                            <PaperButton
                                variant="danger"
                                disabled={busy() || c().phase === "installing"}
                                onClick={() => setConfirming(true)}
                            >
                                <PaperIcon>restart_alt</PaperIcon> Set up again
                            </PaperButton>
                        </PaperSettingItem>
                    </PaperSettingList>
                </Match>
            </Switch>

            <PaperModal
                open={confirming()}
                onClose={() => !busy() && setConfirming(false)}
                title={`Erase ${name()}'s computer?`}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" disabled={busy()} onClick={() => setConfirming(false)}>
                            Keep it
                        </PaperButton>
                        <PaperButton
                            variant="danger"
                            disabled={busy()}
                            onClick={() => void erase()}
                        >
                            Erase and set up
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="text">Everything on it is deleted: its files, downloads and sign-ins. This can't be undone.</PaperText>
            </PaperModal>
        </PaperFlex>
    );
}

const COMPACTION_TEXT: Record<Compaction, { title: string; icon: string; description: string }> = {
    summarize: { title: "Summarize", icon: "summarize", description: "It writes itself a summary, and keeps the latest messages" },
    forget: { title: "Forget", icon: "history_toggle_off", description: "It keeps only the latest messages" },
};

function ConversationSettings(props: { agent: Agent }) {
    const [open, setOpen] = createSignal(false);
    const current = () => props.agent.state.settings!;
    const compaction = createSavedValue(
        () => current().compaction,
        (next: Compaction) => props.agent.saveSettings((cur) => (cur.compaction === next ? null : { ...cur, compaction: next })),
    );
    const setCompaction = (next: Compaction) => void compaction.set(next).catch((e) => showError("Couldn't change the compaction", e));
    return (
        <PaperFlex gap="full" role="region" aria-label="Conversation">
            <PaperSectionHeader icon="forum" title="Conversation" role="heading" aria-level={2} />
            <PaperSettingList autoHeight>
                <PaperSettingItem title="Compaction" description="A long conversation costs more tokens with every reply. Past a point, it's compacted: this is what happens to its older part.">
                    <PaperSelectMenu name="compaction" aria-label="Compaction" value={compaction.value()} onValueChange={(v) => setCompaction(v as Compaction)}>
                        <For each={COMPACTIONS}>
                            {(c) => (
                                <PaperSelectMenuItem value={c} icon={COMPACTION_TEXT[c].icon} description={COMPACTION_TEXT[c].description}>
                                    {COMPACTION_TEXT[c].title}
                                </PaperSelectMenuItem>
                            )}
                        </For>
                    </PaperSelectMenu>
                </PaperSettingItem>
                <PaperSettingItem title="Start over" description={`${props.agent.state.settings!.name} forgets the conversation and starts fresh.`}>
                    <PaperButton variant="danger" onClick={() => setOpen(true)}>
                        <PaperIcon>delete_sweep</PaperIcon> Start over
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>
            <StartOver agent={props.agent} open={open()} onClose={() => setOpen(false)} />
        </PaperFlex>
    );
}

function AutomationSettings(props: { agent: Agent }) {
    const current = () => props.agent.state.settings!;
    // typed, so it saves when the field is left
    const [text, setText] = createSignal(current().automationInstructions ?? "");
    createEffect(on(() => current().automationInstructions, (t) => setText(t ?? "")));
    const save = () => {
        const next = text().trim();
        props.agent
            .saveSettings((cur) => {
                if (next === (cur.automationInstructions ?? "")) return null;
                const { automationInstructions: _, ...rest } = cur;
                return next ? { ...rest, automationInstructions: next } : rest;
            })
            // what was typed stays in the field, to be saved again
            .catch((e) => showError("Couldn't save the instructions", e));
    };
    return (
        <PaperFlex gap="full" role="region" aria-label="Flows">
            <PaperSectionHeader icon="bolt" title="Flows" role="heading" aria-level={2} />
            <PaperSettingList autoHeight>
                <PaperSettingItem
                    title="Instructions for flows"
                    description={`When a flow in Blocks messages or asks ${current().name}, these are added to what it's told. A flow's own instructions replace them.`}
                >
                    <PaperInput
                        name="automationInstructions"
                        label="Instructions for flows"
                        multiline
                        rows={4}
                        placeholder="Reply with just the answer, so the flow can use it as it is."
                        value={text()}
                        maxLength={LIMITS.instructions}
                        onInput={(e) => setText(e.currentTarget.value)}
                        onChange={save}
                    />
                </PaperSettingItem>
            </PaperSettingList>
        </PaperFlex>
    );
}

/** The confirmation for starting over. */
function StartOver(props: { agent: Agent; open: boolean; onClose: () => void }) {
    const { busy, run } = createAction();
    const name = () => props.agent.name();
    return (
        <PaperModal
            open={props.open}
            onClose={() => !busy() && props.onClose()}
            title="Start over?"
            size="small"
            footer={
                <>
                    <PaperButton variant="text" disabled={busy()} onClick={props.onClose}>
                        Keep talking
                    </PaperButton>
                    <PaperButton
                        variant="danger"
                        disabled={busy()}
                        onClick={() =>
                            void run(
                                "Couldn't start over",
                                async () => {
                                    await props.agent.calls.startOver();
                                    props.onClose();
                                },
                            )
                        }
                    >
                        Start over
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="text">
                {name()} stops what it's doing and forgets your whole conversation. Its computer and what's on it stay. This can't be undone.
            </PaperText>
        </PaperModal>
    );
}
