// With several computers there can be an agent on each: the button beside the
// face lists them, and a new one, where a computer has none yet.

import { For, Show } from "solid-js";
import { PaperButton, PaperContextMenu, PaperContextMenuItem, useContextMenuState } from "@mileniumhq/paperui";
import type { Agents } from "./lib/agents";

export default function AgentSwitcher(props: { agents: Agents; shown: string; onPick: (computer: string) => void; onNew: () => void }) {
    const menu = useContextMenuState();
    const pick = (then: () => void) => {
        menu.close();
        then();
    };
    return (
        <Show when={props.agents.agents().length > 1 || props.agents.homes().length > 0}>
            <PaperButton icon variant="text" aria-label="Agents" title="Agents" onClick={(e) => menu.openBelow(e.currentTarget)}>
                group
            </PaperButton>
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={() => menu.close()}>
                <For each={props.agents.agents()}>
                    {(agent) => (
                        <PaperContextMenuItem
                            icon={props.agents.computer(agent.computer)?.icon}
                            description={agent.computerName}
                            checked={agent.computer === props.shown}
                            onClick={() => pick(() => agent.computer !== props.shown && props.onPick(agent.computer))}
                        >
                            {agent.name}
                        </PaperContextMenuItem>
                    )}
                </For>
                <Show when={props.agents.homes().length > 0}>
                    <PaperContextMenuItem icon="add" onClick={() => pick(props.onNew)}>
                        New agent
                    </PaperContextMenuItem>
                </Show>
            </PaperContextMenu>
        </Show>
    );
}
