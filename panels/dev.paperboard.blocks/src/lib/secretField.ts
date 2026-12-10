// The Secret block's field: a key, a token or a password, kept in Blocks'
// vault (the secrets API) and named in the flow by its vault name alone. It
// shows ••••• once this computer's vault holds it, and otherwise what goes
// in it, faint, as an empty text field does ("Secret", "Token"). Clicking it
// asks for a new one: its text is never shown again.
import * as Blockly from "blockly";
import { SECRET_MASK } from "@mileniumhq/paperapi";
import { PLACEHOLDER_CLASS, placeholderFor } from "./textField";
import { BUILTIN } from "./names";
import { SECRET_NAME_PREFIX } from "./secretNames";

export const SECRET_FIELD = "pb_field_secret";

/** What the editor does for a secret field: whether the vault holds a name, and asking for a new one. */
export interface SecretEditor {
    holds(name: string): boolean;
    /** asks for a new secret; the vault name it was kept under, "" to clear the field, or null when nothing changes */
    ask(field: PaperSecretField, placeholder: string, set: boolean): Promise<string | null>;
}

let editor: SecretEditor | null = null;

/** Says how secret fields are shown and edited; the page holds the vault's names. */
export function setSecretEditor(next: SecretEditor | null): void {
    editor = next;
}

/**
 * Every vault name a secret field held in this editor: Undo can bring any of
 * them back, so a save keeps them in the vault while the editor is open.
 */
export const heldSecrets = new Set<string>();

export class PaperSecretField extends Blockly.Field<string> {
    override SERIALIZABLE = true;
    override EDITABLE = true;
    private shown = "";

    static override fromJson(options: Blockly.FieldConfig & { value?: string }): PaperSecretField {
        return new PaperSecretField(options.value ?? "");
    }

    constructor(value: string) {
        super(value);
    }

    protected override doClassValidation_(value?: unknown): string | null {
        return typeof value === "string" && (value === "" || value.startsWith(SECRET_NAME_PREFIX)) ? value : null;
    }

    protected override doValueUpdate_(value: string): void {
        if (this.value_) heldSecrets.add(this.value_);
        if (value) heldSecrets.add(value);
        super.doValueUpdate_(value);
    }

    /** Whether this computer's vault holds the secret the field names. */
    isSet(): boolean {
        const name = this.getValue();
        return !!name && !!editor?.holds(name);
    }

    private placeholder(): string {
        const block = this.getSourceBlock();
        const parent = block?.getParent() ?? null;
        return placeholderFor(parent, parent && block ? (parent.getInputWithBlock(block)?.name ?? null) : null, "Secret");
    }

    /** Works out what it shows where its block sits now; called as its block is drawn, so a change is measured. */
    refreshPlaceholder(): void {
        const next = this.isSet() ? SECRET_MASK : this.placeholder();
        if (next === this.shown) return;
        this.shown = next;
        this.isDirty_ = true;
    }

    protected override getText_(): string {
        return this.shown;
    }

    protected override render_(): void {
        super.render_();
        this.textElement_?.classList.toggle(PLACEHOLDER_CLASS, !this.isSet());
    }

    protected override showEditor_(): void {
        if (!editor) throw new Error("A secret was edited before the editor could keep one");
        editor.ask(this, this.placeholder(), this.isSet()).then(
            (name) => {
                if (name === null) return;
                this.setValue(name);
                this.forceRerender();
            },
            // quiet: the editor shows why the secret wasn't kept; the field keeps what it had
            () => undefined,
        );
    }
}

if (!Blockly.registry.hasItem(Blockly.registry.Type.FIELD, SECRET_FIELD)) Blockly.fieldRegistry.register(SECRET_FIELD, PaperSecretField);

/** The Secret block: just its field, as the text block is. It plugs in wherever text or a secret goes. */
export const SECRET_BLOCK = {
    type: BUILTIN.secret,
    message0: "%1",
    args0: [{ type: SECRET_FIELD, name: "SECRET", value: "" }],
    output: ["Secret", "String"],
    style: "text_blocks",
    tooltip: "A key, token or password, kept on this computer and never shown",
};
