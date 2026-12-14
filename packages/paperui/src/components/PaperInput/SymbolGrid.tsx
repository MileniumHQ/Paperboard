// The symbol picker's grid: thousands of choices in a scrolling box that
// only builds the rows in view. Every cell is the same square and every
// heading the same height, so where a row sits is arithmetic, not layout:
// the box measures one cell and one heading, works out each row's top, and
// draws the rows that cross the view. Focus stays on the listbox as its rows
// are recycled.
import { createEffect, createMemo, createSignal, createUniqueId, Index, on, onCleanup, onMount, Show, untrack, type Accessor } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { PaperText } from "../PaperText";
import type { PaperSymbol } from "../../symbols";
import type { SymbolChoice, SymbolSection } from "./symbolSearch";
import styles from "./symbol.module.css";

interface Row {
    readonly index: number;
    readonly top: number;
    readonly section: SymbolSection;
    /** a heading row has no choices */
    readonly heading: boolean;
    readonly setSize: number;
    /** the first choice's place among all of them */
    readonly start: number;
    /** offset within this section, independent of other pooled rows */
    readonly sectionStart: number;
    readonly count: number;
}

interface Layout {
    readonly rows: readonly Row[];
    /** the rows of choices, in order: the keyboard moves through these */
    readonly cellRows: readonly Row[];
    readonly choices: readonly SymbolChoice[];
    readonly height: number;
}

/** What the page around the grid asks of it. */
export interface SymbolGridControl {
    /** focus the active choice */
    focus(): void;
    /** the active choice: Enter in the search picks it */
    active(): SymbolChoice | undefined;
    scrollToSection(id: SymbolSection["id"]): void;
}

interface SymbolGridProps {
    sections: readonly SymbolSection[];
    /** a section's heading; without it sections run on without one */
    heading?: (section: SymbolSection) => string;
    /** what a choice draws as (an emoji in the skin tone chosen) */
    draw: (choice: SymbolChoice) => PaperSymbol;
    /** the field's symbol: marked, and scrolled to when the grid opens */
    selected?: SymbolChoice;
    label: string;
    pick: (choice: SymbolChoice) => void;
    /** the choice under the pointer or with focus, for the line under the grid */
    show: (choice: SymbolChoice | undefined) => void;
    /** the section at the top of the view */
    onSection?: (id: SymbolSection["id"]) => void;
    /** Up from the top row, or a letter typed: the search takes over */
    toSearch: () => void;
    control: (control: SymbolGridControl | undefined) => void;
}

// rows built beyond each edge of the view, so a quick scroll never shows a gap
const OVERSCAN = 2;

export function SymbolGrid(props: SymbolGridProps) {
    const id = createUniqueId();
    let scroller!: HTMLDivElement;
    let cellProbe!: HTMLSpanElement;
    let headingProbe!: HTMLDivElement;
    let rowsBox!: HTMLDivElement;
    const [width, setWidth] = createSignal(0);
    const [viewHeight, setViewHeight] = createSignal(0);
    const [minCell, setMinCell] = createSignal(0);
    const [headingHeight, setHeadingHeight] = createSignal(0);
    const [scrollTop, setScrollTop] = createSignal(0);
    const [active, setActive] = createSignal(0);

    onMount(() => {
        const measure = () => {
            setWidth(scroller.clientWidth);
            setViewHeight(scroller.clientHeight);
            setMinCell(cellProbe.offsetWidth);
            setHeadingHeight(headingProbe.offsetHeight);
        };
        measure();
        // the heading's font can arrive late, and the popover sizes after mount
        const observer = new ResizeObserver(measure);
        for (const element of [scroller, cellProbe, headingProbe]) observer.observe(element);
        onCleanup(() => observer.disconnect());
    });

    const columns = () => (minCell() ? Math.max(1, Math.floor(width() / minCell())) : 0);
    const cell = () => (columns() ? width() / columns() : 0);

    const layout = createMemo<Layout>(() => {
        const cols = columns(), size = cell(), headed = !!props.heading;
        const rows: Row[] = [], cellRows: Row[] = [];
        let top = 0;
        if (!cols) return { rows, cellRows, choices: [], height: 0 };
        const nonEmpty = props.sections.filter((section) => section.choices.length > 0);
        const choices: readonly SymbolChoice[] =
            nonEmpty.length === 1 ? nonEmpty[0]!.choices : nonEmpty.flatMap((section) => section.choices);
        let offset = 0;
        for (const section of nonEmpty) {
            if (headed) {
                rows.push({ index: rows.length, top, section, heading: true, setSize: choices.length, start: offset, sectionStart: 0, count: 0 });
                top += headingHeight();
            }
            for (let at = 0; at < section.choices.length; at += cols) {
                const count = Math.min(cols, section.choices.length - at);
                const row: Row = { index: rows.length, top, section, heading: false, setSize: choices.length, start: offset + at, sectionStart: at, count };
                rows.push(row);
                cellRows.push(row);
                top += size;
            }
            offset += section.choices.length;
        }
        return { rows, cellRows, choices, height: top };
    });

    // the last row whose top is at or above `y`
    const rowAt = (rows: readonly Row[], y: number) => {
        let low = 0, high = rows.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (rows[middle]!.top <= y) low = middle;
            else high = middle - 1;
        }
        return low;
    };
    const cellRowOf = (index: number) => {
        const rows = layout().cellRows;
        let low = 0, high = rows.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (rows[middle]!.start <= index) low = middle;
            else high = middle - 1;
        }
        return low;
    };

    const visibleRange = createMemo(
        () => {
            const { rows } = layout();
            if (!rows.length) return { first: 0, last: -1 };
            const first = Math.max(0, rowAt(rows, scrollTop()) - OVERSCAN);
            const last = Math.min(rows.length - 1, rowAt(rows, scrollTop() + viewHeight()) + OVERSCAN);
            return { first, last };
        },
        undefined,
        { equals: (a, b) => a.first === b.first && a.last === b.last },
    );

    const poolSize = createMemo(() => {
        const minRow = Math.min(cell() || Infinity, props.heading ? headingHeight() || Infinity : Infinity);
        if (!Number.isFinite(minRow) || minRow <= 0 || !viewHeight()) return 0;
        return Math.ceil(viewHeight() / minRow) + OVERSCAN * 2 + 2;
    });

    // Each visible section owns a circular pool. Scrolling by k rows updates
    // just those k slots, even when the first row is no longer its heading.
    const groups = createMemo(() => {
        const { rows } = layout();
        const { first, last } = visibleRange();
        const size = poolSize();
        const visible: { section: SymbolSection; slots: (Row | undefined)[] }[] = [];
        if (!size) return visible;
        for (let i = first; i <= last; i++) {
            const row = rows[i]!;
            let group = visible.at(-1);
            if (group?.section !== row.section) {
                group = { section: row.section, slots: new Array(size) };
                visible.push(group);
            }
            group.slots[i % size] = row;
        }
        return visible;
    });

    // A wheel scroll can put the keyboard cursor outside the rendered window.
    // Keep its logical position, but only reference options present in the DOM.
    const activeId = createMemo(() => {
        const row = layout().cellRows[cellRowOf(active())];
        const { first, last } = visibleRange();
        return row && row.index >= first && row.index <= last ? `${id}-${active()}` : undefined;
    });

    // A short last section (Flags) cannot reach the top. Keep the requested
    // section highlighted until the user scrolls away from that position.
    const [placedSection, setPlacedSection] = createSignal<SymbolSection["id"]>();
    const topSection = createMemo(() => {
        const { rows } = layout();
        return placedSection() ?? (rows.length ? rows[rowAt(rows, scrollTop())]!.section.id : undefined);
    });
    createEffect(on(topSection, (sectionId) => {
        if (sectionId !== undefined) props.onSection?.(sectionId);
    }));

    const scrollTo = (top: number, section?: SymbolSection["id"]) => {
        setPlacedSection(section);
        const clamped = Math.max(0, Math.min(top, Math.max(0, untrack(layout).height - untrack(viewHeight))));
        if (untrack(scrollTop) !== clamped) {
            scroller.scrollTop = clamped;
            setScrollTop(clamped);
        }
    };

    // Size the scroll area before positioning it. A search starts at its
    // first result. On open, keep the selected section's heading in view
    // whenever its first rows and the selection fit together.
    createEffect(on(layout, ({ height }) => {
        rowsBox.style.height = `${height}px`;
    }));
    const measured = createMemo(() => !!columns() && !!viewHeight());
    createEffect(on([() => props.sections, () => props.selected, measured],
        ([sections, selected, ready], previous) => {
            if (!ready) return;
            const { choices, rows, cellRows } = layout();
            const [oldSections, , wasReady] = previous ?? [];
            const newResults = wasReady && oldSections !== sections;
            const index = selected && !newResults && sections[0]?.id !== "results" ? choices.indexOf(selected) : -1;
            setActive(Math.max(0, index));
            // the footer names what Enter would pick
            props.show(choices[Math.max(0, index)]);
            if (index < 0) return scrollTo(0);
            const row = cellRows[cellRowOf(index)]!;
            const heading = props.heading ? rows.find((each) => each.section === row.section) : undefined;
            scrollTo(Math.max(heading?.top ?? 0, row.top - (viewHeight() - cell()) / 2), heading?.section.id);
        },
    ));

    const focusIndex = (index: number) => {
        const { choices, cellRows } = layout();
        if (!choices.length) return;
        const next = Math.max(0, Math.min(choices.length - 1, index));
        setActive(next);
        const row = cellRows[cellRowOf(next)]!;
        // a section's first row comes into view with its heading
        const before = layout().rows[row.index - 1];
        const top = before?.heading ? before.top : row.top;
        if (top < scrollTop()) scrollTo(top);
        else if (row.top + cell() > scrollTop() + viewHeight()) scrollTo(row.top + cell() - viewHeight());
        props.show(choices[next]);
    };

    props.control({
        focus: () => scroller.focus({ preventScroll: true }),
        active: () => layout().choices[active()],
        scrollToSection: (section) => {
            const row = layout().rows.find((each) => each.section.id === section);
            if (row) scrollTo(row.top, section);
        },
    });

    onCleanup(() => {
        props.control(undefined);
        props.show(undefined);
    });

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        const index = active();
        const rows = layout().cellRows;
        const at = cellRowOf(index);
        const row = rows[at];
        if (!row) return;
        const column = index - row.start;
        const toRow = (target: number) => {
            const other = rows[Math.max(0, Math.min(rows.length - 1, target))]!;
            focusIndex(other.start + Math.min(column, other.count - 1));
        };
        const page = Math.max(1, Math.floor(viewHeight() / (cell() || 1)) - 1);
        switch (event.key) {
            case "ArrowLeft": focusIndex(index - 1); break;
            case "ArrowRight": focusIndex(index + 1); break;
            case "ArrowUp":
                if (at === 0) props.toSearch();
                else toRow(at - 1);
                break;
            case "ArrowDown": toRow(at + 1); break;
            case "PageUp": toRow(at - page); break;
            case "PageDown": toRow(at + page); break;
            case "Home": focusIndex(event.ctrlKey || event.metaKey ? 0 : row.start); break;
            case "End": focusIndex(event.ctrlKey || event.metaKey ? layout().choices.length - 1 : row.start + row.count - 1); break;
            case "Enter":
            case " ": {
                const choice = layout().choices[index];
                if (choice) props.pick(choice);
                break;
            }
            default:
                // a letter goes to the search, which takes it as typed
                if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) props.toSearch();
                return;
        }
        event.preventDefault();
    };

    // pooled row: <Index> keeps the DOM nodes and updates them in place on search or scroll
    const renderRow = (row: Accessor<Row>) => (
        <Show when={!row().heading} fallback={
            <div class={styles.heading} aria-hidden="true" style={{ transform: `translateY(${row().top}px)` }}>
                <PaperText preset="section" size={1}>{props.heading?.(row().section)}</PaperText>
            </div>
        }>
            <div class={styles.row} role="presentation" style={{ transform: `translateY(${row().top}px)` }}>
                <Index each={row().section.choices.slice(row().sectionStart, row().sectionStart + row().count)}>{(choice, at) => {
                    const index = () => row().start + at;
                    // choices come from the validated icon/emoji catalogs, so split the prefix
                    // directly instead of running Intl.Segmenter via parseSymbol on every cell
                    const drawn = () => props.draw(choice());
                    const isEmoji = () => drawn().startsWith("emoji:");
                    const isMonogram = () => drawn().startsWith("monogram:");
                    const glyph = () => (isEmoji() ? drawn().slice(6) : isMonogram() ? drawn().slice(9) : drawn());
                    return (
                        <div class={styles.cell} role="option" id={`${id}-${index()}`} data-active={index() === active() ? "" : undefined}
                            aria-posinset={index() + 1} aria-setsize={row().setSize}
                            aria-selected={choice() === props.selected}
                            aria-label={choice().name}
                            onPointerEnter={() => props.show(choice())}
                            onClick={() => props.pick(choice())}>
                            <PaperIcon emoji={isEmoji()} monogram={isMonogram()}>{glyph()}</PaperIcon>
                        </div>
                    );
                }}</Index>
            </div>
        </Show>
    );

    return (
        <div ref={scroller} class={styles.grid} role="listbox" id={id} aria-label={props.label}
            style={{ "--columns": columns(), "--cell": `${cell()}px`, "--heading": `${headingHeight()}px` }}
            tabindex={0} aria-activedescendant={activeId()}
            onFocus={() => {
                // A pointer press must not scroll its click target away.
                if (scroller.matches(":focus-visible")) focusIndex(active());
            }}
            onScroll={() => {
                // Native scrolling rounds fractional row positions to a pixel.
                if (Math.abs(scroller.scrollTop - scrollTop()) > 0.5) setPlacedSection(undefined);
                setScrollTop(scroller.scrollTop);
            }}
            onKeyDown={onKeyDown}
            onPointerLeave={() => props.show(layout().choices[active()])}>
            <span ref={cellProbe} class={styles.cellProbe} aria-hidden="true" />
            <div ref={headingProbe} class={styles.headingProbe} aria-hidden="true">
                <PaperText preset="section" size={1}>M</PaperText>
            </div>
            <div ref={rowsBox} class={styles.rows}>
                <Index each={groups()}>{(group) => (
                    <div role={props.heading ? "group" : "presentation"} aria-label={props.heading?.(group().section)}>
                        <Index each={group().slots}>{(slot) => <Show when={slot()}>{renderRow}</Show>}</Index>
                    </div>
                )}</Index>
            </div>
        </div>
    );
}
