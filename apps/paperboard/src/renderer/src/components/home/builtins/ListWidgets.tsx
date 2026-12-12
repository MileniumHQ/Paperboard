import { PaperButton, PaperWidget, PaperWidgetMessage, PaperWidgetRows, type PaperWidgetRow, sameData } from "@mileniumhq/paperui";
import { type Component, createMemo, Show } from "solid-js";
import type { BuiltinWidgetProps } from "./types";
import { type PanelRunState, panelRunState, widgetTitle } from "./systemFigures";
import { useUsage } from "./usageStore";
import { t } from "../../../../../shared/lang";

const runLabel = (state: PanelRunState): string =>
    ({
        running: t("widgets.panelRunning"),
        stopped: t("widgets.panelStopped"),
        "no-service": t("widgets.panelNoService"),
        unknown: "",
    })[state];

// a running service is green; a stopped one is hollow; a panel with no
// service, or a state not known yet, has no dot to show
const RUN_TONE: Record<PanelRunState, PaperWidgetRow["tone"]> = {
    running: "success",
    stopped: "none",
    "no-service": undefined,
    unknown: undefined,
};

// Every panel on one computer, with whether its service is running; pressing
// one opens it.
export const Panels: Component<BuiltinWidgetProps> = (props) => {
    const usage = useUsage(() => props.computerId, () => props.visible);
    // usage is polled every few seconds; a poll that finds the same panels
    // running changes nothing, so it redraws nothing
    const live = createMemo<ReadonlySet<string> | null>(
        () => {
            const state = usage.state();
            return state.kind === "ready"
                ? new Set(state.report.groups.filter((g) => g.kind === "panel" && g.memoryBytes > 0).map((g) => g.id))
                : null;
        },
        null,
        { equals: sameData },
    );
    const rows = createMemo((): PaperWidgetRow[] =>
        (props.panels ?? []).map((panel) => {
            const state = panelRunState(!!panel.service, live(), panel.id);
            const open = props.onOpenPanel;
            return {
                id: panel.id,
                label: panel.name,
                detail: runLabel(state) || undefined,
                tone: RUN_TONE[state],
                ariaLabel: runLabel(state) ? t("widgets.openRowState", { name: panel.name, state: runLabel(state).toLowerCase() }) : t("widgets.openRow", { name: panel.name }),
                onClick: open ? () => open(panel.id) : undefined,
            };
        }),
    );
    return (
        <PaperWidget title={widgetTitle(t("widgets.panels.name"), props)} icon="dashboard" detail={props.panels ? String(props.panels.length) : undefined} aria-busy={!props.panels && !props.panelsFailed}>
            <Show
                when={props.panels}
                fallback={
                    <Show when={props.panelsFailed}>
                        <PaperWidgetMessage title={t("widgets.panelsFailed")} description={t("widgets.didntAnswer", { name: props.computerName })} tone="danger">
                            <PaperButton size="tiny" onClick={props.onRetryPanels}>{t("common.retry")}</PaperButton>
                        </PaperWidgetMessage>
                    </Show>
                }
            >
                {(panels) => (
                    <Show when={panels().length > 0} fallback={<PaperWidgetMessage title={t("widgets.noPanels")} description={t("widgets.noPanelsHint", { name: props.computerName })} />}>
                        <PaperWidgetRows rows={rows()} />
                    </Show>
                )}
            </Show>
        </PaperWidget>
    );
};

// Every paired computer, online or not; pressing one opens it.
export const Computers: Component<BuiltinWidgetProps> = (props) => {
    const online = (id: string) => {
        const computer = props.computers.find((c) => c.id === id);
        return !!computer && (computer.isLocal || computer.status?.connected !== false);
    };
    const rows = createMemo((): PaperWidgetRow[] =>
        props.computers.map((computer) => {
            const up = online(computer.id);
            const open = props.onOpenComputer;
            return {
                id: computer.id,
                label: computer.name,
                detail: up ? t("widgets.online") : t("widgets.offline"),
                tone: up ? "success" : "none",
                ariaLabel: t("widgets.openRowState", { name: computer.name, state: up ? t("widgets.onlineState") : t("widgets.offlineState") }),
                onClick: open ? () => open(computer.id) : undefined,
            };
        }),
    );
    return (
        <PaperWidget
            title={t("widgets.computers.name")}
            icon="computer"
            detail={t("widgets.computersOnline", { online: props.computers.filter((c) => online(c.id)).length, total: props.computers.length })}
        >
            <PaperWidgetRows rows={rows()} />
        </PaperWidget>
    );
};
