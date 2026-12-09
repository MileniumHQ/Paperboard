import { createMemo, createUniqueId, For, Show } from "solid-js";
import { PaperSelectMenu, PaperSelectMenuItem } from "../../components/PaperSelectMenu";

/** A paired computer as a panel knows it (PaperAPI's everywhere()). */
export interface PaperComputerOption {
    id: string;
    name: string;
    /** what kind it is, as PaperAPI says it */
    icon: string;
    /** only a connected one can be chosen */
    status: "connecting" | "connected" | "off" | "outdated" | "missing" | "disabled";
}

export interface PaperComputerSelectProps {
    computers: readonly PaperComputerOption[];
    /** the chosen computer's id */
    value: string | undefined;
    onValueChange: (id: string) => void;
    /** @default "Computer" */
    label?: string;
    disabled?: boolean;
    fullWidth?: boolean;
}

const WHY_NOT: Record<Exclude<PaperComputerOption["status"], "connected">, string> = {
    connecting: "Connecting…",
    off: "Off",
    outdated: "Needs an update",
    missing: "Doesn't have this panel yet",
    disabled: "This panel is disabled there",
};

/**
 * Chooses a computer: the one something new runs on, below the new thing's
 * name, or the one a list shows things of, above the list. With one computer
 * there is nothing to choose, so nothing shows.
 */
export function PaperComputerSelect(props: PaperComputerSelectProps) {
    const name = `computer-${createUniqueId()}`;
    // by id, so a computer that changes keeps its row
    const ids = createMemo(() => props.computers.map((computer) => computer.id), undefined, {
        equals: (before, after) => before.join("\n") === after.join("\n"),
    });
    return (
        <Show when={ids().length > 1}>
            <PaperSelectMenu
                name={name}
                label={props.label ?? "Computer"}
                placeholder="Choose a computer"
                fullWidth={props.fullWidth}
                disabled={props.disabled}
                value={props.value ?? ""}
                onValueChange={(id) => props.onValueChange(String(id))}
            >
                <For each={ids()}>
                    {(id) => {
                        const computer = createMemo<PaperComputerOption>((last) => props.computers.find((c) => c.id === id) ?? last!);
                        const status = () => computer().status;
                        return (
                            <PaperSelectMenuItem
                                value={id}
                                icon={computer().icon}
                                disabled={status() !== "connected"}
                                description={status() === "connected" ? undefined : WHY_NOT[status() as keyof typeof WHY_NOT]}
                            >
                                {computer().name}
                            </PaperSelectMenuItem>
                        );
                    }}
                </For>
            </PaperSelectMenu>
        </Show>
    );
}
