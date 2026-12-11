import {
    PaperButton,
    PaperCard,
    PaperChip,
    PaperIcon,
    PaperList,
    PaperListItem,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperText,
    getVarCss,
    createRead,
} from "@mileniumhq/paperui";
import { type Component, createMemo, createSignal, For, Index, type JSX, onCleanup, onMount, Show } from "solid-js";
import {
    getWidgetChoices,
    parseWidgetSize,
    type PanelItem,
    type WidgetChoice,
    type WidgetDeclaration,
    type WidgetOptionValues,
    type WidgetSize,
} from "@mileniumhq/paperapi";
import type { ComputerInfo } from "../../lib/shell";
import PanelIcon from "../computer/PanelIcon";
import type { LoadQueue } from "../../lib/loadQueue";
import { BuiltinView, builtinWidget, builtinWidgets } from "./builtins";
import { namesComputer } from "./builtins/systemFigures";
import PanelWidgetFrame, { type FrameFacts } from "./PanelWidgetFrame";
import paperboardIcon from "../../assets/Paperboard.png";
import styles from "./Home.module.css";
import { t } from "../../../../shared/lang";

/** One widget, at one size, ready to place. */
export type LibraryEntry = {
    computerId: string;
    widget: WidgetDeclaration;
    size: string;
    /** where it comes from, as people know it: "Paperboard" or the panel's name */
    sourceName: string;
    /** what the gallery's dropdowns say, when the widget declares options */
    options?: WidgetOptionValues;
} & ({ source: "builtin" } | { source: "panel"; panelId: string });

export function sizeLabel(size: string): string {
    return size.replace("x", "×");
}

// a preview is the real widget, scaled to fill the card's width
// (PREVIEW_WIDTH) with cells no bigger than PREVIEW_CELL
const PREVIEW_CELL = 88;
const PREVIEW_WIDTH = 252;

type Source = { key: "paperboard"; kind: "builtin" } | { key: string; kind: "panel"; panelId: string };

export interface WidgetLibraryProps {
    computers: ComputerInfo[];
    panelsByComputer: Record<string, PanelItem[]>;
    panelsLoadFailed: Record<string, boolean>;
    full: boolean;
    /** Home is on screen; hidden previews stop ticking and polling */
    visible: boolean;
    /** Home's cell size, so a preview is drawn exactly as it will look */
    cell: number;
    inset: number;
    queue: LoadQueue;
    panelName: (computerId: string, panelId: string) => string;
    frameFacts: (computerId: string, panelId: string) => FrameFacts;
    onRetry: (computerId: string) => void;
    onStartDrag: (entry: LibraryEntry, event: PointerEvent) => void;
    onAdd: (entry: LibraryEntry) => void;
    onDone: () => void;
    /** the Done button, which takes focus when the gallery opens */
    doneRef?: (el: HTMLButtonElement) => void;
    /** the room the gallery takes from Home's right edge, in px */
    onWidth?: (px: number) => void;
    /** shown in a phone's sheet: it fills the sheet, and widgets are held to be placed */
    sheet?: boolean;
}

// The widget gallery, floating on the right while Home is being edited:
// first where widgets come from (Paperboard, then each panel), then that
// source's widgets as live previews. Pick a size, then drag a preview onto
// Home or press it to drop it in the first free spot. With one source
// there is nothing to choose, so its widgets are shown straight away.
//
// Paperboard is one across the computers, so a panel is listed once,
// whichever computers have it, and a widget's choices are what all of them
// offer as one list. The tile is placed on the computer that has what was
// chosen; nothing asks which computer.
const WidgetLibrary: Component<WidgetLibraryProps> = (props) => {
    const [openKey, setOpenKey] = createSignal<string | null>(null);
    const localId = () => props.computers.find((c) => c.isLocal)?.id ?? props.computers[0]?.id ?? "local";

    // The panels keep their objects across refreshes, and the lists below
    // are walked over panel ids, not over sources made afresh: a refresh
    // then leaves each row and card (its preview, its chosen size and
    // options) as it was.
    const widgetPanels = (computerId: string): PanelItem[] =>
        (props.panelsByComputer[computerId] ?? []).filter((panel) => (panel.widgets?.length ?? 0) > 0);
    /** each panel with widgets, once, in the order the computers list them, this one first */
    const panelIds = createMemo(() => [...new Set(props.computers.flatMap((computer) => widgetPanels(computer.id).map((panel) => panel.id)))]);
    /** the computers that have a panel, this one first */
    const homesOf = (panelId: string) => props.computers.filter((computer) => widgetPanels(computer.id).some((panel) => panel.id === panelId)).map(({ id }) => id);
    /** the panel as the first computer that has it declares it */
    const panelOf = (panelId: string) => {
        const home = homesOf(panelId)[0];
        return home === undefined ? undefined : widgetPanels(home).find((panel) => panel.id === panelId);
    };
    const failedComputers = () => props.computers.filter((computer) => props.panelsLoadFailed[computer.id]);
    const sources = createMemo<Source[]>(() => [{ key: "paperboard", kind: "builtin" }, ...panelIds().map((panelId) => ({ key: panelId, kind: "panel" as const, panelId }))]);
    const choosing = () => sources().length > 1 || failedComputers().length > 0;
    const open = createMemo<Source | null>(() => {
        if (!choosing()) return sources()[0];
        return sources().find((s) => s.key === openKey()) ?? null;
    });
    const openName = () => {
        const source = open();
        return source?.kind === "panel" ? (panelOf(source.panelId)?.name ?? source.panelId) : "Paperboard"; // strings: brand name
    };
    let root: HTMLElement | undefined;
    let backButton: HTMLButtonElement | undefined;
    let listTop: HTMLDivElement | undefined;
    const openSource = (key: string) => {
        setOpenKey(key);
        queueMicrotask(() => backButton?.focus());
    };
    const closeSource = () => {
        const key = openKey();
        setOpenKey(null);
        // focus returns to the source that was opened
        queueMicrotask(() => listTop?.querySelector<HTMLElement>(`[data-value="${CSS.escape(key ?? "")}"] input`)?.focus());
    };

    onMount(() => {
        if (!root || !props.onWidth) return;
        const el = root;
        const report = () => props.onWidth?.(el.offsetWidth + parseFloat(getComputedStyle(el).right));
        const resize = new ResizeObserver(report);
        resize.observe(el);
        report();
        onCleanup(() => resize.disconnect());
    });

    return (
        <aside ref={root} class={styles.library} classList={{ [styles.librarySheet]: props.sheet }} aria-label={t("widgetLibrary.label")}>
            <div class={styles.libraryHeader}>
                <Show when={choosing() && open()}>
                    <PaperButton ref={backButton} size="small" variant="text" icon onClick={closeSource} aria-label={t("widgetLibrary.back")}>
                        arrow_back
                    </PaperButton>
                </Show>
                <div class={styles.libraryTitle}>
                    <PaperText preset="heading">{choosing() && open() ? openName() : t("home.addWidgets")}</PaperText>
                    <PaperText preset="hint">
                        {open()
                            ? props.sheet
                                ? t("widgetLibrary.holdToPlace")
                                : t("widgetLibrary.dragToPlace")
                            : t("widgetLibrary.chooseSource")}
                    </PaperText>
                </div>
                {/* a sheet is closed by its own button; Home's toolbar has Done */}
                <Show when={!props.sheet}>
                    <PaperButton ref={(el: HTMLButtonElement) => props.doneRef?.(el)} size="small" variant="primary" onClick={props.onDone}>{t("common.done")}</PaperButton>
                </Show>
            </div>
            <Show when={props.full}>
                <div class={styles.libraryNote}>
                    <PaperText preset="hint">{t("widgetLibrary.full")}</PaperText>
                </div>
            </Show>

            <Show
                when={open()}
                fallback={
                    <div ref={listTop} class={styles.librarySources}>
                        {/* choosing a source opens it; none stays chosen once it is left */}
                        <PaperList
                            name="widget-source"
                            value={openKey() ?? ""}
                            onValueChange={(key) => openSource(String(key))}
                            fullWidth
                            borderless
                            background="transparent"
                            scrollable="y"
                        >
                            <SourceRow
                                key="paperboard"
                                icon={<PaperIcon src={paperboardIcon} alt="" />}
                                name="Paperboard" /* strings: brand name */
                                detail={builtinWidgets().filter((w) => !w.unlisted).map((w) => w.declaration.name).join(t("common.listSeparator"))}
                            />
                            <For each={panelIds()}>
                                {(panelId) => (
                                    <Show when={panelOf(panelId)}>
                                        {(panel) => (
                                            <SourceRow
                                                key={panelId}
                                                icon={<PanelIcon computerId={homesOf(panelId)[0]!} panel={panel()} />}
                                                name={panel().name}
                                                detail={(panel().widgets ?? []).map((w) => w.name).join(", ")}
                                            />
                                        )}
                                    </Show>
                                )}
                            </For>
                            <For each={failedComputers()}>
                                {(computer) => (
                                    <div class={styles.libraryNote}>
                                        <PaperText preset="hint">{t("widgetLibrary.sourceFailed", { name: computer.name })}</PaperText>
                                        <PaperButton size="tiny" variant="text" onClick={() => props.onRetry(computer.id)}>{t("common.retry")}</PaperButton>
                                    </div>
                                )}
                            </For>
                        </PaperList>
                    </div>
                }
            >
                {(source) => (
                    <div class={styles.libraryList}>
                        <Show
                            when={source().kind === "panel" && (source() as Extract<Source, { kind: "panel" }>).panelId}
                            fallback={
                                <For each={builtinWidgets().map((w) => w.declaration)}>
                                    {(widget) => (
                                        <WidgetCard
                                            {...props}
                                            widget={widget}
                                            sourceName="Paperboard" /* strings: brand name */
                                            home={localId()}
                                            // CPU and its like show one computer: the computers are what they offer
                                            homes={builtinWidget(widget.id)?.perComputer ? props.computers.map(({ id }) => id) : [localId()]}
                                        />
                                    )}
                                </For>
                            }
                        >
                            {(panelId) => (
                                <For each={panelOf(panelId())?.widgets ?? []}>
                                    {(widget) => {
                                        // the computers whose panel declares this widget, this one first
                                        const homes = () =>
                                            homesOf(panelId()).filter((computerId) =>
                                                widgetPanels(computerId).some((panel) => panel.id === panelId() && panel.widgets?.some((w) => w.id === widget.id)),
                                            );
                                        return (
                                            <Show when={homes()[0]}>
                                                {(home) => (
                                                    <WidgetCard
                                                        {...props}
                                                        widget={widget}
                                                        panelId={panelId()}
                                                        sourceName={panelOf(panelId())?.name ?? panelId()}
                                                        home={home()}
                                                        homes={homes()}
                                                    />
                                                )}
                                            </Show>
                                        );
                                    }}
                                </For>
                            )}
                        </Show>
                    </div>
                )}
            </Show>
        </aside>
    );
};

const SourceRow: Component<{ key: string; icon: JSX.Element; name: string; detail: string }> = (props) => (
    <PaperListItem
        value={props.key}
        icon={props.icon}
        description={props.detail}
        actions={<PaperIcon>chevron_right</PaperIcon>}
    >
        {props.name}
    </PaperListItem>
);

/** a size the widget declares; the manifest's sizes are checked as it is read, so one that isn't WxH is a bug */
function declaredSize(size: string): WidgetSize {
    const parsed = parseWidgetSize(size);
    if (!parsed) throw new Error(`The widget size "${size}" is not WxH`);
    return parsed;
}

/** What one computer offers for a widget's options. */
type Offer = { computer: string; values: Record<string, WidgetChoice[]> };
/** A choice in a dropdown, and the computer that offers it. */
type OfferedChoice = { key: string; computer: string; value: string; label: string };

const WidgetCard: Component<
    WidgetLibraryProps & {
        widget: WidgetDeclaration;
        /** the panel it is from; a built-in has none */
        panelId?: string;
        /** what the gallery calls where it is from */
        sourceName: string;
        /** the computer it goes on unless a choice says another */
        home: string;
        /** every computer that can show it, `home` among them */
        homes: string[];
    }
> = (props) => {
    const [size, setSize] = createSignal(props.widget.sizes[0]);
    const parsed = () => declaredSize(size());
    const tallest = () => Math.max(...props.widget.sizes.map((s) => declaredSize(s).h));
    const widest = () => Math.max(...props.widget.sizes.map((s) => declaredSize(s).w));
    // What a panel widget's options offer comes from the panel's service on
    // every computer that has it, asked when the card appears, as one list;
    // a built-in's are its own. A computer that doesn't answer leaves its
    // choices out. Until every option has a value there is nothing to add.
    const declared = () => props.widget.options ?? [];
    const perComputer = () => props.panelId === undefined && Boolean(builtinWidget(props.widget.id)?.perComputer);
    const entryAt = (size: string, computerId: string): LibraryEntry => {
        const panelId = props.panelId;
        return panelId === undefined
            ? { source: "builtin", computerId, widget: props.widget, size, sourceName: props.sourceName }
            : { source: "panel", computerId, panelId, widget: props.widget, size, sourceName: props.sourceName };
    };
    const choices = createRead(async () => {
        const panelId = props.panelId;
        if (panelId === undefined) {
            const values = Object.fromEntries(declared().map((option) => [option.id, builtinWidget(props.widget.id)?.choices?.[option.id] ?? []]));
            return { offers: [{ computer: props.home, values }], silent: [] as string[] };
        }
        if (declared().length === 0) return { offers: props.homes.map((computer) => ({ computer, values: {} })), silent: [] as string[] };
        const answers = await Promise.allSettled(
            props.homes.map(async (computer): Promise<Offer> => {
                const lists = await Promise.all(declared().map((option) => getWidgetChoices(computer, panelId, props.widget.id, option.id)));
                return { computer, values: Object.fromEntries(declared().map((option, index) => [option.id, lists[index]!])) };
            }),
        );
        const offers = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
        const failed = answers.find((answer): answer is PromiseRejectedResult => answer.status === "rejected");
        if (offers.length === 0 && failed) throw failed.reason;
        const silent = props.homes.filter((computer) => !offers.some((offer) => offer.computer === computer));
        return { offers, silent };
    }, { key: "computer" });
    const phase = () => (choices.loading() ? "loading" : choices.error() ? "failed" : choices.value() ? "ready" : "loading");
    const offers = (): Offer[] => (phase() === "ready" ? (choices.value()?.offers ?? []) : []);
    // what was picked stays picked while it is still offered; else the first choice
    const [picked, setPicked] = createSignal<Record<string, string>>({});
    const [pickedComputer, setPickedComputer] = createSignal<string | null>(null);
    /**
     * An option's choices: the first one's from every computer, the rest
     * from the computer the first was chosen on. Each computer's are its
     * own, even with the same value: a shared saved command runs on the
     * computer it is pinned on. Only a name more than one computer offers
     * says which computer it is on.
     */
    const listOf = (index: number): OfferedChoice[] => {
        const option = declared()[index]!;
        const from = index === 0 ? offers() : offers().filter((offer) => offer.computer === computer());
        const all = from.flatMap((offer) => (offer.values[option.id] ?? []).map((choice) => ({ computer: offer.computer, ...choice })));
        const computersBy = new Map<string, Set<string>>();
        for (const { label, computer: at } of all) computersBy.set(label, (computersBy.get(label) ?? new Set()).add(at));
        const nameOf = (id: string) => props.computers.find((c) => c.id === id)?.name ?? id;
        return all.map(({ computer: at, value, label }) => ({
            key: `${at}\n${value}`,
            computer: at,
            value,
            label: (computersBy.get(label)?.size ?? 0) > 1 ? `${label} · ${nameOf(at)}` : label,
        }));
    };
    const chosenAt = (index: number): OfferedChoice | undefined => {
        const list = listOf(index);
        return list.find((choice) => choice.key === picked()[declared()[index]!.id]) ?? list[0];
    };
    /** the computer the tile goes on */
    const computer = createMemo(() => {
        if (perComputer()) {
            const chosen = pickedComputer();
            return chosen !== null && props.homes.includes(chosen) ? chosen : props.home;
        }
        if (props.panelId === undefined || declared().length === 0) return props.home;
        return chosenAt(0)?.computer ?? props.home;
    });
    /** the chosen values once every declared option has one; null until then */
    const options = createMemo<WidgetOptionValues | null>(() => {
        if (declared().length === 0) return {};
        if (phase() !== "ready") return null;
        const values: WidgetOptionValues = {};
        for (const [index, option] of declared().entries()) {
            const chosen = chosenAt(index);
            if (!chosen) return null;
            values[option.id] = chosen.value;
        }
        return values;
    });
    const unavailable = () => props.full || options() === null;
    const entry = (): LibraryEntry => {
        const at = entryAt(size(), computer());
        const values = options();
        return values && Object.keys(values).length > 0 ? { ...at, options: values } : at;
    };
    const previewCell = () => Math.min(PREVIEW_CELL, PREVIEW_WIDTH / widest());
    const scale = () => previewCell() / props.cell;
    const real = () => ({ w: parsed().w * props.cell - props.inset * 2, h: parsed().h * props.cell - props.inset * 2 });
    const previewId = `preview-${crypto.randomUUID()}`;
    const builtin = () => (entry().source === "builtin" ? builtinWidget(props.widget.id) : undefined);
    const computerName = () => props.computers.find((c) => c.id === entry().computerId)?.name ?? entry().computerId;

    return (
        <PaperCard role="group" aria-label={props.widget.name} surface="frontest" padding="full" gap="threefourths">
            <div>
                <PaperText preset="label" as="div">{props.widget.name}</PaperText>
                <Show when={props.widget.description}>
                    <PaperText preset="hint" as="div">{props.widget.description}</PaperText>
                </Show>
            </div>
            <div class={styles.previewStage}>
                {/* a patch of Home as big as the widget's largest size, so sizes compare */}
                <div
                    class={`${styles.previewPatch} ${styles.dots}`}
                    style={{
                        width: `${widest() * previewCell()}px`,
                        height: `${tallest() * previewCell()}px`,
                        "--home-cell": `${previewCell()}px`,
                    }}
                >
                <button
                    type="button"
                    class={styles.preview}
                    style={{ width: `${real().w * scale()}px`, height: `${real().h * scale()}px` }}
                    disabled={unavailable()}
                    aria-label={t("widgetLibrary.add", { name: props.widget.name, size: sizeLabel(size()) })}
                    onPointerDown={(e) => {
                        if (e.button === 0 && !unavailable()) props.onStartDrag(entry(), e);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            props.onAdd(entry());
                        }
                    }}
                >
                    <div
                        class={styles.previewScaled}
                        style={{ width: `${real().w}px`, height: `${real().h}px`, transform: `scale(${scale()})` }}
                        aria-hidden="true"
                    >
                        <div class={styles.card}>
                            <Show
                                when={builtin()}
                                fallback={
                                    // a frame is given its options once, so another choice is another frame
                                    <Show when={options() ? JSON.stringify(options()) : null} keyed>
                                        {(_chosen) => {
                                            const panelEntry = () => entry() as Extract<LibraryEntry, { source: "panel" }>;
                                            return (
                                            <PanelWidgetFrame
                                                computerId={panelEntry().computerId}
                                                panelId={panelEntry().panelId}
                                                widgetId={props.widget.id}
                                                instanceId={previewId}
                                                options={panelEntry().options}
                                                service={props.frameFacts(panelEntry().computerId, panelEntry().panelId).service}
                                                revision={props.frameFacts(panelEntry().computerId, panelEntry().panelId).revision}
                                                size={parsed()}
                                                visible={props.visible}
                                                label={t("widgetLibrary.preview", { name: props.widget.name })}
                                                queue={props.queue}
                                            />
                                            );
                                        }}
                                    </Show>
                                }
                            >
                                {(widget) => (
                                    <BuiltinView
                                        widget={widget()}
                                        computerId={entry().computerId}
                                        computerName={computerName()}
                                        showComputer={namesComputer(props.computers, entry().computerId)}
                                        size={parsed()}
                                        options={entry().options ?? {}}
                                        visible={props.visible}
                                        panelName={(panelId) => props.panelName(entry().computerId, panelId)}
                                        computers={props.computers}
                                        panels={props.panelsByComputer[entry().computerId]}
                                        panelsFailed={!!props.panelsLoadFailed[entry().computerId]}
                                        onRetryPanels={() => props.onRetry(entry().computerId)}
                                    />
                                )}
                            </Show>
                        </div>
                    </div>
                </button>
                </div>
            </div>
            <Show when={props.widget.sizes.length > 1}>
                <div class={styles.chipRow} role="group" aria-label={t("widgetLibrary.size", { name: props.widget.name })}>
                    <For each={props.widget.sizes}>
                        {(option) => {
                            const shape = declaredSize(option);
                            return (
                                <PaperChip
                                    selected={size() === option}
                                    aria-label={sizeLabel(option)}
                                    onClick={() => setSize(option)}
                                    icon={
                                        <span
                                            class={styles.sizeGlyph}
                                            style={{
                                                width: `calc(${getVarCss("uigap-half")} * ${shape.w})`,
                                                height: `calc(${getVarCss("uigap-half")} * ${shape.h})`,
                                            }}
                                            aria-hidden="true"
                                        />
                                    }
                                >
                                    {sizeLabel(option)}
                                </PaperChip>
                            );
                        }}
                    </For>
                </div>
            </Show>
            <Show when={perComputer() && props.homes.length > 1}>
                <div class={styles.optionRow} role="group" aria-label={t("widgetLibrary.computer")}>
                    <PaperText preset="hint">{t("widgetLibrary.computer")}</PaperText>
                    <PaperSelectMenu name={`${previewId}-computer`} fullWidth value={computer()} onValueChange={(value) => setPickedComputer(String(value))}>
                        <For each={props.homes}>
                            {(id) => <PaperSelectMenuItem value={id}>{props.computers.find((c) => c.id === id)?.name ?? id}</PaperSelectMenuItem>}
                        </For>
                    </PaperSelectMenu>
                </div>
            </Show>
            <For each={declared()}>
                {(option, index) => (
                    <div class={styles.optionRow} role="group" aria-label={option.label}>
                        <PaperText preset="hint">{option.label}</PaperText>
                        <PaperSelectMenu
                            name={`${previewId}-${option.id}`}
                            fullWidth
                            value={chosenAt(index())?.key}
                            onValueChange={(value) => setPicked((previous) => ({ ...previous, [option.id]: String(value) }))}
                            disabled={listOf(index()).length === 0}
                            placeholder={phase() === "loading" ? t("common.loading") : t("widgetLibrary.nothingYet")}
                        >
                            <Index each={listOf(index())}>
                                {(choice) => <PaperSelectMenuItem value={choice().key}>{choice().label}</PaperSelectMenuItem>}
                            </Index>
                        </PaperSelectMenu>
                    </div>
                )}
            </For>
            <For each={choices.value()?.silent ?? []}>
                {(id) => (
                    <div class={styles.optionNote} role="status">
                        <PaperText preset="hint">{t("widgetLibrary.silent", { name: props.computers.find((c) => c.id === id)?.name ?? id })}</PaperText>
                        <PaperButton size="tiny" variant="text" onClick={() => void choices.reload()}>
                            {t("common.retry")}
                        </PaperButton>
                    </div>
                )}
            </For>
            <Show when={declared().length > 0 && phase() !== "loading" && options() === null}>
                <div class={styles.optionNote} role={phase() === "failed" ? "alert" : "status"}>
                    <PaperText preset={phase() === "failed" ? "error" : "hint"}>
                        {phase() === "failed"
                            ? t("widgetLibrary.choicesFailed", { reason: choices.error()! })
                            : t("widgetLibrary.nothingToChoose", { source: entry().sourceName })}
                    </PaperText>
                    <PaperButton size="tiny" variant="text" onClick={() => void choices.reload()}>
                        {phase() === "failed" ? t("common.retry") : t("widgetLibrary.checkAgain")}
                    </PaperButton>
                </div>
            </Show>
        </PaperCard>
    );
};

export default WidgetLibrary;
