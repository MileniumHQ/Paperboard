import { createMemo, createUniqueId, For, Show } from "solid-js";
import { t } from "../../lang";
import { PaperIcon } from "../../components/PaperIcon";
import { PaperSelectMenu, PaperSelectMenuItem } from "../../components/PaperSelectMenu";
import type { PaperSymbol } from "../../symbols";

/** A paired computer as a panel knows it (PaperAPI's everywhere()). */
export interface PaperComputerOption {
    id: string;
    name: string;
    /** what kind it is, as PaperAPI says it */
    icon: PaperSymbol;
    /** only a connected one can be chosen */
    status: "connecting" | "connected" | "off" | "outdated" | "missing" | "disabled";
}

export interface PaperComputerSelectProps {
    computers: readonly PaperComputerOption[];
    /** the chosen computer's id */
    value: string | undefined;
    onValueChange: (id: string) => void;
    /** "Computer", in the person's language, by default */
    label?: string;
    disabled?: boolean;
    fullWidth?: boolean;
}

const whyNot = (status: Exclude<PaperComputerOption["status"], "connected">): string =>
    ({
        connecting: t("computerSelect.connecting"),
        off: t("computerSelect.off"),
        outdated: t("computerSelect.outdated"),
        missing: t("computerSelect.missing"),
        disabled: t("computerSelect.disabled"),
    })[status];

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
                label={props.label ?? t("computerSelect.label")}
                placeholder={t("computerSelect.placeholder")}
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
                                icon={<PaperIcon symbol={computer().icon} />}
                                disabled={status() !== "connected"}
                                description={status() === "connected" ? undefined : whyNot(status() as Exclude<PaperComputerOption["status"], "connected">)}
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
