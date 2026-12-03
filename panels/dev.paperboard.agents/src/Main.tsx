import { Match, Show, Switch, batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import {
    PaperComputerAway,
    PaperComputerAwayPage,
    PaperError,
    PaperFlex,
    PaperLoader,
    PaperPresence,
    computerAway,
    createPlace,
    showError,
    usePaper,
} from "@mileniumhq/paperui";
import AgentSwitcher from "./AgentSwitcher";
import Workspace from "./Workspace";
import Onboarding from "./onboarding/Onboarding";
import { createAgent, type Agent } from "./lib/agent";
import { NO_ONBOARDING } from "./contract";
import { PANEL_NAME, createAgents, keepLastAgent, lastAgent } from "./lib/agents";
import "./tokens.css";

/**
 * The panel: the agent, met for the first time or chatted with, on whichever
 * paired computer it runs. Nothing waits on this window: closing it leaves
 * the agent, its computer and a running turn with the service.
 */
export default function Main() {
    const agents = createAgents();

    // the computer whose agent is shown; one that comes back or appears later never replaces it
    const [shown, setShown] = createSignal<string | null>(null);
    // the computer a new agent is being met on, while one is
    const [home, setHome] = createSignal<string | null>(null);
    // a new agent was asked for, beside the ones there are
    const [asked, setAsked] = createSignal(false);
    // this window saved the new agent's settings: it keeps the meeting open to show the computer's setup, while any
    // other window goes straight to the chat
    const [mine, setMine] = createSignal(false);
    // the chat fades in after the meeting has faded out; opening a panel that already has an agent shows it at once
    const [metHere, setMetHere] = createSignal(false);

    const show = (computer: string) => {
        keepLastAgent(computer);
        batch(() => {
            setHome(null);
            setAsked(false);
            setMine(false);
            setShown(computer);
        });
    };
    const meet = () => {
        // one left part way is picked up where it is
        const able = agents.homes();
        const draft = (c: (typeof able)[number]) => c.state!.onboarding.step > 0 || c.state!.onboarding.name !== "";
        const at = able.find(draft) ?? able.find((c) => c.isThis) ?? able[0];
        if (at) setHome(at.id);
        return at !== undefined;
    };

    const meetAnother = () => {
        if (meet()) setAsked(true);
    };

    const cancel = () => {
        // the one shown before may have gone with its computer, and the last one leaves only this meeting
        const list = agents.agents();
        const back = list.find((a) => a.computer === shown()) ?? list[0];
        if (!back) return void setAsked(false);
        // its answers go too: the next new agent starts from its name
        meetingAgent()?.calls.keepOnboarding(NO_ONBOARDING).catch((e) => showError("Couldn't clear your answers", e));
        show(back.computer);
    };

    createEffect(
        on([agents.agents, agents.known, agents.homes, mine], ([list, known]) => {
            const at = home();
            if (at !== null && agents.computer(at)) {
                if (mine()) return;
                // it was made in another window, or an agent turned up that wasn't known of
                const made = list.find((a) => a.computer === at) ?? (asked() ? undefined : list[0]);
                if (made) show(made.computer);
                return;
            }
            // its computer was removed
            if (at !== null) {
                batch(() => {
                    setHome(null);
                    setAsked(false);
                    setMine(false);
                });
            }
            const now = shown();
            if (now !== null && list.some((a) => a.computer === now)) return;
            const last = list.find((a) => a.computer === lastAgent());
            if (last) return void setShown(last.computer);
            if (!known) return;
            const next = list.find((a) => agents.computer(a.computer)?.isThis) ?? list.find((a) => agents.computer(a.computer)?.status === "connected") ?? list[0];
            setShown(next?.computer ?? null);
            if (!next) meet();
        }),
    );

    // the agent on screen: the one being met, or the one shown
    const paper = usePaper();
    if (!paper) throw new Error("The panel's page isn't inside a PaperProvider, so its theme isn't known");
    const open = (computer: string): Agent => {
        const agent = createAgent(computer, agents);
        onCleanup(agent.dispose);
        // the agent's browser shows pages in this panel's theme: said once the service is reached, and on each change
        createEffect(
            on([agent.hydration, paper.resolvedTheme], ([hydration, scheme]) => {
                if (hydration !== "ready") return;
                agent.calls.setColorScheme({ scheme }).catch((e) => showError("Couldn't match the agent's browser to your theme", e));
            }),
        );
        return agent;
    };
    const meetingAgent = createMemo(() => {
        const at = home();
        return at === null ? undefined : untrack(() => open(at));
    });
    const shownAgent = createMemo(() => {
        const at = home() === null ? shown() : null;
        return at === null ? undefined : untrack(() => open(at));
    });
    // a meeting that moves to another computer stays as it is while that one is read
    const meeting = createMemo<boolean>((was) => {
        const agent = meetingAgent();
        return agent !== undefined && (was || agent.hydration() === "ready");
    }, false);

    const why = createMemo(() => {
        const at = home() ?? shown();
        return at === null ? null : computerAway(agents.computer(at), PANEL_NAME);
    });
    // where no agent can be met and none is known: this computer's own reason
    const stuck = createMemo(() => (agents.known() && home() === null && shown() === null ? computerAway(agents.computers()[0], PANEL_NAME) : null));
    const other = createMemo(() => agents.agents().find((a) => a.computer !== (home() ?? shown()) && agents.computer(a.computer)?.status === "connected"));
    const leave = () => {
        const next = other();
        if (next) return { label: `Open ${next.name}`, onClick: () => show(next.computer) };
        return agents.homes().length > 0 ? { label: "New agent", onClick: meetAnother } : undefined;
    };
    // saved here, the meeting isn't called off anymore, and only another agent is a way out
    const leaveMeeting = () => {
        if (!mine()) {
            if (asked()) return { label: "Cancel", onClick: cancel };
            const next = agents.homes().find((c) => c.id !== home());
            return next && { label: `Continue on ${next.name}`, onClick: () => setHome(next.id) };
        }
        return other() ? leave() : undefined;
    };
    // with several agents, whose chat this is; the first agent's meeting is the panel itself
    createPlace({ open: () => shownAgent() !== undefined && agents.agents().length > 1, title: () => agents.agents().find((a) => a.computer === shown())?.name ?? "" });
    createPlace({ open: () => home() !== null && asked(), title: () => "New agent", onBack: cancel, canBack: () => !mine() });
    const switcher = (agent: Agent) => (
        <AgentSwitcher agents={agents} shown={agent.computer} onPick={show} onNew={meetAnother} />
    );

    return (
        <Switch
            fallback={
                <PaperFlex center fullHeight padding="double">
                    <PaperLoader loaderStatus="indeterminate" label="Waking up" />
                </PaperFlex>
            }
        >
            <Match when={home() !== null && !meeting() && why()}>{(reason) => <PaperComputerAwayPage why={reason()} leave={leaveMeeting()} />}</Match>
            <Match when={home() !== null && !meeting() && meetingAgent()?.hydration() === "failed"}>
                <Failed agent={meetingAgent()!} />
            </Match>
            <Match when={meeting()}>
                <PaperComputerAway why={why()} leave={leaveMeeting()}>
                    <Onboarding
                        agent={meetingAgent()!}
                        agents={agents}
                        onHome={setHome}
                        onCancel={asked() && !mine() ? cancel : undefined}
                        onSaving={setMine}
                        onDone={() => {
                            setMetHere(true);
                            show(home()!);
                        }}
                    />
                </PaperComputerAway>
            </Match>
            <Match when={stuck()}>{(reason) => <PaperComputerAwayPage why={reason()} />}</Match>
            {/* another agent is another conversation: its views start over */}
            <Match when={shownAgent()} keyed>
                {(agent) => (
                    <Switch
                        fallback={
                            <PaperFlex center fullHeight padding="double">
                                <PaperLoader loaderStatus="indeterminate" label="Waking up" />
                            </PaperFlex>
                        }
                    >
                        {/* read once, it stays as it was last seen while its computer is away */}
                        <Match when={agent.hydration() === "ready" && agent.state.settings}>
                            <PaperComputerAway why={why()} leave={leave()}>
                                <PaperPresence when appear={metHere()} motion="fade">
                                    <PaperFlex fullHeight>
                                        <Workspace agent={agent} switcher={<Show when={agents.several()}>{switcher(agent)}</Show>} />
                                    </PaperFlex>
                                </PaperPresence>
                            </PaperComputerAway>
                        </Match>
                        <Match when={why()}>{(reason) => <PaperComputerAwayPage why={reason()} leave={leave()} />}</Match>
                        <Match when={agent.hydration() === "failed"}>
                            <Failed agent={agent} />
                        </Match>
                    </Switch>
                )}
            </Match>
        </Switch>
    );
}

function Failed(props: { agent: Agent }) {
    return (
        <PaperFlex fullHeight>
            <PaperError fill title="Couldn't reach the Agent service" error={props.agent.error()} action={{ label: "Try again", onClick: () => void props.agent.hydrate() }} />
        </PaperFlex>
    );
}
