// A dropdown whose choices its panel works out when they're asked for (the
// worlds a server has now), or the values a type lists (the servers there
// are): the latter in a block of its own, so a block can take its place.
// It asks each time it opens; until the answer comes it shows what it was
// last told. A value no longer offered stays as it was saved, so a flow never
// changes under you: running it says the choice is gone. Only changing an
// input the dropdown follows (the software a version is of) moves it, to the
// first choice offered beside the new inputs.
import * as Blockly from "blockly";
import type { BlockChoice } from "@mileniumhq/paperapi";
import { errorMessage } from "@mileniumhq/paperapi";
import { t } from "../lang";

export const CHOICES_FIELD = "pb_field_choices";

/**
 * Which input of which block a dropdown's choices belong to, with the block's
 * other inputs set on the canvas (its choices may follow them), or which
 * type's values it lists (in a project, or not).
 */
export type ChoicesSource = { panelId: string; entry: string; input: string; inputs?: Record<string, unknown> } | { typeRef: string; project?: string };

/** What an optional dropdown of a type's values says for leaving it out: "none", or "any" for an event's filter. */
export type EmptyChoice = "none" | "any";

export interface ChoicesBackend {
    fetch(source: ChoicesSource): Promise<BlockChoice[]>;
    /** a fetch that failed, said where the person sees it */
    report(message: string): void;
    /** "other…": asks for a value, by the name of the input it goes in */
    prompt(name: string, answer: (value: string | null) => void): void;
}

let backend: ChoicesBackend | null = null;
const known = new Map<string, Blockly.MenuOption[]>();

const keyOf = (s: ChoicesSource) =>
    "typeRef" in s ? `type\u0000${s.typeRef}\u0000${s.project ?? ""}` : `${s.panelId}\u0000${s.entry}\u0000${s.input}${s.inputs ? `\u0000${JSON.stringify(s.inputs)}` : ""}`;

/**
 * What a block in a socket holds, when it's a value typed or picked on the
 * canvas: a text, a number, true or false, or a dropdown's choice. Anything
 * else is only known when it runs.
 */
function literalOf(block: Blockly.Block | null): unknown {
    if (!block) return undefined;
    switch (block.type) {
        case "text":
            return block.getFieldValue("TEXT");
        case "math_number":
            return Number(block.getFieldValue("NUM"));
        case "logic_boolean":
            return block.getFieldValue("BOOL") === "TRUE";
    }
    const choice = block.getField("VALUE");
    if (!(choice instanceof Blockly.FieldDropdown)) return undefined;
    const value = choice.getValue();
    if (typeof value !== "string") return undefined;
    try {
        return JSON.parse(value);
    } catch {
        return undefined; // quiet: not one of our dropdowns' choices, so not a value known here
    }
}

/** The other inputs of the block a dropdown sits in, as far as the canvas sets them. */
function siblingInputs(owner: Blockly.Block | null, own: string): Record<string, unknown> | undefined {
    if (!owner) return undefined;
    const inputs: Record<string, unknown> = {};
    for (const input of owner.inputList) {
        if (!input.name || input.name === own || !input.connection) continue;
        const value = literalOf(input.connection.targetBlock());
        if (value !== undefined && value !== null && value !== "") inputs[input.name] = value;
    }
    return Object.keys(inputs).length ? inputs : undefined;
}

/** A choice's value as the field keeps it: JSON, as the static dropdowns do. */
export const choiceValue = (value: BlockChoice["value"]) => JSON.stringify(value);

/** An optional dropdown left out: nothing, which runs as a missing input. */
export const NO_CHOICE = JSON.stringify(null);

/** A saved choice's label: its value as text. A value that isn't JSON was never one of ours, so it fails. */
function labelOf(value: string): string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch (err) {
        throw new Error(`The saved choice ${value} can't be read: ${errorMessage(err)}`);
    }
    return typeof parsed === "string" ? parsed : String(parsed);
}

/** Asks the panel for a dropdown's choices now, and keeps them for every dropdown of that input. */
export async function refreshChoices(source: ChoicesSource): Promise<void> {
    if (!backend) throw new Error("The choices dropdown was used before registerChoicesField");
    const asked = backend;
    const choices = await asked.fetch(source);
    // another editor is open, perhaps of another computer's project: the answer isn't about its choices
    if (backend !== asked) return;
    known.set(
        keyOf(source),
        choices.map((c) => [c.label, choiceValue(c.value)]),
    );
}

/**
 * The project a type's values are listed in for a dropdown: the project of
 * the block it's in, when that block is one of the type's own panel's.
 * Set by the editor, which knows how blocks are named.
 */
let projectOf: (holder: Blockly.Block | null, typeRef: string) => string | undefined = () => undefined;

export function setChoicesProject(find: typeof projectOf): void {
    projectOf = find;
}

interface FieldConfig {
    panelId?: string;
    entry?: string;
    input?: string;
    /** an input's choices declared up front, in place of asking for them */
    options?: [string, string][];
    typeRef?: string;
    empty?: EmptyChoice;
    /** the choices are suggestions: "other…" asks for any value of this kind, by name */
    other?: { kind: "text" | "number"; name: string };
    /** the block's other inputs the choices are listed by: changing one moves a value they don't offer */
    follows?: string[];
}

/** What leaving an optional input out is called in its dropdown. */
const emptyLabel = (empty: EmptyChoice): string => (empty === "any" ? t("canvas.choiceAny") : t("canvas.choiceNone"));

/** A dropdown with nothing to pick: empty text, which runs as a missing input. */
const NOTHING = choiceValue("");

/** The menu item that asks for a value the choices don't offer: not JSON, so never a choice of its own. */
const OTHER = "\u0000other";

class ChoicesField extends Blockly.FieldDropdown {
    // set after super(): the generator below runs inside it, before fields exist
    declare private config: FieldConfig;
    declare private incoming: string | undefined;
    /** which check of the inputs it follows is the newest: an older answer is dropped */
    declare private followed: number | undefined;

    static override fromJson(options: Blockly.FieldDropdownFromJsonConfig & FieldConfig): ChoicesField {
        const { panelId, entry, input, typeRef, empty, other, follows } = options;
        if (!typeRef && (!panelId || !entry || !input)) throw new Error(`${CHOICES_FIELD} needs panelId, entry and input, or a typeRef`);
        return new ChoicesField({
            ...(typeRef ? { typeRef } : { panelId, entry, input, ...(options.options ? { options: options.options } : {}), ...(other ? { other } : {}), ...(follows ? { follows } : {}) }),
            ...(empty ? { empty } : {}),
        });
    }

    constructor(config: FieldConfig) {
        super(function (this: Blockly.FieldDropdown) {
            return (this as ChoicesField).menu();
        });
        this.config = config;
        // super() asked before the field knew its input: ask again, and start on the first choice as a dropdown does
        this.setValue(this.getOptions(false).find((o) => o[1] !== OTHER)![1]);
    }

    /** Where the choices come from now: a type's are listed in the project of the block holding this one. */
    private source(): ChoicesSource | null {
        const c = this.config;
        if (!c || c.options) return null;
        if (c.typeRef) {
            const holder = this.getSourceBlock()?.getParent() ?? null;
            const project = projectOf(holder, c.typeRef);
            return { typeRef: c.typeRef, ...(project ? { project } : {}) };
        }
        const inputs = siblingInputs(this.getSourceBlock()?.getParent() ?? null, c.input!);
        return { panelId: c.panelId!, entry: c.entry!, input: c.input!, ...(inputs ? { inputs } : {}) };
    }

    private menu(): Blockly.MenuOption[] {
        const source = this.source();
        // until the choices beside these inputs are asked for, the ones asked up front name the value
        const offered = this.config?.options ?? (source ? (known.get(keyOf(source)) ?? ("inputs" in source && source.inputs ? known.get(keyOf({ ...source, inputs: undefined })) : undefined) ?? []) : []);
        // leaving an optional input out is a choice of its own, first
        const options: Blockly.MenuOption[] = this.config?.empty ? [[emptyLabel(this.config.empty), NO_CHOICE], ...offered] : [...offered];
        for (const value of [this.incoming, this.getValue()]) {
            if (value && value !== NOTHING && value !== OTHER && !options.some((o) => o[1] === value)) options.push([labelOf(value), value]);
        }
        // with nothing to pick, or nothing picked yet, "none": an empty choice runs as a missing input, which the panel names.
        // An optional input's own "none" already is that.
        if (!this.config?.empty && (options.length === 0 || [this.incoming, this.getValue()].includes(NOTHING))) options.unshift([t("canvas.choiceNone"), NOTHING]);
        if (this.config?.other) options.push([t("canvas.choiceOther"), OTHER]);
        return options;
    }

    protected override onItemSelected_(menu: Blockly.Menu, menuItem: Blockly.MenuItem): void {
        const other = this.config.other;
        if (!other || menuItem.getValue() !== OTHER) {
            super.onItemSelected_(menu, menuItem);
            return;
        }
        promptFor(other.name, (answer) => {
            const text = answer?.trim();
            if (!text) return;
            const value = other.kind === "number" ? Number(text) : text;
            if (typeof value === "number" && !Number.isFinite(value)) {
                backend?.report(`${other.name} must be a number, not "${text}"`);
                return;
            }
            this.setValue(choiceValue(value));
        });
    }

    protected override doClassValidation_(value?: string): string | null {
        // "other…" asks for a value; it is never one
        if (typeof value !== "string" || value === OTHER) return null;
        // an optional input's nothing is leaving it out
        if (value === NOTHING && this.config?.empty) value = NO_CHOICE;
        this.incoming = value;
        this.getOptions(false);
        this.incoming = undefined;
        return value;
    }

    /** Whether changing `input` beside it can change what it offers. */
    follows(input: string): boolean {
        return this.config.follows?.includes(input) ?? false;
    }

    /**
     * An input it follows changed: asks for the choices offered now, and a
     * value those don't hold moves to the first one, or to "none" when there
     * are none. A suggestion's typed value stays while nothing is suggested.
     */
    async follow(): Promise<void> {
        const source = this.source();
        if (!source || "typeRef" in source) return;
        const check = (this.followed = (this.followed ?? 0) + 1);
        await refreshChoices(source);
        if (check !== this.followed || !this.getSourceBlock() || this.getSourceBlock()!.isDisposed()) return;
        const value = this.getValue();
        if (value === NOTHING || value === NO_CHOICE) return;
        const offered = known.get(keyOf(source)) ?? [];
        if (offered.some((o) => o[1] === value)) return;
        if (offered.length) this.setValue(offered[0]![1]);
        else if (!this.config.other) this.setValue(NOTHING);
    }

    protected override showEditor_(e?: MouseEvent): void {
        if (this.config.options) {
            super.showEditor_(e);
            return;
        }
        const source = this.source();
        if (!source) throw new Error("This dropdown was opened before it knew where its choices come from");
        refreshChoices(source).then(
            () => {
                this.getOptions(false);
                super.showEditor_(e);
            },
            (err: unknown) => {
                backend?.report(t("canvas.choicesFailed", { error: errorMessage(err) }));
                super.showEditor_(e);
            },
        );
    }
}

/** The dropdowns in `parent`'s inputs that follow its input `changed`. */
function followers(parent: Blockly.Block | null, changed: string | null | undefined): ChoicesField[] {
    if (!parent || !changed) return [];
    return parent.inputList.flatMap((input) => {
        const field = input.name !== changed ? input.connection?.targetBlock()?.getField("VALUE") : null;
        return field instanceof ChoicesField && field.follows(changed) ? [field] : [];
    });
}

/** The name of the input of `parent` that holds `child`. */
function inputHolding(parent: Blockly.Block | null, child: Blockly.Block | null): string | undefined {
    return child ? parent?.inputList.find((input) => input.connection?.targetBlock() === child)?.name : undefined;
}

/**
 * A change someone made on the canvas: a value typed or picked in a block's
 * input, or a block put in or taken out of one. The block's dropdowns that
 * follow that input check what they hold against the choices offered now.
 * Settles once they all have; one that couldn't ask says so where the person sees it.
 */
export async function followInputs(event: Blockly.Events.Abstract): Promise<void> {
    const ws = event.workspaceId ? Blockly.Workspace.getById(event.workspaceId) : null;
    if (!ws || event.isUiEvent) return;
    const fields: ChoicesField[] = [];
    if (event.type === Blockly.Events.BLOCK_CHANGE) {
        const change = event as Blockly.Events.BlockChange;
        const changed = change.element === "field" && change.blockId ? ws.getBlockById(change.blockId) : null;
        const parent = changed?.getParent() ?? null;
        fields.push(...followers(parent, inputHolding(parent, changed)));
    } else if (event.type === Blockly.Events.BLOCK_MOVE) {
        const move = event as Blockly.Events.BlockMove;
        if (move.oldParentId === move.newParentId && move.oldInputName === move.newInputName) return;
        fields.push(...followers(move.oldParentId ? ws.getBlockById(move.oldParentId) : null, move.oldInputName));
        fields.push(...followers(move.newParentId ? ws.getBlockById(move.newParentId) : null, move.newInputName));
    }
    await Promise.all(
        fields.map((field) =>
            field.follow().catch((err: unknown) => backend?.report(t("canvas.choicesFailed", { error: errorMessage(err) }))),
        ),
    );
}

/** Asks for a value by the input's name, which is also what the empty field says it takes. */
function promptFor(name: string, answer: (value: string | null) => void): void {
    if (!backend) throw new Error("The choices dropdown was used before registerChoicesField");
    backend.prompt(name, answer);
}

/** Registers the field with Blockly, asking `with` for choices. */
export function registerChoicesField(with_: ChoicesBackend): void {
    backend = with_;
    // what another editor was told may be another computer's
    known.clear();
    if (!Blockly.registry.hasItem(Blockly.registry.Type.FIELD, CHOICES_FIELD)) Blockly.fieldRegistry.register(CHOICES_FIELD, ChoicesField);
}
