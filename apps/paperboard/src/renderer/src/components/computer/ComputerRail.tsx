import type { ComputerIcon } from "@mileniumhq/paperapi";
import type { JSX } from "solid-js";
import { For, Show } from "solid-js";
import {
    PaperRail,
    PaperRailItem,
    PaperRailAction,
    PaperSeparator,
} from "@mileniumhq/paperui";
import styles from "./ComputerRail.module.css";

import type { AppUpdateState } from "../../../../shared/appUpdate";

interface ComputerRailProps {
    updateState?: AppUpdateState;
    showUpdate?: boolean;
    onOpenUpdate?: () => void;
    computers: {
        id: string;
        name: string;
        host: string;
        via?: string;
        icon: ComputerIcon;
        isLocal?: boolean;
    }[];
    value: string;
    onSelect: (val: string) => void;
    onAdd: () => void;
    onComputerContextMenu?: (compId: string, e: MouseEvent) => void;
    /** the listed computers' ids, in the order they were dragged into */
    onReorder?: (ids: string[]) => void;
    /** the computer list didn't load: the rail shows This Computer, says so, and offers a retry */
    loadFailed?: boolean;
    onRetryLoad?: () => void;
    /** the phone layout's open page covers the rail */
    inert?: boolean;
}

// Left rail: Home ("__home"), computers (drag to reorder), add-computer action, settings entry ("__settings")
const ComputerRail = (props: ComputerRailProps): JSX.Element => {
    return (
        <PaperRail
            class={styles.rail}
            inert={props.inert}
            name="computer-selection"
            value={props.value}
            onValueChange={(val) => props.onSelect(String(val))}
            onReorder={(ids) => props.onReorder?.(ids)}
        >
            <PaperRailItem value="__home" icon="home" label="Home" />
            <PaperSeparator class={styles.separator} />
            <For each={props.computers}>
                {(comp) => (
                    <PaperRailItem
                        value={comp.id}
                        icon={comp.icon}
                        label={comp.via ? comp.name : `${comp.name} (${comp.host})`}
                        reorderable
                        onContextMenu={(e: MouseEvent) => props.onComputerContextMenu?.(comp.id, e)}
                    />
                )}
            </For>
            <PaperRailAction
                icon="add"
                label="Add Computer"
                onClick={() => props.onAdd()}
            />
            <Show when={props.loadFailed}>
                <PaperRailAction
                    icon="refresh"
                    label="Couldn't load computers. Retry"
                    onClick={() => props.onRetryLoad?.()}
                />
            </Show>
            <PaperRailItem
                value="__settings"
                icon="settings"
                label="Settings"
                class={styles.foot}
            />
            <Show when={props.showUpdate && ["ready", "failed", "manual"].includes(props.updateState?.status ?? "")}>
                <PaperRailAction
                    icon="browser_updated"
                    class={`${styles.updateAction} ${props.updateState?.status === "failed" ? styles.updateFailed : styles.updateAvailable}`}
                    label={props.updateState?.status === "failed" ? "Paperboard update failed" : "Paperboard update available"}
                    onClick={() => props.onOpenUpdate?.()}
                />
            </Show>
        </PaperRail>
    );
};

export default ComputerRail;
