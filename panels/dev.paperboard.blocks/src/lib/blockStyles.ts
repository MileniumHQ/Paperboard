// How blocks look: each style is a PaperUI role colour and an icon. Blockly's
// own blocks name their styles (logic_blocks, loop_blocks...), so they take
// the same look as this panel's. Each panel gets a colour of its own, and its
// blocks show its icon; a built-in block shows its own symbol.
import type { PaperSymbol } from "@mileniumhq/paperapi/symbol";
import * as Blockly from "blockly";
import { tokenHex } from "./tokens";
import { BUILTIN_SECTIONS } from "./blockDefs";
import { t } from "../lang";
import { BUILTIN, computerOfBlock, parseChoiceBlockType, parsePropertyBlockType, parseRegistryBlockType, splitPanel } from "./names";

/** A PaperUI role: --paper-<role> and --paper-<role>-deep. */
type Role = "primary" | "success" | "danger" | "warning" | "attention" | "extra-1" | "extra-2" | "extra-3";

interface Style {
    role: Role;
    /** the role's deep shade as the fill: a second section on one role */
    deep?: true;
    /** the Library section whose symbol the blocks show when they have none of their own; none for a panel's */
    section?: string;
}

const STYLES = {
    // "When Run is clicked"
    event_blocks: { role: "warning", section: "Flow" },
    loop_blocks: { role: "attention", section: "Flow" },
    logic_blocks: { role: "primary", section: "Logic" },
    math_blocks: { role: "success", section: "Math" },
    text_blocks: { role: "extra-3", section: "Text" },
    list_blocks: { role: "danger", section: "Lists" },
    data_blocks: { role: "extra-2", deep: true, section: "Data" },
    time_blocks: { role: "success", deep: true, section: "Time" },
    web_blocks: { role: "primary", deep: true, section: "Web" },
    variable_blocks: { role: "extra-2", section: "Variables" },
    variable_dynamic_blocks: { role: "extra-2", section: "Variables" },
    procedure_blocks: { role: "extra-1", section: "Functions" },
} as const satisfies Record<string, Style>;

export type BlockStyleName = keyof typeof STYLES;

/** The colours a panel can be: every role, then every role's deep shade. */
const PANEL_ROLES: Role[] = ["extra-1", "primary", "attention", "extra-3", "success", "extra-2", "danger", "warning"];
const PANEL_SWATCHES: Style[] = [...PANEL_ROLES.map((role) => ({ role })), ...PANEL_ROLES.map((role) => ({ role, deep: true as const }))];
const PANEL_STYLE_PREFIX = "panel_";


/** A #rrggbb colour with each channel at `share` of itself: toward black. */
function darkened(hex: string, share: number): string {
    const match = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!match) throw new Error(`${hex} isn't a #rrggbb colour, so blocks can't be drawn`);
    const n = parseInt(match[1]!, 16);
    const darker = (shift: number) => Math.round(((n >> shift) & 0xff) * share);
    return `#${[16, 8, 0].map((s) => darker(s).toString(16).padStart(2, "0")).join("")}`;
}

/** A block's edge, so it shows on its own fill. */
const edge = (hex: string) => darkened(hex, 0.72);

function blocklyStyle(style: Style): Partial<Blockly.Theme.BlockStyle> {
    const base = tokenHex(`--paper-${style.role}`);
    const deep = tokenHex(`--paper-${style.role}-deep`);
    const fill = style.deep ? deep : base;
    return { colourPrimary: fill, colourSecondary: deep, colourTertiary: edge(fill) };
}

/** Blockly's block styles, in PaperUI's colours (Blockly takes colours, not variables). */
export function blockStyles(): Record<string, Partial<Blockly.Theme.BlockStyle>> {
    return {
        ...Object.fromEntries(Object.entries(STYLES).map(([name, style]: [string, Style]) => [name, blocklyStyle(style)])),
        ...Object.fromEntries(PANEL_SWATCHES.map((style, i) => [`${PANEL_STYLE_PREFIX}${i}`, blocklyStyle(style)])),
    };
}

const panelSwatch = new Map<string, number>();

function hash(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return h >>> 0;
}

/**
 * Gives each panel a colour: the one its id picks, or the next free one when
 * another panel has it. Sorted, so the same panels get the same colours each
 * time; a panel seen later takes the next free colour then. A panel is one
 * colour on every computer.
 */
export function assignPanelStyles(panelIds: Iterable<string>): void {
    for (const id of [...new Set([...panelIds].map((named) => splitPanel(named).panelId))].sort()) {
        if (panelSwatch.has(id)) continue;
        const taken = new Set(panelSwatch.values());
        const start = hash(id) % PANEL_SWATCHES.length;
        let slot = start;
        // past every colour, panels share them
        for (let step = 0; step < PANEL_SWATCHES.length && taken.has(slot); step++) slot = (start + step + 1) % PANEL_SWATCHES.length;
        panelSwatch.set(id, slot);
    }
}

/** The style a panel's blocks wear. */
export function panelStyle(panelId: string): string {
    assignPanelStyles([panelId]);
    return `${PANEL_STYLE_PREFIX}${panelSwatch.get(splitPanel(panelId).panelId)!}`;
}

/** What a block shows before its text. */
export type BlockIcon = { src: string } | { symbol: string };

/** What a panel that declares no icon shows, as in the launcher. */
export const NO_PANEL_ICON = "dashboard";
/** What a project that has neither a picture nor a symbol shows. */
export const NO_PROJECT_ICON = "folder";

let panelIcon: ((panelId: string, blockType: string) => BlockIcon) | null = null;

/** The icon a panel's block shows; the page knows from the panel list. */
export function setPanelIcons(resolve: (panelId: string, blockType: string) => BlockIcon): void {
    panelIcon = resolve;
}

/** A computer as a block that runs there shows it. */
export interface ComputerLook {
    name: string;
    icon: PaperSymbol;
}

/** What a block shows of a computer that is no longer paired. */
const unpaired = (): ComputerLook => ({ name: t("canvas.unpaired"), icon: "link_off" });

let computerLook: ((computer: string) => ComputerLook | undefined) | null = null;

/** The paired computers' names and symbols; the page knows them from its computers. */
export function setComputerLooks(resolve: (computer: string) => ComputerLook | undefined): void {
    computerLook = resolve;
}

/** A paired computer as blocks show it, by its id. */
export function lookOf(computer: string): ComputerLook {
    if (!computerLook) throw new Error("The computers aren't known yet");
    return computerLook(computer) ?? unpaired();
}

/** The computer a block runs on, when that isn't its project's, or null. */
export function blockComputer(block: Blockly.Block): ComputerLook | null {
    const computer = computerOfBlock(block.type);
    return computer ? lookOf(computer) : null;
}

function panelOf(type: string): string {
    const registry = parseRegistryBlockType(type);
    if (registry) return registry.panelId;
    const typed = parsePropertyBlockType(type) ?? parseChoiceBlockType(type);
    if (typed) return typed.typeRef.slice(0, typed.typeRef.indexOf(":"));
    throw new Error(`${type} is styled as a panel's block but names no panel`);
}

/** Each built-in block's own symbol. */
const BLOCK_SYMBOLS: Record<string, string> = {
    [BUILTIN.onRun]: "play_arrow",
    [BUILTIN.wait]: "timer",
    [BUILTIN.waitUntil]: "hourglass_empty",
    [BUILTIN.log]: "terminal",
    [BUILTIN.stop]: "stop_circle",
    [BUILTIN.fail]: "error",
    [BUILTIN.attempt]: "safety_check",
    [BUILTIN.errorMessage]: "error",
    controls_if: "alt_route",
    controls_repeat_ext: "repeat",
    controls_whileUntil: "repeat",
    controls_forEach: "repeat",
    controls_flow_statements: "logout",
    logic_compare: "rule",
    logic_operation: "join",
    logic_negate: "block",
    logic_boolean: "toggle_on",
    logic_ternary: "call_split",
    [BUILTIN.hasValue]: "check_circle",
    math_number: "numbers",
    math_arithmetic: "calculate",
    math_single: "functions",
    math_round: "exposure",
    math_modulo: "percent",
    math_constrain: "unfold_less",
    math_number_property: "rule",
    math_on_list: "functions",
    math_random_int: "casino",
    math_random_float: "casino",
    [BUILTIN.randomId]: "fingerprint",
    text: "notes",
    [BUILTIN.secret]: "key",
    text_join: "join",
    text_length: "straighten",
    text_isEmpty: "check_box_outline_blank",
    [BUILTIN.textTest]: "search",
    text_indexOf: "search",
    text_charAt: "arrow_forward",
    text_getSubstring: "content_cut",
    text_changeCase: "text_fields",
    text_trim: "format_clear",
    text_replace: "find_replace",
    text_count: "numbers",
    text_reverse: "swap_horiz",
    [BUILTIN.toNumber]: "numbers",
    [BUILTIN.regexTest]: "regular_expression",
    [BUILTIN.regexFind]: "regular_expression",
    [BUILTIN.base64]: "lock",
    lists_create_empty: "format_list_bulleted",
    lists_create_with: "format_list_bulleted",
    lists_repeat: "repeat",
    lists_length: "straighten",
    lists_isEmpty: "check_box_outline_blank",
    lists_indexOf: "search",
    lists_getIndex: "arrow_forward",
    lists_setIndex: "edit",
    lists_getSublist: "content_cut",
    lists_split: "call_split",
    lists_sort: "sort",
    lists_reverse: "swap_vert",
    [BUILTIN.now]: "schedule",
    [BUILTIN.every]: "update",
    [BUILTIN.everyDay]: "today",
    [BUILTIN.onDays]: "date_range",
    [BUILTIN.forEachAt]: "format_list_numbered",
    [BUILTIN.textPad]: "format_indent_increase",
    [BUILTIN.numberFormat]: "123",
    [BUILTIN.dataSet]: "save",
    [BUILTIN.dataGet]: "database",
    [BUILTIN.dataChange]: "exposure_plus_1",
    [BUILTIN.dataHas]: "database_search",
    [BUILTIN.dataDelete]: "delete",
    [BUILTIN.dataKeys]: "key",
    [BUILTIN.timeFormat]: "event",
    [BUILTIN.timePart]: "calendar_month",
    [BUILTIN.timeAdd]: "more_time",
    [BUILTIN.webGet]: "download",
    [BUILTIN.webPost]: "upload",
    [BUILTIN.jsonParse]: "data_object",
    [BUILTIN.jsonText]: "data_object",
    [BUILTIN.getKey]: "key",
    variables_get: "data_object",
    variables_set: "edit",
    math_change: "exposure",
    variables_get_dynamic: "data_object",
    variables_set_dynamic: "edit",
};

/**
 * The style each drop preview had before it became one. As a block is
 * dragged near where it would snap on, Blockly shows a copy of it there, and
 * colours the copy by giving it a style named for the colour: the copy's own
 * style, which says what icon it shows, is kept here.
 */
const previewStyles = new WeakMap<Blockly.Block, string>();
const setInsertionMarker = Blockly.BlockSvg.prototype.setInsertionMarker;

Blockly.BlockSvg.prototype.setInsertionMarker = function (this: Blockly.BlockSvg, insertionMarker: boolean): void {
    if (insertionMarker && !this.isInsertionMarker()) previewStyles.set(this, this.getStyleName());
    setInsertionMarker.call(this, insertionMarker);
};

export function blockIcon(block: Blockly.Block): BlockIcon {
    // a drop preview shows its block's icon, so it's the size of the block it stands for
    const name = previewStyles.get(block) ?? block.getStyleName();
    if (name.startsWith(PANEL_STYLE_PREFIX)) {
        if (!panelIcon) throw new Error("The panels' icons aren't known yet");
        return panelIcon(panelOf(block.type), block.type);
    }
    const style: Style | undefined = STYLES[name as BlockStyleName];
    if (!style) throw new Error(`${block.type} has the style "${name}", which Blocks doesn't draw`);
    const own = BLOCK_SYMBOLS[block.type];
    if (own) return { symbol: own };
    const section = BUILTIN_SECTIONS.find((s) => s.id === style.section);
    if (!section) throw new Error(`The style "${name}" names the section "${style.section}", which the Library doesn't have`);
    return { symbol: section.icon };
}

function styleOf(block: Blockly.Block): Style {
    const name = block.getStyleName();
    const style: Style | undefined = name.startsWith(PANEL_STYLE_PREFIX) ? PANEL_SWATCHES[Number(name.slice(PANEL_STYLE_PREFIX.length))] : STYLES[name as BlockStyleName];
    if (!style) throw new Error(`${block.type} has the style "${name}", which Blocks doesn't draw`);
    return style;
}

/** The PaperUI colour a block is filled with, as a token's name: a field's for the value typed into it. */
export function blockFill(block: Blockly.Block): string {
    if (block.isShadow()) return "field";
    const style = styleOf(block);
    return style.deep ? `${style.role}-deep` : style.role;
}

/**
 * What a running block fills with, left to right, as it says how far it has
 * come: the dark shade of its colour. That's its role's deep shade, or for a
 * block already filled with that, a step past it, so the fill still shows.
 */
export function progressFill(block: Blockly.Block): string {
    const style = styleOf(block);
    const deep = tokenHex(`--paper-${style.role}-deep`);
    return style.deep ? darkened(deep, 0.82) : deep;
}
