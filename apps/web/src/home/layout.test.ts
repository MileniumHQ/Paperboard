import { expect, test } from "bun:test";
import { fits, phoneGround, rectOf, snap, type Tile, windowGround } from "./layout";

const at = (key: string, x: number, y: number, w: number, h: number): Tile => ({ key, x, y, size: { w, h } });

test("a window with too little room shows the same layout, smaller", () => {
    const tiles = [at("a", 0, 0, 4, 1), at("b", 8, 0, 4, 1)];
    const room = { width: 1100, height: 600, gutter: 0 };
    const rest = windowGround(room, tiles, false, 0);
    expect([rest.across, rest.scale, rest.left]).toEqual([12, 1, 0]);
    // The gallery covers what's at the right, so it's all a little smaller
    const arranged = windowGround(room, [at("a", 0, 0, 4, 1), at("b", 4, 0, 4, 1)], true, 332);
    expect(arranged.scale).toBe(0.8);
    expect(arranged.left).toBe(0);
    const few = windowGround(room, [at("a", 0, 0, 2, 1)], true, 332);
    expect(few.scale).toBe(1);
});

test("a widget lands in the cell nearest to it, and never over another or off Home", () => {
    const room = { width: 800, height: 600, gutter: 0 };
    const tiles = [at("a", 0, 0, 2, 1)];
    const ground = windowGround(room, tiles, true, 0);
    const { w, h } = { w: 2, h: 1 };
    expect(snap(ground, room, 130, 40, { w, h })).toEqual({ x: 1, y: 0, size: { w, h } });
    expect(snap(ground, room, -300, 0, { w, h })).toBeUndefined();
    expect(fits(tiles, { x: 1, y: 0, size: { w, h } })).toBe(false);
    expect(fits(tiles, { x: 1, y: 0, size: { w, h } }, "a")).toBe(true);
    expect(fits(tiles, { x: 31, y: 0, size: { w, h } })).toBe(false);
});

test("a phone's widget is on one page", () => {
    const room = { width: 390, height: 700, gutter: 12 };
    const tiles = [at("a", 4, 0, 4, 1)];
    const ground = phoneGround(room, tiles, true);
    expect(ground.pages).toBe(3);
    expect(rectOf(ground, room, tiles[0]).left).toBe(390 + 12 + ground.inset);
    // Its middle is on the second page, and it's too wide to begin further right
    expect(snap(ground, room, 390 + 180, 0, { w: 2, h: 1 })).toEqual({ x: 6, y: 0, size: { w: 2, h: 1 } });
    expect(fits([], { x: 3, y: 0, size: { w: 2, h: 1 } }, undefined, ground.rows)).toBe(false);
});
