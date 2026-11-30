// The agents of every paired computer: each computer has at most one, and its
// service owns it. This knows where each is and which one this window shows.

import { createMemo, createSignal, onCleanup } from "solid-js";
import { everywhere, type PanelComputer } from "@mileniumhq/paperapi";
import { keepUnchanged } from "@mileniumhq/paperui";
import { createStateSignal } from "@mileniumhq/paperui/headless";
import { agentsContract, type AgentColor, type AiState } from "../contract";

/** the panel's name, where one is said */
export const PANEL_NAME = "Agent";

export type AgentsComputer = PanelComputer<AiState>;

/** An agent, as the switcher names it. */
export interface PlacedAgent {
    /** its computer's id */
    computer: string;
    computerName: string;
    name: string;
    color: AgentColor;
}

const LAST_KEY = "agents:last";

/** the agent this window showed last, by its computer; a page without storage starts at this computer's */
export function lastAgent(): string | null {
    try {
        return localStorage.getItem(LAST_KEY);
    } catch {
        return null; // quiet: the page only starts at this computer's agent
    }
}
export function keepLastAgent(computer: string) {
    try {
        localStorage.setItem(LAST_KEY, computer);
    } catch {
        // quiet: the page only starts at this computer's agent
    }
}

export type Agents = ReturnType<typeof createAgents>;

export function createAgents() {
    const all = everywhere(agentsContract);
    onCleanup(all.dispose);
    const [computers, setComputers] = createStateSignal<readonly AgentsComputer[]>(all.computers());
    all.subscribe((next) => setComputers(next));
    // the list of computers is in, and this one answered or said why it can't
    const [listed, setListed] = createSignal(false);
    const heard = () => setListed(true);
    all.ready().then(heard, heard); // quiet: the computer's own entry says why

    const agents = createMemo<PlacedAgent[]>(
        (before) =>
            keepUnchanged(
                before,
                computers().flatMap(({ id, name, state }) => (state?.settings ? [{ computer: id, computerName: name, name: state.settings.name, color: state.settings.color }] : [])),
            ),
        [],
    );

    return {
        computers,
        /** by its id; this computer's is known as "local" until its own is read */
        computer: (id: string) => computers().find((c) => c.id === id) ?? (id === "local" ? computers().find((c) => c.isThis) : undefined),
        several: createMemo(() => computers().length > 1),
        /** the agents there are, this computer's first; one whose computer is off is as it was last seen */
        agents,
        /** every computer answered, or it's known that it can't: which agents there are, and which meeting was left part way, stands */
        known: createMemo(() => listed() && computers().every((c) => c.status !== "connecting" || c.error !== undefined)),
        /** the computers a new agent can run on */
        homes: createMemo(() => computers().filter((c) => c.status === "connected" && c.state && !c.state.settings)),
    };
}
