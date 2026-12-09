// How far a running block has come, on the canvas: the block fills with
// the dark shade of its colour from the left, as far as its panel says
// (BlockRunContext.progress). It's a copy of the block's outline over its
// own fill and under its text, clipped to that share, so a change moves one
// clip and never redraws the block.
import * as Blockly from "blockly";
import { getVarCss } from "@mileniumhq/paperui";
import { progressFill } from "./blockStyles";

const PROGRESS_CLASS = "paperBlockProgress";

/** How far each block on a canvas has come, while its panel says so. */
const shown = new WeakMap<Blockly.BlockSvg, number>();
/** The fill drawn on each block that has one. */
const overlays = new WeakMap<Blockly.BlockSvg, SVGPathElement>();
/** The fills fading out, as their blocks finished. */
const leaving = new WeakSet<SVGPathElement>();

/** A finished block's fill fades, then goes; at once when motion is reduced and there's no fade to wait for. */
function fadeOut(block: Blockly.BlockSvg, fill: SVGPathElement): void {
    if (leaving.has(fill)) return;
    leaving.add(fill);
    const gone = () => {
        if (!leaving.has(fill)) return;
        fill.remove();
        overlays.delete(block);
        leaving.delete(fill);
    };
    fill.style.opacity = "0";
    if (parseFloat(getComputedStyle(fill).transitionDuration) === 0) gone();
    else fill.addEventListener("transitionend", (event) => event.propertyName === "opacity" && gone());
}

/** The rules the fill is drawn by, for the canvas's stylesheet: the clip glides from one step to the next. */
export const PROGRESS_CSS = (selector: string) => [
    `${selector} .${PROGRESS_CLASS} { pointer-events: none; stroke-width: ${getVarCss("border-width")}; transition: clip-path ${getVarCss("short-transition")} ${getVarCss("ease-standard")}, opacity ${getVarCss("mid-transition")} ${getVarCss("ease-standard")}; }`,
];

/**
 * Brings the block's fill in line with how far it has come: drawn, moved, or
 * gone. Called once the block is drawn too, so its outline and colour follow
 * a change of shape or theme.
 */
export function drawProgress(block: Blockly.BlockSvg): void {
    const done = shown.get(block);
    const overlay = overlays.get(block);
    if (done === undefined) {
        if (overlay) fadeOut(block, overlay);
        return;
    }
    const outline = block.pathObject.svgPath;
    const fill = overlay ?? Blockly.utils.dom.createSvgElement(Blockly.utils.Svg.PATH, { class: PROGRESS_CLASS });
    if (!overlay) {
        outline.after(fill);
        overlays.set(block, fill);
    }
    // a block that runs again while its last fill fades keeps that fill
    leaving.delete(fill);
    fill.style.opacity = "";
    fill.setAttribute("d", outline.getAttribute("d") ?? "");
    fill.setAttribute("fill", progressFill(block));
    fill.setAttribute("stroke", block.getColourTertiary());
    // the clip is the block's own box, so its right edge is how far the block hasn't come
    fill.style.clipPath = `inset(0 ${((1 - done) * 100).toFixed(1)}% 0 0)`;
}

/** Shows how far a block has come, from 0 to 1, or (null) that it isn't saying. */
export function showProgress(block: Blockly.BlockSvg, done: number | null): void {
    if (done === null) shown.delete(block);
    else shown.set(block, done);
    drawProgress(block);
}
