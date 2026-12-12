// The field text is typed into. Empty, it shows what goes in it, the way
// PaperUI's inputs do: the type of the socket it fills ("Text", "Player",
// "URL"), faint. Blockly's text block wraps its field in big quote marks;
// this panel's text block is just the field.
import * as Blockly from "blockly";
import { t } from "../lang";

export const TEXT_FIELD = "pb_field_text";
/** the class of a field showing its placeholder */
export const PLACEHOLDER_CLASS = "paperFieldPlaceholder";

/** What fills a field's socket, by the block the field's block plugs into and that block's input; `own` when nothing names it. */
type Placeholders = (parent: Blockly.Block | null, input: string | null, own: string | null) => string;

let placeholderOf: Placeholders = () => {
    throw new Error("The text field was drawn before setTextPlaceholders");
};

/** Says what each socket's text field shows when empty; the page knows each panel's input names. */
export function setTextPlaceholders(resolve: Placeholders): void {
    placeholderOf = resolve;
}

/** What an empty field shows: its socket's name, or `own` (a Secret's "Secret") where a built-in socket names none of its own. */
export function placeholderFor(parent: Blockly.Block | null, input: string | null, own: string | null = null): string {
    return placeholderOf(parent, input, own);
}

export class PaperTextField extends Blockly.FieldTextInput {
    private placeholder = "";

    static override fromJson(options: Blockly.FieldTextInputFromJsonConfig): PaperTextField {
        return new PaperTextField(options.text ?? "");
    }

    /** Works out the placeholder where the field's block sits now; called as its block is drawn, so a change is measured. */
    refreshPlaceholder(): void {
        const block = this.getSourceBlock();
        const parent = block?.getParent() ?? null;
        const next = placeholderFor(parent, parent && block ? (parent.getInputWithBlock(block)?.name ?? null) : null);
        if (next === this.placeholder) return;
        this.placeholder = next;
        if (!this.getValue()) this.isDirty_ = true;
    }

    protected override getDisplayText_(): string {
        return this.getValue() ? super.getDisplayText_() : this.placeholder;
    }

    protected override render_(): void {
        super.render_();
        this.textElement_?.classList.toggle(PLACEHOLDER_CLASS, !this.getValue());
    }
}

if (!Blockly.registry.hasItem(Blockly.registry.Type.FIELD, TEXT_FIELD)) Blockly.fieldRegistry.register(TEXT_FIELD, PaperTextField);

/** Blockly's text block, without its quote marks. */
export const textBlock = () => ({
    type: "text",
    message0: "%1",
    args0: [{ type: TEXT_FIELD, name: "TEXT", text: "" }],
    output: "String",
    style: "text_blocks",
    tooltip: t("canvas.textTooltip"),
});
