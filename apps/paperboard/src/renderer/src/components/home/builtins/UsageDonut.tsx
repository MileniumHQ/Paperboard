import { PaperButton, PaperChart, PaperChartLegend, PaperWidget, PaperWidgetMessage, PaperWidgetStat, formatBytes, type PaperChartSegment } from "@mileniumhq/paperui";
import { type Component, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { BuiltinWidgetProps } from "./types";
import { oneCellCaption, retryTile, widgetTitle } from "./systemFigures";
import { USAGE_HISTORY_SAMPLES, useUsage } from "./usageStore";
import { fitChart, type Segment, usageChart, usedFraction, type UsageMetric } from "./usageSegments";
import { formatPercent } from "@mileniumhq/paperapi/strings";
import styles from "./Builtins.module.css";
import { t } from "../../../../../shared/lang";

// the legend has room for one figure per row; the ring's tooltip adds CPU
const toChart = (segment: Segment, withCpu = true): PaperChartSegment => ({
    label: segment.label,
    value: segment.fraction,
    color: segment.color,
    detail: withCpu && segment.cpu ? `${segment.detail} · ${segment.cpu} CPU` : segment.detail,
});

// How much of a computer's CPU or memory each panel, Paperboard, and
// everything else uses, as a ring around what's in use.
const UsageDonut: Component<BuiltinWidgetProps & { metric: UsageMetric }> = (props) => {
    const usage = useUsage(() => props.computerId, () => props.visible);
    const title = () => (props.metric === "cpu" ? t("widgets.cpu.name") : t("widgets.memory.name"));
    const tall = () => props.size.h > 1;
    const chart = createMemo(() => {
        const state = usage.state();
        return state.kind === "ready" ? usageChart(state.report, props.metric, props.panelName) : null;
    });
    const [rows, setRows] = createSignal(3);
    // the ring and the legend name the same slices
    const fitted = createMemo(() => {
        const c = chart();
        return c ? fitChart(c, rows()) : null;
    });
    const slices = () => (fitted()?.ring ?? []).map((segment) => toChart(segment));
    // the legend names as many of the largest users as its box has rows
    // for, then "Free"; the rest are one "Others" row and slice.
    // CPU and Memory pick them alike, so the two cards name the same owners.
    // A box with room for one row shows "Free" alone, never half of two.
    const fitLegend = (box: HTMLDivElement) => {
        const observer = new ResizeObserver(() => {
            // layout heights, both: Home may draw the tile scaled
            const row = box.querySelector("li")?.offsetHeight;
            if (row) setRows(Math.max(1, Math.floor(box.clientHeight / row)));
        });
        observer.observe(box);
        onCleanup(() => observer.disconnect());
    };
    const legend = () => (fitted()?.legend ?? []).map((segment) => toChart(segment, false));
    // how the share in use has moved while the widget was watched
    const trend = () =>
        usage.history().map((report) => usedFraction(report, props.metric)).filter((used): used is number => used !== null);
    const summary = () => {
        const state = usage.state();
        if (state.kind !== "ready") return "";
        if (props.metric === "memory") {
            // what's in use is in the ring and the legend; the header says out of what
            return t("widgets.memoryTotal", { size: formatBytes(state.report.memory.totalBytes) });
        }
        const cores = state.report.cpu?.cores;
        return cores ? t("widgets.cores", { count: cores }) : "";
    };
    const label = () => {
        const c = chart();
        const what = t("widgets.usageOn", { name: title(), computer: props.computerName });
        return c ? t("widgets.usageLabel", { what, used: formatPercent(c.used), free: formatPercent(c.free.fraction) }) : what;
    };

    const used = () => chart()?.used;
    const unavailable = () => {
        const state = usage.state();
        return state.kind === "unavailable" ? state.message : undefined;
    };

    return (
        <PaperWidget
            title={widgetTitle(title(), props)}
            icon={props.metric === "cpu" ? "memory" : "memory_alt"}
            detail={props.size.w > 1 ? summary() : undefined}
            aria-busy={usage.busy()}
            {...retryTile(props.size.w === 1, unavailable() !== undefined, usage.retry)}
        >
            <Show
                when={!unavailable()}
                fallback={
                    <PaperWidgetMessage title={t("widgetTile.unavailable")} description={unavailable()} hint={unavailable()} tone="warning">
                        <Show when={props.size.w > 1}>
                            <PaperButton size="tiny" onClick={usage.retry}>{t("common.retry")}</PaperButton>
                        </Show>
                    </PaperWidgetMessage>
                }
            >
                {/* one cell: the share in use, as a figure and a bar */}
                <Show
                    when={props.size.w > 1}
                    fallback={
                        <Show when={used() !== undefined}>
                            <PaperWidgetStat
                                role="img"
                                aria-label={label()}
                                value={formatPercent(used() ?? 0)}
                                caption={oneCellCaption(summary() || undefined, props)}
                                meter={{ value: used() ?? 0, max: 1, variant: (used() ?? 0) > 0.9 ? "danger" : "primary" }}
                            />
                        </Show>
                    }
                >
                    <div class={styles.usageBody} classList={{ [styles.usageTall]: tall() }}>
                        {/* a square tile has room to show the last two minutes beside the ring */}
                        <div class={styles.usageCharts}>
                            <PaperChart class={styles.donut} label={label()} segments={slices()} total={1} thickness={13}>
                                <span class={styles.donutValue}>{used() !== undefined ? formatPercent(used() ?? 0) : ""}</span>
                            </PaperChart>
                            <Show when={tall()}>
                                <PaperChart
                                    type="line"
                                    class={styles.trend}
                                    label={t("widgets.usageTrend", { name: title() })}
                                    series={[{ label: t("widgets.now"), values: trend(), detail: used() !== undefined ? formatPercent(used() ?? 0) : undefined }]}
                                    min={0}
                                    max={1}
                                    span={USAGE_HISTORY_SAMPLES}
                                    fill
                                />
                            </Show>
                        </div>
                        <div ref={fitLegend} class={styles.legendBox} aria-hidden="true">
                            <PaperChartLegend class={styles.legend} segments={legend()} total={1} />
                        </div>
                    </div>
                </Show>
            </Show>
        </PaperWidget>
    );
};

export default UsageDonut;
