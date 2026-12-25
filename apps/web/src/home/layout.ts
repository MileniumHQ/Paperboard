// Where Home's widgets are and may go: one grid of cells, or a phone's pages of them, that widgets never overlap on.
// The rules are the ones that Home itself keeps (`panels/home/src/layout.rs`).

/** A `PaperWidgetTile`, or anything else that takes cells. */
export interface Tile {
    key: string;
    x: number;
    y: number;
    size: Size;
}

export interface Size {
    w: number;
    h: number;
}

/** From "2x1". */
export function sizeOf(text: string): Size {
    const [w, h] = text.split("x").map(Number);
    return { w, h };
}

export interface Cell {
    x: number;
    y: number;
}

export interface Placement extends Cell {
    size: Size;
}

/** Cells next to each other on a phone's page. A window has as many more each time that it has room for them. */
export const PAGE = 4;
const MOST_CELLS = 32;
const MOST_PAGES = MOST_CELLS / PAGE;
const MIN_CELL = 96;
const MAX_CELL = 132;
/** Cells get this small before Home is drawn smaller instead. */
const FLOOR_CELL = 48;
/** A widget's smallest words can still be read. */
const SMALLEST = 0.8;
/** No widget is taller. */
const TALLEST = 4;
/** Cells beside the widgets that the gallery doesn't cover. */
const SPARE = 2;

const overlap = (a: Placement, b: Placement) =>
    a.x < b.x + b.size.w && b.x < a.x + a.size.w && a.y < b.y + b.size.h && b.y < a.y + a.size.h;

/** Whether nothing else is there. `rows` are those of a phone's page, which a widget never leaves. */
export function fits(tiles: Tile[], place: Placement, key?: string, rows?: number): boolean {
    const { x, y, size } = place;
    if (x < 0 || y < 0 || x + size.w > MOST_CELLS || y + size.h > MOST_CELLS) return false;
    if (rows !== undefined && ((x % PAGE) + size.w > PAGE || y + size.h > rows)) return false;
    return tiles.every((tile) => tile.key === key || !overlap(tile, place));
}

export const pageOf = (place: Cell) => Math.floor(place.x / PAGE);
const columns = (tiles: Tile[]) => tiles.reduce((most, tile) => Math.max(most, tile.x + tile.size.w), 0);
const rowsOf = (tiles: Tile[]) => tiles.reduce((most, tile) => Math.max(most, tile.y + tile.size.h), 1);

export interface Room {
    width: number;
    height: number;
    /** What's between a phone's cells and its sides. */
    gutter: number;
}

export interface Ground {
    cell: number;
    /** Cells across, and down. */
    across: number;
    rows: number;
    /** How much smaller than that it's drawn, and how far from the left. */
    scale: number;
    left: number;
    /** What it takes, with that. */
    width: number;
    height: number;
    /** Cells across that the gallery doesn't cover. */
    visible: number;
    /** 0 in a window. */
    pages: number;
    /** How far a widget is from the edges of its cells. */
    inset: number;
}

/** What `room` has for widgets, however many there are. */
export function across(room: Room): number {
    return Math.min(MOST_CELLS, Math.max(1, Math.floor(room.width / (PAGE * MIN_CELL))) * PAGE);
}

/** `spare` is an empty page to carry a widget to. */
export function phoneGround(room: Room, tiles: Tile[], spare: boolean): Ground {
    const cell = Math.max(FLOOR_CELL, (room.width - room.gutter * 2) / PAGE);
    const used = tiles.reduce((most, tile) => Math.max(most, pageOf(tile) + 1), 1);
    const pages = Math.min(MOST_PAGES, used + (spare ? 1 : 0));
    const rows = Math.max(TALLEST, Math.floor(room.height / cell));
    const height = Math.max(rows, rowsOf(tiles)) * cell;
    return { cell, across: pages * PAGE, rows, scale: 1, left: 0, width: pages * room.width, height, visible: pages * PAGE, pages, inset: Math.round(cell * 0.06) };
}

/**
 * Widgets stay where they are, whatever the room: where that's too little, all of it is drawn smaller. At rest it's as wide
 * as they are, in the middle. While it's arranged it's all of the window, and `covered` by the gallery at its right.
 */
export function windowGround(room: Room, tiles: Tile[], arranged: boolean, covered: number): Ground {
    const used = columns(tiles);
    const cells = Math.min(MOST_CELLS, Math.max(across(room), used));
    const cell = Math.max(FLOOR_CELL, Math.min(MAX_CELL, room.width / cells));
    const full = (arranged ? cells : Math.max(1, used)) * cell;
    let scale = Math.min(1, Math.max(SMALLEST, room.width / full));
    let left = Math.max(0, (room.width - full * scale) / 2);
    const kept = Math.min(cells, used + SPARE) * cell;
    const open = room.width - covered;
    if (covered && left + kept * scale > open) [scale, left] = [Math.min(scale, Math.max(SMALLEST, Math.max(open, 0) / kept)), 0];
    const rows = Math.max(Math.min(MOST_CELLS, rowsOf(tiles) + (arranged ? 1 : 0)), Math.floor(room.height / (cell * scale)));
    const visible = covered ? Math.max(1, Math.floor((open - left) / (cell * scale))) : cells;
    return { cell, across: cells, rows, scale, left, width: left + full * scale, height: rows * cell * scale, visible, pages: 0, inset: Math.round(cell * 0.06) };
}

/** The cell nearest to a widget's corner, given in pixels of the grid at its full size. None when its middle isn't on it. */
export function snap(ground: Ground, room: Room, left: number, top: number, size: Size): Placement | undefined {
    const { cell, pages } = ground;
    const [x, y] = [left + (size.w * cell) / 2, top + (size.h * cell) / 2];
    if (x < 0 || y < 0 || x >= (pages ? pages * room.width : ground.across * cell)) return;
    const within = (value: number, most: number) => Math.min(Math.max(0, most), Math.max(0, Math.round(value)));
    if (!pages) return { x: within(left / cell, ground.across - size.w), y: within(top / cell, MOST_CELLS), size };
    const page = Math.floor(x / room.width);
    const column = within((left - page * room.width - room.gutter) / cell, PAGE - size.w);
    return { x: page * PAGE + column, y: within(top / cell, ground.rows - size.h), size };
}

/** Where a widget is on the grid, in pixels. */
export function rectOf(ground: Ground, room: Room, { x, y, size }: Placement) {
    const { cell, inset, pages } = ground;
    const left = pages ? pageOf({ x, y }) * room.width + room.gutter + (x % PAGE) * cell : x * cell;
    return { left: left + inset, top: y * cell + inset, width: size.w * cell - inset * 2, height: size.h * cell - inset * 2 };
}
