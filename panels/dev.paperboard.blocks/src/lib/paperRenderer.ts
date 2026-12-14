// Blocks drawn the Scratch way: Blockly's zelos renderer puts a value inside
// the block it feeds (a rounded pill, or a hexagon for true or false), and
// steps stack on a notch. Here it's sized, spaced, rounded and lettered by
// PaperUI's tokens, coloured by blockStyles.ts, and every block shows its
// icon before its text; one that runs on another computer than its
// project's shows that computer's symbol after it.
import { parseSymbol, type PaperSymbol } from "@mileniumhq/paperapi/symbol";
import * as Blockly from "blockly";
import { token, tokenPixels } from "./tokens";
import { getVarCss } from "@mileniumhq/paperui";
import { blockComputer, blockIcon, blockStyles, type BlockIcon } from "./blockStyles";
import { PaperTextField, PLACEHOLDER_CLASS } from "./textField";
import { PaperSecretField } from "./secretField";
import { RESULTS_ICON } from "./results";
import { PROGRESS_CSS, drawProgress } from "./progress";
import { t } from "../lang";

export const PAPER_RENDERER = "paper";
const ICON_FIELD = "PAPER_ICON";
const COMPUTER_FIELD = "PAPER_COMPUTER";
/** the class of a built-in block's symbol */
const SYMBOL_CLASS = "paperBlockSymbol";
/** Blockly sizes block text in points */
const POINTS_PER_PIXEL = 0.75;



/** Block text: PaperUI's smallest text, a touch heavier to read on colour. */
function blockFont() {
    return { family: token("--paper-font-family"), weight: token("--paper-weight-semibold"), pixels: tokenPixels("--paper-text-size-1") };
}

/** A block's icon: as tall as its text. */
const ICON_SIZE = "--paper-icon-size-tiny";

/**
 * Waits for the fonts blocks are drawn in: Blockly measures text once, so a
 * block measured in a stand-in font keeps the stand-in's size.
 */
export async function loadBlockFonts(): Promise<void> {
    const font = blockFont();
    const loads = [
        document.fonts.load(`${font.weight} ${font.pixels}px ${font.family}`),
        document.fonts.load(`${tokenPixels(ICON_SIZE)}px ${token("--paper-icon-font-family")}`, "extension"),
    ];
    for (const faces of await Promise.all(loads)) if (faces.length === 0) throw new Error("PaperUI's fonts aren't on this page");
}

/** PaperUI's colours and font, as a Blockly theme. */
export function paperTheme(): Blockly.Theme {
    const font = blockFont();
    return Blockly.Theme.defineTheme("paper", {
        name: "paper",
        blockStyles: blockStyles(),
        // the canvas: the app's surface, dotted (the grid, in Editor.tsx)
        componentStyles: {
            workspaceBackgroundColour: token("--paper-surface-app"),
            scrollbarColour: token("--paper-border-strong"),
            insertionMarkerColour: token("--paper-text"),
        },
        fontStyle: { family: font.family, weight: font.weight, size: font.pixels * POINTS_PER_PIXEL },
        // a block that starts a flow is flat on top, with nothing to stack under
        startHats: false,
    });
}

/**
 * Blockly draws the symbol as an SVG label, so zelos keeps it at the start
 * of the row. Only Material names need the icon font.
 */
class SymbolField extends Blockly.FieldLabel {
    constructor(symbol: PaperSymbol) {
        super(symbol, parseSymbol(symbol).kind === "icon" ? SYMBOL_CLASS : undefined);
    }

    // the glyph's name draws the symbol, but isn't the block's text: a
    // screen reader or a search reads "Wait", not "alt_route Wait"
    protected override getText_(): string {
        return "";
    }

    protected override getDisplayText_(): string {
        const parts = parseSymbol(this.getValue()!);
        return parts.kind === "icon" ? parts.name : parts.kind === "emoji" ? parts.emoji : parts.text;
    }

    protected override updateSize_(): void {
        if (parseSymbol(this.getValue()!).kind !== "icon") return super.updateSize_();
        // a Material symbol is as wide as it is tall
        const size = tokenPixels(ICON_SIZE);
        this.size_ = new Blockly.utils.Size(size, size);
        this.textElement_!.setAttribute("x", "0");
        this.textElement_!.setAttribute("y", String(size / 2));
        this.textElement_!.setAttribute("dominant-baseline", "central");
    }
}

function iconField(icon: BlockIcon): Blockly.Field {
    if ("symbol" in icon) return new SymbolField(icon.symbol);
    const size = tokenPixels(ICON_SIZE);
    return new Blockly.FieldImage(icon.src, size, size, "");
}

/** the class of the gear a block's parts open from */
const GEAR_CLASS = "paperBlockGear";

/**
 * A block's gear, as PaperUI draws a button on the block: a Material Symbol on
 * a chip in the shade its dropdowns take, in place of Blockly's own drawing
 * on a hard-coded blue square. Done as it's drawn, for the same reason as the
 * block's icon.
 */
function paperGear(block: Blockly.BlockSvg): void {
    for (const icon of block.getIcons()) {
        // Blockly's gear for a block's parts, or ours for what a command gives back
        const type = icon.getType();
        if (!type.equals(Blockly.icons.IconType.MUTATOR) && !type.equals(RESULTS_ICON)) continue;
        const root = icon.getFocusableElement() as SVGGElement;
        const chip = root.querySelector<SVGRectElement>("rect.blocklyIconShape");
        if (!chip) throw new Error(`Blockly drew ${block.type}'s gear without its shape`);
        // inline, as Blockly's own stylesheet sets the fill this replaces
        chip.style.fill = block.getColourTertiary();
        if (root.querySelector(`.${GEAR_CLASS}`)) continue;
        for (const drawn of root.querySelectorAll(".blocklyIconSymbol, circle.blocklyIconShape")) drawn.remove();
        const glyph = Blockly.utils.dom.createSvgElement(Blockly.utils.Svg.TEXT, { class: `blocklyText ${SYMBOL_CLASS} ${GEAR_CLASS}`, "text-anchor": "middle", "dominant-baseline": "central" }, root);
        glyph.textContent = "settings";
        const middle = String(Number(chip.getAttribute("width")) / 2);
        glyph.setAttribute("x", middle);
        glyph.setAttribute("y", middle);
    }
}

function sameIcon(field: Blockly.Field, icon: BlockIcon): boolean {
    return "symbol" in icon ? field instanceof SymbolField && field.getValue() === icon.symbol : field instanceof Blockly.FieldImage && field.getValue() === icon.src;
}

// the blocks whose tooltip says the computer they run on
const toldWhere = new WeakSet<Blockly.BlockSvg>();

/** Its tooltip says where it runs too, by the computer's name as it is when it's read. */
function tellWhere(block: Blockly.BlockSvg): void {
    if (toldWhere.has(block)) return;
    toldWhere.add(block);
    const own = block.tooltip;
    block.setTooltip(() => {
        const said = typeof own === "function" ? own.call(block) : own;
        const where = t("canvas.runsOn", { computer: blockComputer(block)!.name });
        return said ? `${said}\n${where}` : where;
    });
}

/**
 * Puts the block's icon first in its first row, and for a block that runs
 * on another computer, that computer's symbol after it. Done as it's drawn,
 * so it holds for any block, Blockly's included, after one rebuilds its rows
 * (a "join" given more items). Shadows, the values typed into a socket, have none.
 */
function placeIcon(block: Blockly.BlockSvg): void {
    const first = block.isShadow() ? undefined : block.inputList[0];
    const wanted: [string, BlockIcon][] = [];
    if (first) {
        wanted.push([ICON_FIELD, blockIcon(block)]);
        const computer = blockComputer(block);
        if (computer) {
            wanted.push([COMPUTER_FIELD, { symbol: computer.icon }]);
            tellWhere(block);
        }
    }
    const placed = (name: string, icon: BlockIcon, at: number) => {
        const field = block.getField(name);
        return field !== null && first!.fieldRow[at] === field && sameIcon(field, icon);
    };
    const present = [ICON_FIELD, COMPUTER_FIELD].filter((name) => block.getField(name));
    if (present.length === wanted.length && wanted.every(([name, icon], at) => placed(name, icon, at))) return;
    for (const name of [ICON_FIELD, COMPUTER_FIELD]) block.getField(name)?.getParentInput().removeField(name, true);
    wanted.forEach(([name, icon], at) => first!.insertFieldAt(at, iconField(icon), name));
}

/**
 * A value block that is only its field (a text or a number) is drawn by
 * zelos as the field itself, painted once in the field's colour, when the
 * field is first drawn. Here only a shadow, the value typed into a socket,
 * is just its field: every other block shows its icon (placeIcon), which is
 * added after the field decided, so a text or number block would paint
 * itself white with a white icon on it, and keep the first theme's colour.
 * Such a block is its colour with PaperUI's field in it, as any block is.
 */
// Blockly's FieldInput, which its text and number fields extend, isn't exported on its own
const fieldInput: Blockly.Field = Object.getPrototypeOf(Blockly.FieldTextInput.prototype);
const isFullBlockField = fieldInput.isFullBlockField;
fieldInput.isFullBlockField = function (this: Blockly.Field): boolean {
    return isFullBlockField.call(this) && this.getSourceBlock()!.isShadow();
};

class PaperConstants extends Blockly.zelos.ConstantProvider {
    constructor() {
        // zelos measures in grid units: a sixth of PaperUI's gap, so its
        // padding, notches and heights follow the gap, at half Scratch's size
        super(tokenPixels("--paper-uigap") / 6);
        // every corner is PaperUI's small radius, as its inputs and menu items
        // are; it's also the least a block's top and bottom rows are
        this.CORNER_RADIUS = tokenPixels("--paper-border-radius-half");
        this.TOP_ROW_MIN_HEIGHT = this.CORNER_RADIUS;
        this.BOTTOM_ROW_MIN_HEIGHT = this.CORNER_RADIUS;
        this.FIELD_BORDER_RECT_RADIUS = this.CORNER_RADIUS;
        // a dropdown opens as PaperUI's menu, not in its block's colour
        this.FIELD_DROPDOWN_COLOURED_DIV = false;
    }

    /** The colours read from the page: again on every theme change, so light and dark follow the app. */
    override setDynamicProperties_(theme: Blockly.Theme): void {
        super.setDynamicProperties_(theme);
        this.SELECTED_GLOW_COLOUR = token("--paper-primary");
        // a value typed into a socket: PaperUI's text field
        this.FIELD_BORDER_RECT_COLOUR = token("--paper-field");
    }

    /** A value is a rounded rectangle, as every other edge is, not Scratch's pill. */
    override makeRounded(): ReturnType<Blockly.zelos.ConstantProvider["makeRounded"]> {
        return { ...this.makeSquared(), type: this.SHAPES["ROUND"]! } as ReturnType<Blockly.zelos.ConstantProvider["makeRounded"]>;
    }

    // Blockly's renderer CSS, with PaperUI's colours where zelos has Scratch's
    override getCSS_(selector: string): string[] {
        const font = `${this.FIELD_TEXT_FONTWEIGHT} ${this.FIELD_TEXT_FONTSIZE}pt ${this.FIELD_TEXT_FONTFAMILY}`;
        const fieldText = [">text", ">g>text"].flatMap((child) => [`${selector} .blocklyNonEditableField${child}`, `${selector} .blocklyEditableField${child}`]).join(",");
        return [
            `${selector} .blocklyText, ${selector} .blocklyFlyoutLabelText { font: ${font}; }`,
            `${selector} .blocklyTextInputBubble textarea { font-weight: ${getVarCss("weight-regular")}; }`,
            `${selector} .blocklyText { fill: ${getVarCss("on-color")}; }`,
            `${selector} .${SYMBOL_CLASS} { font-family: ${getVarCss("icon-font-family")}; font-size: ${getVarCss("icon-size-tiny")}; font-weight: ${getVarCss("weight-regular")}; font-variation-settings: "FILL" 1, "wght" 500, "GRAD" 0, "opsz" 14; }`,
            // a field you type into, as PaperUI's input
            `${selector} .blocklyNonEditableField>rect:not(.blocklyDropdownRect), ${selector} .blocklyEditableField>rect:not(.blocklyDropdownRect) { fill: ${getVarCss("field")}; }`,
            `${fieldText} { fill: ${getVarCss("text")}; }`,
            // an empty field says what goes in it, as PaperUI's placeholders do
            `${selector} .${PLACEHOLDER_CLASS} { fill: ${getVarCss("text-faint")} !important; font-weight: ${getVarCss("weight-regular")}; }`,
            // a typed-in value (a shadow that's only its text field) is PaperUI's field. Blockly paints it
            // with the colour it had when the field was first drawn, so the theme is followed here
            // instead; on the canvas the block takes the click, so its field is marked non-editable
            `${selector} .blocklyShadow:has(> .blocklyInputField) > .blocklyPath { fill: ${getVarCss("field")}; }`,
            // every block and every field has an edge, so each reads apart from what it sits on
            `${selector} .blocklyPath { stroke-width: ${getVarCss("border-width")}; }`,
            `${selector} .blocklyShadow>.blocklyPath, ${selector} .blocklyNonEditableField>rect:not(.blocklyDropdownRect), ${selector} .blocklyEditableField>rect:not(.blocklyDropdownRect) { stroke: ${getVarCss("border-strong")}; stroke-width: ${getVarCss("border-width")}; }`,
            `${selector} .blocklyFlyoutLabelText { fill: ${getVarCss("text-subtle")}; }`,
            `${selector} .blocklyText.blocklyBubbleText { fill: ${getVarCss("text")}; }`,
            `${selector} .blocklyDraggable:not(.blocklyDisabled) .blocklyEditableField:not(.blocklyEditing):hover>rect, ${selector} .blocklyDraggable:not(.blocklyDisabled) .blocklyEditableField:not(.blocklyEditing):hover>.blocklyPath { stroke: ${getVarCss("primary")}; stroke-width: ${getVarCss("thick-border-width")}; }`,
            `${selector} .blocklyHtmlInput { font-family: ${this.FIELD_TEXT_FONTFAMILY}; font-weight: ${this.FIELD_TEXT_FONTWEIGHT}; color: ${getVarCss("text")}; background: ${getVarCss("field")}; }`,
            `${selector} .blocklyDropdownText { fill: ${getVarCss("on-color")} !important; }`,
            `${selector}.blocklyWidgetDiv .blocklyMenuItem, ${selector}.blocklyDropDownDiv .blocklyMenuItem { font-family: ${this.FIELD_TEXT_FONTFAMILY}; }`,
            `${selector}.blocklyDropDownDiv .blocklyMenuItemContent { color: ${getVarCss("on-color")}; }`,
            `${selector} .blocklyHighlightedConnectionPathVisible { stroke: ${getVarCss("primary")}; }`,
            `${selector} .blocklyDisabledPattern > .blocklyOutlinePath { fill: var(--blocklyDisabledPattern); }`,
            // a block's gear: a chip as its dropdowns are, never faded; under the pointer it's ringed as they are
            `${selector} .blocklyIconGroup.blocklyMutatorIcon { opacity: 1; }`,
            `${selector} .blocklyMutatorIcon>.blocklyIconShape { stroke: none; rx: ${getVarCss("uigap-third")}; ry: ${getVarCss("uigap-third")}; }`,
            `${selector} .blocklyMutatorIcon:hover>.blocklyIconShape { stroke: ${getVarCss("primary")}; stroke-width: ${getVarCss("thick-border-width")}; }`,
            `${selector} .${GEAR_CLASS} { pointer-events: none; }`,
            `${selector} .blocklyInsertionMarker>.blocklyPath { fill-opacity: ${this.INSERTION_MARKER_OPACITY}; stroke: none; }`,
            `${selector} .blocklySelected>.blocklyPath.blocklyPathSelected { fill: none; filter: var(--blocklySelectedGlowFilter); }`,
            ...PROGRESS_CSS(selector),
        ];
    }
}

/** A block's top edge: square on its left where it sits under another block, so the two meet flush. */
class PaperTopRow extends Blockly.zelos.TopRow {
    override hasLeftSquareCorner(block: Blockly.BlockSvg): boolean {
        return super.hasLeftSquareCorner(block) || block.getPreviousBlock()?.getNextBlock() === block;
    }
}

/** A block's bottom edge: square on its left where another block hangs under it. */
class PaperBottomRow extends Blockly.zelos.BottomRow {
    override hasLeftSquareCorner(block: Blockly.BlockSvg): boolean {
        return super.hasLeftSquareCorner(block) || !!block.getNextBlock();
    }
}

/**
 * zelos rounds every left corner, Scratch's way. At PaperUI's radius, two
 * stacked blocks then leave a notch between them where the canvas shows
 * through, so a stack's inner corners are square, as Blockly's other
 * renderers draw them; its first and last blocks keep theirs.
 */
class PaperRenderInfo extends Blockly.zelos.RenderInfo {
    constructor(renderer: PaperRenderer, block: Blockly.BlockSvg) {
        super(renderer, block);
        this.topRow = new PaperTopRow(this.constants_);
        this.bottomRow = new PaperBottomRow(this.constants_);
    }

    // Beside a tall value, zelos trims the gaps above and below a C's mouth
    // to Scratch's size. Under PaperUI's radius that's less than the C's own
    // corner, which then overhangs its mouth: the blocks inside sit off its
    // edge, with a sliver of canvas under the last one.
    protected override finalizeVerticalAlignment_(): void {
        super.finalizeVerticalAlignment_();
        const corner = this.constants_.INSIDE_CORNERS.height;
        for (const row of this.rows) {
            if (row instanceof Blockly.blockRendering.SpacerRow && (row.precedesStatement || row.followsStatement)) row.height = Math.max(row.height, corner);
        }
    }

    // zelos spaces a notch from a rounded corner only; from a square one it
    // would fall to its padding, and the block would sit off its stack's line
    override getInRowSpacing_(prev: Blockly.blockRendering.Measurable | null, next: Blockly.blockRendering.Measurable | null): number {
        if (prev && next && Blockly.blockRendering.Types.isLeftSquareCorner(prev) && Blockly.blockRendering.Types.isPreviousOrNextConnection(next)) {
            return (next as Blockly.blockRendering.PreviousConnection).notchOffset;
        }
        return super.getInRowSpacing_(prev, next);
    }
}

class PaperRenderer extends Blockly.zelos.Renderer {
    protected override makeConstants_(): Blockly.zelos.ConstantProvider {
        return new PaperConstants();
    }

    protected override makeRenderInfo_(block: Blockly.BlockSvg): Blockly.zelos.RenderInfo {
        return new PaperRenderInfo(this, block);
    }

    override render(block: Blockly.BlockSvg): void {
        placeIcon(block);
        for (const input of block.inputList) for (const field of input.fieldRow) if (field instanceof PaperTextField || field instanceof PaperSecretField) field.refreshPlaceholder();
        super.render(block);
        paperGear(block);
        // a running block's fill follows its outline and colour
        drawProgress(block);
    }
}

Blockly.blockRendering.register(PAPER_RENDERER, PaperRenderer);
