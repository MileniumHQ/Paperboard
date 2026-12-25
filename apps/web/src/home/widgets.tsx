// What's in Home's tiles, drawn with PaperUI's own widgets. A clock, a flag and a ring look as v0.5's did.
import {
    getVarCss,
    PaperChart,
    PaperChartLegend,
    PaperIcon,
    PaperWidget,
    PaperWidgetDot,
    PaperWidgetMessage,
    PaperWidgetRows,
    PaperWidgetStat,
    PaperWidgetStats,
    readPaperFileViewDrop,
    showError,
    type PaperChartSegment,
    type PaperColor,
    type PaperFileViewFiles,
    type PaperRole,
} from "@mileniumhq/paperui";
import { createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import styles from "./widgets.module.css";
import type { Node } from "../tree";
import { sizeOf } from "./layout";
import { Children, pick, useView } from "../view";
import { lang } from "../words";

type Part = (props: { node: Node }) => JSX.Element;

/** As in Rust's `component.rs`. */
interface Stat {
    value: string;
    caption: string;
    dot: PaperRole | null;
    dotLabel: string;
    tone: PaperRole | null;
    meter: number | null;
    meterTone: PaperRole;
    label: string;
    hint: string;
}

interface Row {
    key: string;
    label: string;
    code: boolean;
    detail: string;
    picture: string;
    icon: string;
    tone: PaperRole | null;
    hollow: boolean;
    about: string;
    onClick: unknown;
}

interface Share {
    label: string;
    share: number;
    detail: string;
    color: PaperColor | null;
}

interface Trend {
    label: string;
    lines: { label: string; values: number[]; color: PaperColor; detail: string }[];
    span: number;
    fill: boolean;
}

const some = (words: string) => words || undefined;

function StatOf(props: { of: Stat }) {
    const caption = () => (
        <Show when={props.of.dot} fallback={props.of.caption}>
            {(dot) => (
                <span class={styles.dotted}>
                    {props.of.caption}
                    <PaperWidgetDot tone={dot()} />
                    {props.of.dotLabel}
                </span>
            )}
        </Show>
    );
    return (
        <PaperWidgetStat
            role={props.of.label ? "img" : undefined}
            aria-label={some(props.of.label)}
            title={some(props.of.hint)}
            value={props.of.value}
            caption={props.of.caption ? caption() : undefined}
            tone={props.of.tone ?? undefined}
            meter={props.of.meter === null ? undefined : { value: props.of.meter, max: 1, variant: props.of.meterTone }}
        />
    );
}

const TrendOf = (props: { of: Trend; class: string }) => (
    <PaperChart
        type="line"
        class={props.class}
        label={props.of.label}
        series={props.of.lines.map((line) => ({ ...line, detail: some(line.detail) }))}
        min={0}
        max={1}
        span={props.of.span}
        fill={props.of.fill}
    />
);

/** What's left is nobody's color. */
const FREE = `color-mix(in srgb, ${getVarCss("contrast")} 16%, ${getVarCss("surface-raised")})`;

function Ring(props: { node: Node }) {
    const [rows, setRows] = createSignal(3);
    const fits = () => props.node.fits as Share[][];
    const isTall = () => props.node.trend.length > 0;
    const parts = () => fits()[Math.min(rows(), fits().length) - 1] ?? [];
    const segment = ({ label, share, detail, color }: Share): PaperChartSegment => ({ label, value: share, detail, color: color ?? (FREE as PaperColor) });
    // Names that there's no room for are left out whole
    const fit = (box: HTMLDivElement) => {
        const sized = new ResizeObserver(() => {
            const row = box.querySelector("li")?.offsetHeight;
            if (row) setRows(Math.max(1, Math.floor(box.clientHeight / row)));
        });
        sized.observe(box);
        onCleanup(() => sized.disconnect());
    };
    return (
        <div class={styles.usageBody} classList={{ [styles.usageTall]: isTall() }}>
            <div class={styles.usageCharts}>
                <PaperChart class={styles.donut} label={props.node.label} segments={parts().filter((part) => part.color).map(segment)} total={1} thickness={13}>
                    <span class={styles.donutValue}>{props.node.value}</span>
                </PaperChart>
                <For each={props.node.trend as Trend[]}>{(trend) => <TrendOf of={trend} class={styles.trend} />}</For>
            </div>
            <div ref={fit} class={styles.legendBox} aria-hidden="true">
                <PaperChartLegend class={styles.legend} segments={parts().slice(-rows()).map(segment)} total={1} />
            </div>
        </div>
    );
}

/** Files that are let go on it, or chosen after a press. */
function Drop(props: { node: Node }) {
    const view = useView();
    const [isOver, setOver] = createSignal(false);
    const offer = (files: PaperFileViewFiles) => {
        if (files.files.length + files.folders.length) view.act(props.node.onOffer, view.files.offer(files));
    };
    const over = (event: DragEvent) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
    };
    const drop = (event: DragEvent) => {
        setOver(false);
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        // It can only be read during this event
        readPaperFileViewDrop(event.dataTransfer)?.then(offer, (error: Error) => showError(props.node.children, error.message));
    };
    const leave = (event: DragEvent & { currentTarget: HTMLElement }) => event.currentTarget.contains(event.relatedTarget as HTMLElement | null) || setOver(false);
    return (
        <div class={styles.drop} onDragEnter={over} onDragOver={over} onDragLeave={leave} onDrop={drop}>
            <PaperWidget onPress={() => pick(view, "file", props.node.onOffer)} pressLabel={props.node.label}>
                <div class={styles.zone} classList={{ [styles.over]: isOver() }}>
                    <PaperIcon class={styles.dropIcon} symbol={props.node.icon} />
                    <span class={styles.dropLabel}>{props.node.children}</span>
                </div>
            </PaperWidget>
        </div>
    );
}

/** The time of this window. It goes on when a second does, so the hands and the digits agree. */
function Clock(props: { node: Node }) {
    const [now, setNow] = createSignal(new Date());
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
        setNow(new Date());
        timer = setTimeout(tick, 1000 - (Date.now() % 1000));
    };
    tick();
    onCleanup(() => clearTimeout(timer));
    const day = (how: Intl.DateTimeFormatOptions) => now().toLocaleDateString(lang, how);
    const time = () => now().toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" });
    const [weekday, date] = [() => day({ weekday: "long" }), () => day({ month: "long", day: "numeric" })];
    const isWide = () => sizeOf(props.node.size).w > 2;
    return (
        <Show
            when={sizeOf(props.node.size).h > 1}
            fallback={
                <div class={styles.clockDigital} classList={{ [styles.clockWide]: isWide() }}>
                    <time class={styles.clockTime}>{time()}</time>
                    <Show when={isWide()} fallback={<span class={styles.clockDate}>{day({ weekday: "short", month: "short", day: "numeric" })}</span>}>
                        <span class={styles.clockDay}>
                            <span class={styles.clockWeekday}>{weekday()}</span>
                            <span class={styles.clockDate}>{date()}</span>
                        </span>
                    </Show>
                </div>
            }
        >
            <Face now={now()} label={`${time()}, ${weekday()}, ${date()}`} day={`${day({ weekday: "short" }).toLocaleUpperCase(lang)} ${now().getDate()}`} />
        </Show>
    );
}

function Face(props: { now: Date; label: string; day: string }) {
    const minutes = () => props.now.getMinutes() + props.now.getSeconds() / 60;
    const hours = () => (props.now.getHours() % 12) + minutes() / 60;
    const turned = (degrees: number) => `rotate(${degrees} 50 50)`;
    return (
        <div class={styles.clockFace}>
            <svg viewBox="0 0 100 100" role="img" aria-label={props.label}>
                <circle class={styles.faceDisc} cx="50" cy="50" r="48" />
                <For each={Array.from({ length: 60 }, (_, minute) => minute)}>
                    {(minute) => {
                        const isHour = minute % 5 === 0;
                        return <line class={isHour ? styles.faceHourTick : styles.faceTick} x1="50" y1={isHour ? 6 : 6.5} x2="50" y2={isHour ? 13 : 9.5} transform={turned(minute * 6)} />;
                    }}
                </For>
                <text class={styles.faceDay} x="50" y="70" text-anchor="middle">{props.day}</text>
                <line class={styles.handHour} x1="50" y1="50" x2="50" y2="27" transform={turned(hours() * 30)} />
                <line class={styles.handMinute} x1="50" y1="50" x2="50" y2="14" transform={turned(minutes() * 6)} />
                <line class={styles.handSecond} x1="50" y1="58" x2="50" y2="11" transform={turned(props.now.getSeconds() * 6)} />
                <circle class={styles.handPin} cx="50" cy="50" r="2" />
            </svg>
        </div>
    );
}

export const WIDGETS: Record<string, Part> = {
    PaperWidget: (props) => {
        const view = useView();
        const picture = () => view.picture(props.node.picture);
        return (
            <PaperWidget
                title={some(props.node.title)}
                icon={
                    <Show when={props.node.picture} fallback={props.node.icon}>
                        <img src={picture()} alt="" class={styles.picture} />
                    </Show>
                }
                detail={props.node.detail.length ? <span class={styles.dotted}><Children of={props.node.detail} /></span> : undefined}
                action={props.node.action.length ? <Children of={props.node.action} /> : undefined}
                footer={props.node.footer.length ? <For each={props.node.footer}>{(own) => <span class={styles.dotted}><Children of={[own]} /></span>}</For> : undefined}
                onPress={props.node.onPress === null ? undefined : () => view.act(props.node.onPress)}
                pressLabel={some(props.node.pressLabel)}
            >
                <Children of={props.node.children} />
            </PaperWidget>
        );
    },
    PaperWidgetDot: (props) => (
        <span class={styles.dotted}>
            <PaperWidgetDot tone={props.node.tone ?? "none"} />
            {props.node.children}
        </span>
    ),
    PaperWidgetStat: (props) => <StatOf of={props.node as Node & Stat} />,
    PaperWidgetStats: (props) => (
        <PaperWidgetStats role="group" aria-label={some(props.node.label)}>
            <For each={props.node.stats as Stat[]}>{(stat) => <StatOf of={stat} />}</For>
        </PaperWidgetStats>
    ),
    PaperWidgetRows: (props) => {
        const view = useView();
        // The one box holds the picture once it's there, so the row doesn't move
        const words = ({ label, code, picture, icon }: Row) => (
            <span class={styles.named} classList={{ [styles.code]: code }} title={label}>
                <Show when={picture || icon}>
                    <span class={styles.front} aria-hidden="true">
                        <Show when={picture && view.picture(picture)} fallback={<PaperIcon symbol={icon} />}>
                            {(source) => <img src={source()} alt="" />}
                        </Show>
                    </span>
                </Show>
                <span class={styles.name}>{label}</span>
            </span>
        );
        const row = (own: Row) => ({ ...shown(own), label: own.code || own.picture || own.icon ? words(own) : own.label });
        const shown = ({ key, detail, tone, hollow, about, onClick }: Row) => ({
            id: key,
            detail: some(detail),
            tone: tone ?? (hollow ? ("none" as const) : undefined),
            ariaLabel: some(about),
            onClick: onClick === null ? undefined : () => view.act(onClick),
        });
        return <PaperWidgetRows rows={(props.node.rows as Row[]).map(row)} />;
    },
    PaperWidgetMessage: (props) => (
        <PaperWidgetMessage title={props.node.title} description={some(props.node.description)} hint={some(props.node.hint || props.node.description)} tone={props.node.tone ?? undefined}>
            {props.node.children.length ? <Children of={props.node.children} /> : undefined}
        </PaperWidgetMessage>
    ),
    PaperWidgetDrop: Drop,
    PaperWidgetRing: Ring,
    PaperWidgetTrend: (props) => <TrendOf of={props.node as unknown as Trend} class={styles.trendAlone} />,
    PaperClock: (props) => <div class={styles.face}><Clock node={props.node} /></div>,
    PaperStripes: (props) => (
        <div class={styles.flag} role="img" aria-label={props.node.label}>
            <For each={props.node.stripes as string[]}>{(stripe) => <div style={{ background: stripe.startsWith("#") ? stripe : getVarCss(stripe) }} />}</For>
        </div>
    ),
};
