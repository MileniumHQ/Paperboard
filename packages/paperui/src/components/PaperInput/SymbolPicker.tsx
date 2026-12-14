import { createMemo, createSignal, createUniqueId, For, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js";
import { t } from "../../lang";
import { isMonogram, isSymbol, MONOGRAM_LENGTH, parseSymbol, type EmojiGroupId, type PaperSymbol } from "../../symbols";
import { paperMobile } from "../../utils/mobileMode";
import { PaperButton } from "../PaperButton";
import { PaperEmptyState } from "../PaperEmptyState";
import { PaperError } from "../PaperError";
import { PaperIcon } from "../PaperIcon";
import { PaperList, PaperListItem } from "../PaperList";
import { PaperLoader } from "../PaperLoader";
import { PaperPopover } from "../PaperPopover";
import { PaperText } from "../PaperText";
import { PaperInput } from "./index";
import { SymbolGrid, type SymbolGridControl } from "./SymbolGrid";
import { loadEmojiChoices, loadIconChoices, searchChoices, type SymbolChoice, type SymbolSection } from "./symbolSearch";
import styles from "./symbol.module.css";

type Tab = "icon" | "emoji" | "monogram";

// each emoji section's name and the icon that jumps to it
const SECTIONS: Record<EmojiGroupId, { icon: string; name: () => string }> = {
    "smileys-emotion": { icon: "mood", name: () => t("symbolInput.sections.smileys") },
    "people-body": { icon: "emoji_people", name: () => t("symbolInput.sections.people") },
    "animals-nature": { icon: "pets", name: () => t("symbolInput.sections.animals") },
    "food-drink": { icon: "restaurant", name: () => t("symbolInput.sections.food") },
    "travel-places": { icon: "directions_car", name: () => t("symbolInput.sections.travel") },
    activities: { icon: "sports_soccer", name: () => t("symbolInput.sections.activities") },
    objects: { icon: "lightbulb", name: () => t("symbolInput.sections.objects") },
    symbols: { icon: "emoji_symbols", name: () => t("symbolInput.sections.symbols") },
    flags: { icon: "flag", name: () => t("symbolInput.sections.flags") },
};

// the skin tones after the default yellow, lightest first, as emoji draws them
const TONE_HAND = "✋";
const TONES = ["", "🏻", "🏼", "🏽", "🏾", "🏿"] as const;
const toneNames = () => [
    t("symbolInput.tones.default"),
    t("symbolInput.tones.light"),
    t("symbolInput.tones.mediumLight"),
    t("symbolInput.tones.medium"),
    t("symbolInput.tones.mediumDark"),
    t("symbolInput.tones.dark"),
];
// the tone picked last, kept while the page is open
const [tone, setTone] = createSignal(0);

interface PickerProps {
    anchor: HTMLInputElement;
    value: string;
    pick: (symbol: PaperSymbol) => void;
    close: () => void;
}

/** The icon, emoji and monogram picker a symbol field opens. */
export function SymbolPicker(props: PickerProps) {
    const current = () => (isSymbol(props.value) ? parseSymbol(props.value) : undefined);
    const [tab, setTab] = createSignal<Tab>(current()?.kind ?? "icon");
    return (
        <PaperPopover open anchor={props.anchor} onClose={props.close} aria-label={t("symbolInput.label")}>
            <PaperList variant="menu" name={`symbol-tabs-${createUniqueId()}`} horizontal embedded value={tab()}
                onValueChange={(value) => setTab(value as Tab)}>
                <PaperListItem value="icon">{t("symbolInput.tabs.icon")}</PaperListItem>
                <PaperListItem value="emoji">{t("symbolInput.tabs.emoji")}</PaperListItem>
                <PaperListItem value="monogram">{t("symbolInput.tabs.monogram")}</PaperListItem>
            </PaperList>
            <div class={styles.page}>
                <Switch>
                    <Match when={tab() === "icon"}>
                        <ChoicesPage kind="icon" value={props.value} pick={props.pick} />
                    </Match>
                    <Match when={tab() === "emoji"}>
                        <ChoicesPage kind="emoji" value={props.value} pick={props.pick} />
                    </Match>
                    <Match when={tab() === "monogram"}>
                        <MonogramPage value={props.value} pick={props.pick} />
                    </Match>
                </Switch>
            </div>
        </PaperPopover>
    );
}

/** Focus a field once the popover has placed itself: it is hidden until then. */
function focusWhenPlaced(field: () => HTMLElement | undefined) {
    // a phone's keyboard would cover the grid it opened to show
    if (paperMobile()) return;
    let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => field()?.focus({ preventScroll: true }));
    });
    onCleanup(() => cancelAnimationFrame(frame));
}

interface Loaded {
    readonly sections: readonly SymbolSection[];
    /** every choice, in order, for a search */
    readonly all: readonly SymbolChoice[];
    /** the field's symbol's choice, when it is one of these */
    readonly selected?: SymbolChoice;
}

type Load = { status: "loading" } | { status: "ready"; loaded: Loaded } | { status: "failed"; error: unknown };

function loadChoices(kind: "icon" | "emoji", value: string): Promise<Loaded> {
    if (kind === "icon") {
        return loadIconChoices().then((all) => ({
            sections: [{ id: "icons", choices: all }],
            all,
            selected: all.find((choice) => choice.symbol === value),
        }));
    }
    return loadEmojiChoices().then(({ sections, bySymbol }) => ({
        sections,
        all: sections.flatMap((section) => section.choices),
        selected: bySymbol.get(value),
    }));
}

interface ChoicesPageProps {
    kind: "icon" | "emoji";
    value: string;
    pick: (symbol: PaperSymbol) => void;
}

/** A searchable grid of icons or of emoji. */
function ChoicesPage(props: ChoicesPageProps) {
    const [load, setLoad] = createSignal<Load>({ status: "loading" });
    let attempt = 0;
    const start = () => {
        const mine = ++attempt;
        setLoad({ status: "loading" });
        loadChoices(props.kind, props.value).then(
            (loaded) => {
                if (mine === attempt) setLoad({ status: "ready", loaded });
            },
            (error: unknown) => {
                if (mine === attempt) setLoad({ status: "failed", error });
            },
        );
    };
    onMount(start);
    // a page closed while it loads drops what arrives
    onCleanup(() => attempt++);

    const emoji = () => props.kind === "emoji";
    // an emoji in a skin tone opens the picker in that tone
    onMount(() => {
        if (!emoji() || !isSymbol(props.value)) return;
        const parts = parseSymbol(props.value);
        if (parts.kind !== "emoji") return;
        const at = TONES.findIndex((mark, index) => index > 0 && parts.emoji.includes(mark));
        if (at > 0) setTone(at);
    });
    const draw = (choice: SymbolChoice) => (tone() && choice.tones ? choice.tones[tone() - 1]! : choice.symbol);

    const [query, setQuery] = createSignal("");
    const [section, setSection] = createSignal<SymbolSection["id"]>();
    const [tonesOpen, setTonesOpen] = createSignal(false);
    let toneButton: HTMLButtonElement | undefined;
    const [shown, setShown] = createSignal<SymbolChoice>();
    const ready = () => {
        const state = load();
        return state.status === "ready" ? state.loaded : undefined;
    };
    const searching = () => query().trim() !== "";
    const sections = createMemo<readonly SymbolSection[]>(() => {
        const loaded = ready();
        if (!loaded) return [];
        if (!searching()) return loaded.sections;
        return [{ id: "results", choices: searchChoices(loaded.all, query()) }];
    });
    const found = () => sections().some((each) => each.choices.length);

    let search: HTMLInputElement | undefined;
    let grid: SymbolGridControl | undefined;
    focusWhenPlaced(() => search);

    const pick = (choice: SymbolChoice) => props.pick(draw(choice));
    const onKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
        // a letter typed anywhere on the page goes to the search
        if (event.defaultPrevented || event.target === search) return;
        if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) search?.focus();
    };

    return (
        <div class={styles.choices} onKeyDown={onKeyDown}>
            <PaperInput ref={(field: HTMLInputElement) => (search = field)} fullWidth size="small" icon="search"
                type="search" autocomplete="off" spellcheck={false}
                placeholder={t("symbolInput.search")} aria-label={t("symbolInput.search")}
                value={query()}
                onInput={(event) => {
                    event.stopPropagation();
                    setQuery(event.currentTarget.value);
                }}
                onChange={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                        event.preventDefault();
                        grid?.focus();
                    } else if (event.key === "Enter") {
                        event.preventDefault();
                        const choice = grid?.active();
                        if (choice) pick(choice);
                    }
                }}
                action={emoji() ? (
                    <PaperButton ref={toneButton} size="small" variant="text" icon type="button" aria-label={t("symbolInput.tone")}
                        aria-expanded={tonesOpen()} onClick={() => setTonesOpen(!tonesOpen())}>
                        <PaperIcon emoji zeroHeight>{TONE_HAND + TONES[tone()]}</PaperIcon>
                    </PaperButton>
                ) : undefined} />
            <Show when={emoji() && tonesOpen()}>
                <div class={styles.strip} role="radiogroup" aria-label={t("symbolInput.tone")}>
                    <For each={TONES}>{(mark, at) => (
                        <PaperButton size="small" variant={tone() === at() ? "outline" : "text"} icon type="button"
                            role="radio" aria-checked={tone() === at()} aria-label={toneNames()[at()]}
                            onClick={() => {
                                setTone(at());
                                setTonesOpen(false);
                                // the strip and its focus are gone; typing still reaches the search
                                toneButton?.focus();
                            }}>
                            <PaperIcon emoji zeroHeight>{TONE_HAND + mark}</PaperIcon>
                        </PaperButton>
                    )}</For>
                </div>
            </Show>
            <Show when={emoji() && !tonesOpen() && !searching() && ready()}>
                <div class={styles.strip} role="toolbar" aria-label={t("symbolInput.sectionsLabel")}>
                    <For each={ready()!.sections}>{(each) => (
                        <PaperButton size="small" variant={section() === each.id ? "outline" : "text"} icon type="button"
                            aria-label={SECTIONS[each.id as EmojiGroupId].name()} aria-current={section() === each.id ? "true" : undefined}
                            onClick={() => grid?.scrollToSection(each.id)}>
                            <PaperIcon zeroHeight>{SECTIONS[each.id as EmojiGroupId].icon}</PaperIcon>
                        </PaperButton>
                    )}</For>
                </div>
            </Show>
            <Switch>
                <Match when={load().status === "loading"}>
                    <PaperLoader class={styles.fill} loaderStatus="loading" centered delay={150} />
                </Match>
                <Match when={load().status === "failed" && load()}>{(state) => (
                    <PaperError class={styles.fill} fill title={emoji() ? t("symbolInput.emojiFailed") : t("symbolInput.iconsFailed")}
                        error={(state() as { error: unknown }).error} action={{ label: t("common.tryAgain"), onClick: start }} />
                )}</Match>
                <Match when={ready() && !found()}>
                    <PaperEmptyState class={styles.fill} icon="search_off" title={t("symbolInput.noResults", { query: query().trim() })} />
                </Match>
                <Match when={ready()}>{(loaded) => (
                    <SymbolGrid sections={sections()} label={emoji() ? t("symbolInput.tabs.emoji") : t("symbolInput.tabs.icon")}
                        heading={emoji() && !searching() ? (each) => SECTIONS[each.id as EmojiGroupId].name() : undefined}
                        draw={draw} selected={loaded().selected} pick={pick}
                        show={setShown} onSection={setSection} toSearch={() => search?.focus()}
                        control={(control) => (grid = control)} />
                )}</Match>
            </Switch>
            <div class={styles.footer} aria-hidden="true">
                <Show when={shown() ?? ready()?.selected}>{(choice) => (
                    <>
                        <PaperIcon class={styles.footerIcon} symbol={draw(choice())} />
                        <PaperText size={2} weight={600} truncate>{choice().name}</PaperText>
                    </>
                )}</Show>
            </div>
        </div>
    );
}

interface MonogramPageProps {
    value: string;
    pick: (symbol: PaperSymbol) => void;
}

/** Up to three letters, typed, with the symbol they make. */
function MonogramPage(props: MonogramPageProps) {
    const parts = isSymbol(props.value) ? parseSymbol(props.value) : undefined;
    const [text, setText] = createSignal(parts?.kind === "monogram" ? parts.text : "");
    const letters = () => text().trim();
    const valid = () => isMonogram(letters());
    const hintId = createUniqueId();
    let field: HTMLInputElement | undefined;
    focusWhenPlaced(() => field);
    const use = () => {
        if (valid()) props.pick(`monogram:${letters()}`);
    };
    return (
        <div class={styles.monogram}>
            <div class={styles.preview} classList={{ [styles.previewEmpty!]: !valid() }} aria-hidden="true">
                <Show when={valid()} fallback={<PaperIcon>text_fields</PaperIcon>}>
                    <PaperIcon symbol={`monogram:${letters()}`} />
                </Show>
            </div>
            <PaperInput ref={(element: HTMLInputElement) => (field = element)} fullWidth label={t("symbolInput.letters")}
                autocomplete="off" spellcheck={false} value={text()}
                invalid={letters() !== "" && !valid()} aria-describedby={hintId}
                onInput={(event) => {
                    event.stopPropagation();
                    setText(event.currentTarget.value);
                }}
                onChange={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    use();
                }}
                action={<PaperButton variant="primary" type="button" disabled={!valid()} onClick={use}>{t("symbolInput.use")}</PaperButton>} />
            {/* always there, so a wrong letter turns it red without moving anything */}
            <div id={hintId} class={styles.hint}>
                <PaperText size={2} color={letters() !== "" && !valid() ? "danger-ink" : "text-subtle"}>
                    {t("symbolInput.lettersHint", { count: MONOGRAM_LENGTH })}
                </PaperText>
            </div>
        </div>
    );
}
