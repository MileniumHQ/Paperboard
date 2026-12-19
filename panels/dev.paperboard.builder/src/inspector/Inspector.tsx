// The settings beside the page: the selected node's, or the page's own
// while nothing is selected. A header says what it is and where, then its
// own settings, the plain-word ones (Spacing, Align, Background), More
// settings folded away, what a button does when pressed, and Show when.
// Every change applies to the page at once (the editor saves it).
import { createMemo, For, Show } from "solid-js";
import { PaperButton, PaperCollapsible, PaperFlex, PaperIcon, PaperInput, PaperText } from "@mileniumhq/paperui";
import { createPreview, useEditor } from "../editor";
import { deleteSelected } from "../editor/selection";
import { specOf, type PropSpec } from "../lib/components";
import type { PageDocument, PropValue } from "../lib/contract";
import { labelOf, pathTo, updateNode } from "../lib/document";
import { PropControl } from "./controls";
import { Section } from "./Section";
import { ShowWhenField } from "../fields/ShowWhenField";
import { t } from "../lang";
import styles from "./Inspector.module.css";

/** The plain-word settings, which sit together after a node's content. */
const PLAIN = new Set<PropSpec["control"]>(["spacing", "align", "background"]);

export function Inspector() {
    const editor = useEditor();
    // keyed on the id: another node's settings are another view, the same node's stay as they are
    const shown = () => editor.selected() ?? editor.document()?.root.id;
    return (
        <PaperFlex direction="column" fullHeight scrollable="y" minHeight={0}>
            <Show when={shown()} keyed>
                {(id) => <NodeSettings id={id} />}
            </Show>
        </PaperFlex>
    );
}

function NodeSettings(props: { id: string }) {
    const editor = useEditor();
    const path = createMemo(() => {
        const doc = editor.document();
        return doc && pathTo(doc, props.id);
    });
    const node = () => path()?.at(-1);
    const values = () => editor.document()?.values ?? [];
    // a color dragged in a setting shows on the page until it's let go, and goes with these settings
    const preview = createPreview(editor);

    return (
        <Show when={node()}>
            {(shown) => {
                // a node keeps its type: the spec is read once
                const spec = specOf(shown().type);
                const isPage = () => path()!.length === 1;
                const where = () =>
                    path()!
                        .slice(1, -1)
                        .map(labelOf)
                        .join(" › ") || specOf(path()![0].type).label();
                const main = spec.props.filter((prop) => !prop.more && !PLAIN.has(prop.control));
                const plain = spec.props.filter((prop) => !prop.more && PLAIN.has(prop.control));
                const more = spec.props.filter((prop) => prop.more);

                const change = (key: string, value: PropValue) => (doc: PageDocument) => updateNode(doc, props.id, { props: { [key]: value } });
                // typing in a field undoes as one change; see PropControl's `set`
                const set = (key: string) => (value: PropValue, field?: string | null) =>
                    editor.apply(change(key, value), field === null ? undefined : `${props.id}:${key}${field === undefined ? "" : `:${field}`}`);
                const show = (key: string) => (value: PropValue) => preview.show(change(key, value));
                const initial = spec.defaults();
                const control = (prop: PropSpec) => (
                    <PropControl
                        nodeId={props.id}
                        spec={prop}
                        value={shown().props[prop.key]}
                        set={set(prop.key)}
                        show={show(prop.key)}
                        drop={preview.drop}
                        values={values()}
                        initial={initial[prop.key]}
                    />
                );

                return (
                    <PaperFlex direction="column" gap="double" class={styles.settings}>
                        <PaperFlex direction="row" align="center" gap="threefourths" padding="full" class={styles.header}>
                            <span class={styles.badge}>
                                <PaperIcon>{spec.icon}</PaperIcon>
                            </span>
                            <PaperFlex direction="column" flex minWidth={0}>
                                <PaperText preset="label" truncate>
                                    {labelOf(shown())}
                                </PaperText>
                                <Show when={!isPage()}>
                                    <PaperText preset="hint" truncate>
                                        {t("inspector.in", { path: where() })}
                                    </PaperText>
                                </Show>
                            </PaperFlex>
                            <Show when={!isPage()}>
                                <PaperButton size="tiny" icon variant="danger" title={t("inspector.delete")} onClick={() => deleteSelected(editor)}>
                                    <PaperIcon>delete</PaperIcon>
                                </PaperButton>
                            </Show>
                        </PaperFlex>
                        {/* its own settings need no name: the header just said whose they are */}
                        <Show when={main.length > 0}>
                            <Section>
                                <For each={main}>{control}</For>
                            </Section>
                        </Show>
                        <Show when={plain.length > 0}>
                            <Section>
                                <For each={plain}>{control}</For>
                            </Section>
                        </Show>
                        <Show when={more.length > 0}>
                            <Section>
                                <PaperCollapsible title={t("inspector.more")}>
                                    <PaperFlex direction="column" gap="full" paddingY="half">
                                        <For each={more}>{control}</For>
                                    </PaperFlex>
                                </PaperCollapsible>
                            </Section>
                        </Show>
                        <Show when={spec.fires}>
                            <Section title={t("inspector.pressed")}>
                                <PaperInput
                                    fullWidth
                                    icon="bolt"
                                    aria-label={t("blocks.event")}
                                    placeholder={t("inspector.eventPlaceholder")}
                                    value={shown().event ?? ""}
                                    onInput={(e) => {
                                        const event = e.currentTarget.value;
                                        // only spaces is no event: the service refuses a blank one
                                        editor.apply((doc) => updateNode(doc, props.id, { event: event.trim() === "" ? null : event }), `${props.id}:event`);
                                    }}
                                />
                            </Section>
                        </Show>
                        <Show when={!isPage()}>
                            <ShowWhenField
                                value={shown().showWhen}
                                values={values()}
                                onChange={(showWhen) => {
                                    // typing what it is compared to undoes as one; picking the value or the comparison is a step of its own
                                    const was = shown().showWhen;
                                    const typing = was && showWhen && was.value === showWhen.value && was.op === showWhen.op;
                                    editor.apply((doc) => updateNode(doc, props.id, { showWhen }), typing ? `${props.id}:showWhen` : undefined);
                                }}
                            />
                        </Show>
                    </PaperFlex>
                );
            }}
        </Show>
    );
}
