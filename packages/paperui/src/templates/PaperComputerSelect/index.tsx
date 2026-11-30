import { createMemo, createUniqueId, For, Show, type JSX } from "solid-js";
import { PaperFlex } from "../PaperFlex";
import { PaperIcon } from "../../components/PaperIcon";
import { PaperList, PaperListItem } from "../../components/PaperList";
import { PaperText } from "../../components/PaperText";

/** A computer's icon, the same wherever one is shown: this one is a computer, another its name's first two letters. */
export function computerIcon(computer: { name?: string; isThis?: boolean }): JSX.Element | string {
    if (computer.isThis) return "computer";
    return <PaperIcon monogram>{(computer.name || "C").trim().slice(0, 2).toUpperCase()}</PaperIcon>;
}

/** A paired computer as a panel knows it (PaperAPI's everywhere()). */
export interface PaperComputerOption {
    id: string;
    name: string;
    /** the one the page is connected to */
    isThis: boolean;
    /** only a connected one can be chosen */
    status: "connecting" | "connected" | "off" | "outdated" | "missing";
}

export interface PaperComputerSelectProps {
    computers: readonly PaperComputerOption[];
    /** the chosen computer's id */
    value: string | undefined;
    onValueChange: (id: string) => void;
    /** The heading over the list. @default "Computer" */
    label?: string;
    disabled?: boolean;
}

const WHY_NOT: Record<Exclude<PaperComputerOption["status"], "connected">, string> = {
    connecting: "Connecting…",
    off: "Off",
    outdated: "Needs an update",
    missing: "Doesn't have this panel",
};

/**
 * Which computer something new runs on, as a list below its name. With one
 * computer there is nothing to choose, so nothing shows.
 */
export function PaperComputerSelect(props: PaperComputerSelectProps) {
    const name = `computer-${createUniqueId()}`;
    const label = () => props.label ?? "Computer";
    // by id, so a computer that changes keeps its row
    const ids = createMemo(() => props.computers.map((computer) => computer.id), undefined, {
        equals: (before, after) => before.join("\n") === after.join("\n"),
    });
    return (
        <Show when={ids().length > 1}>
            <PaperFlex direction="column" gap="half" fullWidth>
                <PaperText preset="section">{label()}</PaperText>
                <PaperList
                    standalone
                    scrollable={false}
                    name={name}
                    role="radiogroup"
                    aria-label={label()}
                    value={props.value ?? ""}
                    onValueChange={(id) => props.onValueChange(String(id))}
                >
                    <For each={ids()}>
                        {(id) => {
                            const computer = createMemo<PaperComputerOption>((last) => props.computers.find((c) => c.id === id) ?? last!);
                            // a computer that keeps its name keeps its icon
                            const shownName = createMemo(() => computer().name);
                            const isThis = createMemo(() => computer().isThis);
                            const status = createMemo(() => computer().status);
                            return (
                                <PaperListItem
                                    value={id}
                                    icon={computerIcon({ name: shownName(), isThis: isThis() })}
                                    disabled={props.disabled || status() !== "connected"}
                                    description={status() === "connected" ? undefined : WHY_NOT[status() as keyof typeof WHY_NOT]}
                                >
                                    {shownName()}
                                </PaperListItem>
                            );
                        }}
                    </For>
                </PaperList>
            </PaperFlex>
        </Show>
    );
}
