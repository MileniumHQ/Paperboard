// The symbol picker's grid: thousands of choices in a scrolling box that
// only builds the rows in view. Every cell is the same square and every
// heading the same height, so where a row sits is arithmetic, not layout:
// the box measures one cell and one heading, works out each row's top, and
// draws the rows that cross the view (and the focused one, so focus is never
// dropped with its row).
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
    /** the first choice's place among all of them */
    readonly start: number;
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
    control: (control: SymbolGridControl) => void;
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
                rows.push({ index: rows.length, top, section, heading: true, start: offset, count: 0 });
                top += headingHeight();
            }
            for (let at = 0; at < section.choices.length; at += cols) {
                const count = Math.min(cols, section.choices.length - at);
                const row: Row = { index: rows.length, top, section, heading: false, start: offset + at, count };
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

    // Circular pool of visible rows: a row stays in slot `row.index % size`
    // across scroll frames, so scrolling by k rows only updates those k slots
    // in place without rebuilding DOM nodes or shifting rows already in view.
    const pooledRows = createMemo<(Row | undefined)[]>(() => {
        const { rows } = layout();
        const { first, last } = visibleRange();
        const size = poolSize();
        if (last < first || !size) return [];
        const span = Math.max(size, last - first + 1);
        const pool = new Array<Row | undefined>(span);
        for (let i = first; i <= last; i++) {
            pool[i % span] = rows[i]!;
        }
        return pool;
    });

    // keeps the focused row mounted when scrolled out of view so focus is never lost
    const detachedFocused = createMemo(() => {
        const { cellRows } = layout();
        const focused = cellRows[cellRowOf(active())];
        if (!focused) return undefined;
        const { first, last } = visibleRange();
        return focused.index >= first && focused.index <= last ? undefined : focused;
    });

    const topSection = createMemo(() => {
        const { rows } = layout();
        return rows.length ? rows[rowAt(rows, scrollTop())]!.section.id : undefined;
    });
    createEffect(on(topSection, (sectionId) => {
        if (sectionId !== undefined) props.onSection?.(sectionId);
    }));

    const scrollTo = (top: number) => {
        const clamped = Math.max(0, Math.min(top, Math.max(0, untrack(layout).height - untrack(viewHeight))));
        if (untrack(scrollTop) !== clamped) {
            scroller.scrollTop = clamped;
            setScrollTop(clamped);
        }
    };

    // the grid opens on the field's symbol; a new list (a search) starts at its top
    let placed = false;
    createEffect(on(() => props.sections, () => {
        setActive(0);
        if (scroller) scrollTo(0);
    }, { defer: true }));
    // sets the rows' height here rather than in the JSX, so the grid can scroll
    // before the first placement runs
    createEffect(on(layout, ({ choices, height }) => {
        rowsBox.style.height = `${height}px`;
        if (placed || !choices.length) return;
        placed = true;
        const selected = untrack(() => props.selected);
        const index = selected ? choices.indexOf(selected) : -1;
        if (index < 0) return;
        setActive(index);
        const row = layout().cellRows[cellRowOf(index)]!;
        scrollTo(row.top - (viewHeight() - cell()) / 2);
    }));

    const focusIndex = (index: number) => {
        const { choices, cellRows } = layout();
        if (!choices.length) return;
        const next = Math.max(0, Math.min(choices.length - 1, index));
        setActive(next);
        const row = cellRows[cellRowOf(next)]!;
        // a section's first row comes into view with its heading
        const before = layout().rows[row.index - 1];
        const top = before?.heading ? before.top : row.top;
        if (top < scroller.scrollTop) scrollTo(top);
        else if (row.top + cell() > scroller.scrollTop + viewHeight()) scrollTo(row.top + cell() - viewHeight());
        // the active row is always built, so its cell is here now
        scroller.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus({ preventScroll: true });
        props.show(choices[next]);
    };

    props.control({
        focus: () => focusIndex(active()),
        active: () => layout().choices[active()],
        scrollToSection: (section) => {
            const row = layout().rows.find((each) => each.section.id === section);
            if (row) scrollTo(row.top);
        },
    });

    const onKeyDown = (event: KeyboardEvent) => {
        const index = active();
        const rows = layout().cellRows;
        const at = cellRowOf(index);
        const row = rows[at]!;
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
            case "Home": focusIndex(event.ctrlKey ? 0 : row.start); break;
            case "End": focusIndex(event.ctrlKey ? layout().choices.length - 1 : row.start + row.count - 1); break;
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
            <div class={styles.heading} role="presentation" style={{ transform: `translateY(${row().top}px)` }}>
                <PaperText preset="section" size={1}>{props.heading?.(row().section)}</PaperText>
            </div>
        }>
            <div class={styles.row} role="presentation" style={{ transform: `translateY(${row().top}px)` }}>
                <Index each={layout().choices.slice(row().start, row().start + row().count)}>{(choice, at) => {
                    const index = () => row().start + at;
                    // choices come from the validated icon/emoji catalogs, so split the prefix
                    // directly instead of running Intl.Segmenter via parseSymbol on every cell
                    const drawn = () => props.draw(choice());
                    const isEmoji = () => drawn().startsWith("emoji:");
                    const isMonogram = () => drawn().startsWith("monogram:");
                    const glyph = () => (isEmoji() ? drawn().slice(6) : isMonogram() ? drawn().slice(9) : drawn());
                    return (
                        <div class={styles.cell} role="option" id={`${id}-${index()}`} data-index={index()}
                            tabindex={index() === active() ? 0 : -1}
                            aria-selected={choice() === props.selected}
                            aria-label={choice().name}
                            onPointerEnter={() => props.show(choice())}
                            onFocus={() => {
                                setActive(index());
                                props.show(choice());
                            }}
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
            onScroll={() => setScrollTop(scroller.scrollTop)}
            onKeyDown={onKeyDown}
            onPointerLeave={() => props.show(layout().choices[active()])}>
            <span ref={cellProbe} class={styles.cellProbe} aria-hidden="true" />
            <div ref={headingProbe} class={styles.headingProbe} aria-hidden="true">
                <PaperText preset="section" size={1}>M</PaperText>
            </div>
            <div ref={rowsBox} class={styles.rows}>
                <Index each={pooledRows()}>{(slot) => <Show when={slot()}>{renderRow}</Show>}</Index>
                <Show when={detachedFocused()}>{(row) => renderRow(row)}</Show>
            </div>
        </div>
    );
}
