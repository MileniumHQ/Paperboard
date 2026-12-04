import { For, Index, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import {
    PaperButton,
    PaperError,
    PaperFlex,
    PaperInput,
    PaperCard,
    PaperPresence,
    PaperSectionHeader,
    PaperSelector,
    PaperSelectorItem,
    PaperWizard,
    PaperText,
    PaperWizardStep,
    showError,
    useWizard,
    computerAway,
} from "@mileniumhq/paperui";
import { errorMessage } from "@mileniumhq/paperapi";
import { AGENT_FACE_PX, Face } from "../face/Face";
import { skinFor } from "../face/skins";
import { createFace, type FaceController } from "../face/controller";
import { createSpeaker, type Speaker } from "./speech";
import { scriptFor } from "./script";
import { SEARCH_MODELS_FROM, brainCli, createModels, loadedModels } from "../lib/brains";
import BrainLogo from "../lib/BrainLogo";
import { SetupProgress } from "../computer/Computer";
import { BRAINS, DEFAULT_MODEL, HARNESSES, LIMITS, NO_ONBOARDING, ONBOARDING_STEP, characterOf, type AgentColor, type Harness } from "../contract";
import ColorPicker from "../lib/ColorPicker";
import type { Agent } from "../lib/agent";
import { PANEL_NAME, type Agents, type AgentsComputer } from "../lib/agents";
import { BrainButtons, BrainStatus, brainLine, createBrainActions } from "../settings/Brain";
import Providers from "../settings/Providers";
import { glideWhenRecentered } from "./glide";
import styles from "./Onboarding.module.css";

// The first meeting: name, which computer it runs on (with several), brain, and (if the user wants it now) the agent's
// computer. The speech is scripted; everything else is the service's: the
// brain's install and sign-in, saving the settings, and the computer's setup.
// Choosing a brain and pressing Next is all it takes: the next step installs
// it and opens its sign-in.

const STEP = ONBOARDING_STEP;

interface MeetingProps {
    /** the service of the computer it runs on: another once another is chosen */
    agent: Agent;
    agents: Agents;
    /** it runs on another computer */
    onHome: (computer: string) => void;
    /** back to the agents there are, where this is another one */
    onCancel?: () => void;
    onSaving: (saving: boolean) => void;
    onDone: () => void;
}

/**
 * onSaving: the settings are about to be saved, so this window keeps the
 * onboarding open to show the computer's setup (false: they weren't); onDone: it's finished.
 */
export default function Onboarding(props: MeetingProps) {
    // finishing fades the whole meeting out, and only then hands over to the chat
    const [leaving, setLeaving] = createSignal(false);
    let page: HTMLDivElement | undefined;
    const done = async () => {
        if (leaving()) return;
        setLeaving(true);
        await played(page);
        props.onDone();
    };
    return (
        <PaperPresence when={!leaving()}>
            <div ref={page} class={styles.page}>
                <Flow {...props} onDone={() => void done()} />
            </div>
        </PaperPresence>
    );
}

/** Resolves once the animations `el` is playing now (an exit PaperPresence just started) have ended. */
async function played(el: Element | undefined) {
    // PaperPresence starts the exit as the element is let go, in the same update
    await Promise.resolve();
    if (el) await Promise.allSettled(el.getAnimations().map((a) => a.finished));
}

function Flow(props: MeetingProps) {
    const face = createFace({ expression: "happy" });
    onCleanup(face.dispose);
    const speaker = createSpeaker(face);

    // a meeting left part way is picked up where it was, with its answers
    const kept = untrack(() => ({ ...props.agent.state.onboarding }));
    const [name, setName] = createSignal(kept.name);
    const [color, setColor] = createSignal<AgentColor>(kept.color);
    const [harness, setHarness] = createSignal<Harness | undefined>(kept.harness ?? undefined);
    const [model, setModel] = createSignal<string | undefined>(kept.model ?? undefined);
    const [computer, setComputer] = createSignal<"setup" | "later">();

    // saving belongs to the service: an error here is its answer, shown with a way to try again
    const [saving, setSaving] = createSignal(false);
    const [saveError, setSaveError] = createSignal<string | null>(null);
    const save = async (): Promise<boolean> => {
        setSaving(true);
        setSaveError(null);
        props.onSaving(true);
        let saved = false;
        try {
            await props.agent.calls.setup({ settings: { name: name().trim(), color: color(), harness: harness()!, model: model() === DEFAULT_MODEL ? null : (model() ?? null), compaction: "summarize" } });
            saved = true;
            if (computer() === "setup") await props.agent.calls.installComputer();
            return true;
        } catch (e) {
            // not saved, the meeting can still be called off
            if (!saved) props.onSaving(false);
            setSaveError(errorMessage(e));
            return false;
        } finally {
            setSaving(false);
        }
    };

    const finishLabel = () => (computer() === "later" ? "Let's chat" : "Start chatting");

    // the wizard's parts keep one agent: what they ask of it goes to the computer it runs on now
    const agent: Agent = new Proxy({} as Agent, { get: (_, field) => props.agent[field as keyof Agent] });

    return (
        <PaperWizard
            class={styles.wizard}
            showProgress={false}
            hideBack
            finishLabel={finishLabel()}
            nextLabel={undefined}
            onComplete={async () => {
                // "Not yet" finishes here: save, then chat. Setting up finishes already saved.
                if (computer() === "setup" || (await save())) props.onDone();
            }}
        >
            <Scenes
                agent={agent}
                agents={props.agents}
                onHome={props.onHome}
                onCancel={props.onCancel}
                face={face}
                speaker={speaker}
                name={name}
                setName={setName}
                color={color}
                setColor={setColor}
                harness={harness}
                setHarness={setHarness}
                model={model}
                setModel={setModel}
                computer={computer}
                setComputer={setComputer}
                keptStep={kept.step}
                save={save}
                saving={saving}
                saveError={saveError}
                onDone={props.onDone}
            />
        </PaperWizard>
    );
}

type Getter<T> = () => T;
type Setter<T> = (v: T) => void;

function Scenes(props: {
    agent: Agent;
    agents: Agents;
    onHome: (computer: string) => void;
    onCancel?: () => void;
    face: FaceController;
    speaker: Speaker;
    name: Getter<string>;
    setName: Setter<string>;
    color: Getter<AgentColor>;
    setColor: Setter<AgentColor>;
    harness: Getter<Harness | undefined>;
    setHarness: Setter<Harness>;
    model: Getter<string | undefined>;
    setModel: Setter<string | undefined>;
    computer: Getter<"setup" | "later" | undefined>;
    setComputer: Setter<"setup" | "later">;
    /** the step a meeting left part way was on */
    keptStep: number;
    save: () => Promise<boolean>;
    saving: Getter<boolean>;
    saveError: Getter<string | null>;
    onDone: () => void;
}) {
    const wizard = useWizard()!;
    // before any scene plays, so the kept step's is the first
    // (where it runs isn't asked anymore with one computer left)
    wizard.setCurrentStep(props.keptStep === STEP.place && !props.agents.several() ? STEP.brain : Math.min(props.keptStep, STEP.computer));
    const name = () => props.name().trim();
    const machine = () => props.agent.state.computer;
    // where it runs: asked with several computers, of those that can have an agent
    const [place, setPlace] = createSignal(props.agent.computer);
    const canRun = (id: string) => props.agents.homes().some((c) => c.id === id);
    const whyNot = (c: AgentsComputer) => {
        const away = computerAway(c, PANEL_NAME);
        if (away) return away.title;
        return c.state?.settings ? `${c.state.settings.name} runs here.` : undefined;
    };
    // it said its name is picked before it asked where to run, and the rest after
    let askedPlace = false;
    const moveIn = () => {
        const from = props.agent;
        const old = from.computer;
        if (place() === old) return;
        const { calls } = from;
        // the answers go along: the ones kept there would start another meeting
        calls.keepOnboarding(NO_ONBOARDING).catch((e) => showError("Couldn't clear your answers on the other computer", e));
        props.onHome(place());
    };

    // a refused save says why on the last step, in place; Finish (for "Not yet") and the setup's Try again each try it again

    // what the scene shows besides the speech, once the speech is done
    const [revealed, setRevealed] = createSignal(false);
    const [speakerShown, setSpeakerShown] = createSignal(true);
    const [leaving, setLeaving] = createSignal(false);

    // the chosen brain is installed and signed in by the next step; its models can be listed once it is
    const actions = createBrainActions(props.agent);
    const [providers, setProviders] = createSignal(false);
    const brain = () => (props.harness() ? props.agent.state.brains[props.harness()!] : undefined);
    const brainReady = () => brain()?.phase === "ready";
    // each brain is installed and signed in once per visit to the step; stopping a sign-in doesn't start another by itself
    const started = new Set<string>();
    // An install that finishes moves the brain to "installed", which is what starts its sign-in: the phase is a trigger, and
    // `started` keeps each from running twice.
    createEffect(
        on([props.harness, wizard.currentStep, () => brain()?.phase, () => !!brain()?.found], ([h, step, phase, found]) => {
            if (!h || !phase || step !== STEP.signIn) return;
            // one already on the computer is the person's to choose or pass over: its buttons are on this step
            if (phase === "none" && !found && !started.has(`install:${h}`)) {
                started.add(`install:${h}`);
                void actions.install(h);
            } else if (phase === "installed" && !started.has(`sign-in:${h}`)) {
                started.add(`sign-in:${h}`);
                void actions.signIn(h);
            }
        }),
    );

    // the chosen brain's own models; a model belongs to its harness, so another brain is chosen afresh
    const models = createModels(props.agent, () => (brainReady() ? props.harness() : undefined));
    createEffect(
        on(
            props.harness,
            () => {
                props.setModel(undefined);
                setSearch("");
            },
            { defer: true },
        ),
    );
    // a long list (OpenCode's) gets a search field: every word typed is somewhere in the name, the provider or the id
    const [search, setSearch] = createSignal("");
    const found = () => {
        const words = search().toLowerCase().split(/\s+/).filter(Boolean);
        const all = loadedModels(models) ?? [];
        return all.filter((m) => {
            const text = `${m.name} ${m.description ?? ""} ${m.id}`.toLowerCase();
            return words.every((w) => text.includes(w));
        });
    };

    // the footer stays in view from the start, so the way forward never
    // slides in late; Next works once the scene is shown and its answer is in
    const ready = () => {
        if (!revealed()) return false;
        switch (wizard.currentStep()) {
            case STEP.name:
                return name().length > 0;
            case STEP.place:
                return canRun(place());
            case STEP.brain:
                return Boolean(props.harness()) && props.agent.hydration() === "ready";
            case STEP.signIn:
                return brainReady();
            case STEP.model:
                return Boolean(props.model());
            case STEP.computer:
                return Boolean(props.computer());
            case STEP.last:
                return props.computer() === "later" ? !props.saving() : machine().phase === "ready";
            default:
                return true;
        }
    };
    createEffect(on(ready, (can) => wizard.setCanProceed(can)));

    const scenes: Record<number, () => Promise<boolean>> = {
        [STEP.name]: () =>
            props.speaker.say(["[happy]Hi there! I'm your personal agent. I don't have a name yet though, that's your call."]),
        [STEP.place]: () => {
            askedPlace = true;
            const script = scriptFor(name());
            return props.speaker.say([script.named(name())[0]!, script.place]);
        },
        [STEP.brain]: () => props.speaker.say(scriptFor(name()).named(name()).slice(askedPlace ? 1 : 0)),
        [STEP.signIn]: () => props.speaker.say(scriptFor(name()).signIn),
        [STEP.model]: async () => {
            setSpeakerShown(false);
            props.speaker.clear();
            return true;
        },
        [STEP.computer]: async () => {
            props.speaker.clear();
            setSpeakerShown(true);
            props.face.look("home");
            props.face.express("strain");
            props.face.shake(true);
            const ok = await props.speaker.wait(1800);
            props.face.shake(false);
            if (!ok) return false;
            props.face.bounce();
            return props.speaker.say(scriptFor(name()).computer);
        },
        [STEP.last]: async () => {
            if (props.computer() === "later") return props.speaker.say(scriptFor(name()).later);
            const ok = await props.speaker.say(scriptFor(name()).install);
            if (!ok) return false;
            if (!(await props.speaker.wait(900))) return false;
            setLeaving(true);
            if (!(await props.speaker.wait(700))) return false;
            setSpeakerShown(false);
            void props.save();
            return true;
        },
    };

    // a name that brings a character is recognized as it's typed: the face lights up in its new look (and settles back if it's typed away)
    createEffect(
        on(
            () => characterOf(name()),
            (character) => {
                if (wizard.currentStep() !== STEP.name || props.speaker.speaking()) return;
                props.face.express(character ? "wish" : "happy");
                if (character) props.face.bounce();
            },
            { defer: true },
        ),
    );

    createEffect(
        on(wizard.currentStep, (step) => {
            setRevealed(false);
            void scenes[step]?.().then((finished) => finished && setRevealed(true));
        }),
    );

    // every answer is kept with the service until the settings are saved, so
    // leaving the panel part way doesn't start the meeting over; the newest
    // answer's failure is the one shown
    const [keepError, setKeepError] = createSignal<string | null>(null);
    let keeping = 0;
    const keep = (step: number, typed: string, c: AgentColor, h: Harness | undefined, m: string | undefined) => {
        if (step > STEP.computer) return;
        const mine = ++keeping;
        props.agent.calls.keepOnboarding({ step, name: typed, color: c, harness: h ?? null, model: m ?? null }).then(
            () => mine === keeping && setKeepError(null),
            (e) => mine === keeping && setKeepError(errorMessage(e)),
        );
    };
    createEffect(on([wizard.currentStep, props.name, props.color, props.harness, props.model], ([step, typed, c, h, m]) => keep(step, typed, c, h, m), { defer: true }));

    // the speaker glides when a step's content re-centers the column, instead of jumping
    let above: HTMLDivElement | undefined;
    let speakerEl: HTMLDivElement | undefined;
    onMount(() => {
        if (above) onCleanup(glideWhenRecentered(above, () => speakerEl));
    });

    return (
        <div class={styles.flow}>
            <Show when={props.onCancel}>
                {(cancel) => (
                    <PaperButton icon variant="text" class={styles.cancel} aria-label="Cancel" title="Cancel" onClick={() => cancel()()}>
                        close
                    </PaperButton>
                )}
            </Show>
            <div ref={above} class={styles.above} />
            <Show when={speakerShown()}>
                <div ref={speakerEl} class={styles.speaker} classList={{ [styles.leaving!]: leaving() }}>
                    <Face face={props.face} size={AGENT_FACE_PX} frame="sphere" hologram color={props.color()} skin={skinFor(name())} />
                    <div
                        class={styles.bubble}
                        classList={{
                            [styles.hidden!]: !props.speaker.shown(),
                            // nothing said yet: fold the bubble away so the face stands alone
                            [styles.folded!]: !props.speaker.shown() && props.speaker.segments().length === 0,
                        }}
                        aria-live="polite"
                    >
                        {/* by place: the segment being typed grows in place, it isn't built again per character */}
                        <Index each={props.speaker.segments()}>
                            {(seg) => <>{seg().br ? <br /> : seg().bold ? <strong>{seg().text}</strong> : seg().text}</>}
                        </Index>
                        {/* the rest of the line, laid out where it will be typed, so no word moves as it's written */}
                        <span class={styles.untyped} aria-hidden="true">
                            <Index each={props.speaker.rest()}>
                                {(seg) => <>{seg().br ? <br /> : seg().bold ? <strong>{seg().text}</strong> : seg().text}</>}
                            </Index>
                        </span>
                    </div>
                </div>
            </Show>

            <PaperWizardStep
                class={styles.step}
                name="Name"
                index={STEP.name}
                canProceed={ready()}
                onNext={() => {
                    if (props.agents.several()) return;
                    wizard.setCurrentStep(STEP.brain);
                    return false;
                }}
            >
                <Reveal when={revealed()} centered>
                    <PaperInput
                        ref={(el) => queueMicrotask(() => el.focus())}
                        label="Name"
                        value={props.name()}
                        onInput={(e) => props.setName(e.currentTarget.value)}
                        maxLength={LIMITS.name}
                    />
                    <ColorPicker value={props.color()} onPick={props.setColor} />
                    {/* say why Next waits */}
                    <Show when={props.name().length === 0}>
                        <PaperText preset="hint">Type a name to continue.</PaperText>
                    </Show>
                </Reveal>
            </PaperWizardStep>

            <PaperWizardStep class={styles.step} name="Where it runs" index={STEP.place} canProceed={ready()} onNext={moveIn}>
                <Reveal when={revealed()}>
                    <PaperSelector name="place" value={place()} onValueChange={(v) => setPlace(String(v))}>
                        <For each={props.agents.computers().map((c) => c.id)}>
                            {(id) => {
                                const c = createMemo<AgentsComputer>((last) => props.agents.computer(id) ?? last!);
                                return (
                                    <PaperSelectorItem value={id} icon={c().icon} disabled={!canRun(id)} description={whyNot(c())}>
                                        {c().name}
                                    </PaperSelectorItem>
                                );
                            }}
                        </For>
                    </PaperSelector>
                </Reveal>
            </PaperWizardStep>

            <PaperWizardStep class={styles.step} name="Brain" index={STEP.brain} canProceed={ready()}>
                <Reveal when={revealed()}>
                    <PaperSelector name="harness" value={props.harness()} onValueChange={(v) => props.setHarness(v as Harness)}>
                        <For each={HARNESSES}>
                            {(h) => (
                                <PaperSelectorItem value={h} icon={<BrainLogo harness={h} />} description={`${BRAINS[h].description} · ${brainCli(h)}`}>
                                    {BRAINS[h].name}
                                </PaperSelectorItem>
                            )}
                        </For>
                    </PaperSelector>
                    <PaperText preset="hint">
                        You can change this later.
                    </PaperText>
                    {/* say why Next waits */}
                    <Show when={props.agent.hydration() === "failed"}>
                        <PaperError title="Couldn't reach the Agent service" error={props.agent.error()} action={{ label: "Try again", onClick: () => void props.agent.hydrate() }} />
                    </Show>
                </Reveal>
            </PaperWizardStep>

            <PaperWizardStep class={styles.step} name="Sign in" index={STEP.signIn} canProceed={ready()}>
                <Reveal when={revealed()}>
                    <Show when={props.harness()}>
                        {(h) => (
                            <>
                                <PaperSectionHeader title={BRAINS[h()].name} role="heading" aria-level={2} />
                                {/* one card: the header's inset is the card's, so the line, the sign-in and the buttons all start where its title does */}
                                <PaperCard padding="sixfourths" gap="full">
                                    <Show when={brainReady() || brain()?.phase === "installed" || (brain()?.phase === "none" && brain()?.found)}>
                                        <PaperText preset="hint">{brainLine(h(), brain()!, props.agent.where())}</PaperText>
                                    </Show>
                                    {/* only while there's something to show: an empty one would still take a gap */}
                                    <Show when={brain()?.phase !== "ready" && brain()?.phase !== "installed"}>
                                        <BrainStatus agent={props.agent} harness={h()} actions={actions} />
                                    </Show>
                                    <Show when={!["installing", "signing-in", "unsupported"].includes(brain()?.phase ?? "")}>
                                        <BrainButtons agent={props.agent} harness={h()} actions={actions} onProviders={() => setProviders(true)} />
                                    </Show>
                                </PaperCard>
                            </>
                        )}
                    </Show>
                </Reveal>
            </PaperWizardStep>

            <PaperWizardStep class={styles.step} name="Model" index={STEP.model} canProceed={ready()}>
                <Reveal when={revealed()}>
                    <PaperSectionHeader title="Choose a model" role="heading" aria-level={2} />
                    <Show when={(loadedModels(models)?.length ?? 0) >= SEARCH_MODELS_FROM}>
                        <PaperInput label="Search" icon="search" fullWidth placeholder="Model" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
                    </Show>
                    <PaperSelector name="model" value={props.model()} onValueChange={(v) => props.setModel(String(v))}>
                        <PaperSelectorItem value={DEFAULT_MODEL} icon="tune" description="Whatever it's set to use already.">
                            Use {props.harness() ? `${BRAINS[props.harness()!].program}'s` : "its"} default
                        </PaperSelectorItem>
                        <For each={found()}>
                            {(m) => (
                                <PaperSelectorItem value={m.id} description={m.description ?? undefined}>
                                    {m.name}
                                </PaperSelectorItem>
                            )}
                        </For>
                    </PaperSelector>
                    <Show when={models.error()}>
                        {(err) => (
                            <>
                                <PaperError title="Couldn't list the models" error={err()} action={{ label: "Try again", disabled: models.loading(), onClick: () => void models.reload() }} />
                                <PaperText preset="hint">You can pick one later in settings.</PaperText>
                            </>
                        )}
                    </Show>
                </Reveal>
            </PaperWizardStep>

            <PaperWizardStep class={styles.step} name="Computer" index={STEP.computer} canProceed={ready()}>
                <Reveal when={revealed()}>
                    <PaperSelector name="computer" value={props.computer()} onValueChange={(v) => props.setComputer(v as "setup" | "later")}>
                        <Show when={machine().phase !== "unsupported"}>
                            <PaperSelectorItem value="setup" icon="computer" description="A web browser of its own, about 400 MB of storage.">
                                Set up {name()}'s computer
                            </PaperSelectorItem>
                        </Show>
                        <PaperSelectorItem value="later" icon="schedule" description="You can set this up at any time later.">
                            Not yet
                        </PaperSelectorItem>
                    </PaperSelector>
                    <Show when={machine().phase === "unsupported"}>
                        <PaperText preset="hint">
                            {props.agent.isThis() ? "This computer" : props.agent.where()} can't run mine yet: {machine().error}
                        </PaperText>
                    </Show>
                </Reveal>
            </PaperWizardStep>

            {/* always there, so the computer's step is never taken for the last one before it's answered */}
            <PaperWizardStep class={styles.step} name="Finish" index={STEP.last} canProceed={ready()}>
                {/* "Not yet": Finish saves, and a refused save says why here, clear of Finish, which tries it again */}
                <Show when={props.computer() === "later" && props.saveError()}>
                    {(err) => <PaperError alert title="Couldn't save the settings" error={err()} />}
                </Show>
                <Show when={props.computer() === "setup"}>
                    <Show when={revealed()}>
                        <div class={styles.install}>
                            <PaperSectionHeader title={`Setting up ${name()}'s computer`} role="heading" aria-level={2} />
                            <Switch>
                                <Match when={props.saveError()}>
                                    {(err) => <PaperError alert title="Couldn't start the setup" error={err()} action={{ label: "Try again", disabled: props.saving(), onClick: () => void props.save() }} />}
                                </Match>
                                <Match when={true}>
                                    <SetupProgress computer={machine()} retry={{ label: "Try again", disabled: props.saving(), onClick: () => void props.save() }} />
                                    <Show when={machine().phase === "failed" || machine().phase === "unsupported"}>
                                        <PaperFlex direction="row">
                                            <PaperButton variant="text" onClick={props.onDone}>
                                                Chat without it for now
                                            </PaperButton>
                                        </PaperFlex>
                                    </Show>
                                </Match>
                            </Switch>
                        </div>
                    </Show>
                </Show>
            </PaperWizardStep>
            {/* the answers so far aren't kept: the meeting goes on, but leaving it now starts it over */}
            <Show when={wizard.currentStep() <= STEP.computer && keepError()}>
                {(err) => (
                    <PaperError
                        title="Couldn't keep your answers so far"
                        error={err()}
                        action={{ label: "Try again", onClick: () => keep(wizard.currentStep(), props.name(), props.color(), props.harness(), props.model()) }}
                    />
                )}
            </Show>
            <div class={styles.below} />
            <Providers agent={props.agent} open={providers()} onClose={() => setProviders(false)} />
        </div>
    );
}

function Reveal(props: { when: boolean; centered?: boolean; children: JSX.Element }) {
    return (
        <Show when={props.when}>
            <div class={styles.reveal} classList={{ [styles.centered!]: props.centered }}>
                {props.children}
            </div>
        </Show>
    );
}
