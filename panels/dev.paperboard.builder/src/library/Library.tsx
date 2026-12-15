// The library, Blocks' sibling: a rail of categories (then the page's
// Values), and beside it a flyout with the category's name, how many it
// holds, a search over every component, and the components as cards to
// drag onto the page. Pressing a card without dragging adds it after the
// selection, or at the end of the page. Picking the open category again
// folds the flyout away.
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import {
    PaperBadge,
    PaperCard,
    PaperEmptyState,
    PaperFlex,
    PaperGrid,
    PaperIcon,
    PaperInput,
    PaperRail,
    PaperRailItem,
    PaperSeparator,
    PaperText,
} from "@mileniumhq/paperui";
import { useEditor } from "../editor";
import { CATEGORIES, COMPONENTS, categoryLabel, componentsIn, type Category, type ComponentSpec } from "../lib/components";
import type { PageDocument } from "../lib/contract";
import { createNode, findNode, insertNode, type DropTarget } from "../lib/document";
import { ComponentPreview } from "../canvas/render";
import { followPress } from "./press";
import { NewValueButton, ValuesList } from "./Values";
import { t } from "../lang";
import styles from "./Library.module.css";

type Section = Category | "values";

const CATEGORY_ICONS: Record<Category, string> = {
    common: "star",
    text: "text_fields",
    media: "image",
    inputs: "smart_button",
    data: "monitoring",
    layout: "dashboard",
};

export function Library() {
    const editor = useEditor();
    const [section, setSection] = createSignal<Section>("common");
    const [open, setOpen] = createSignal(true);
    const [search, setSearch] = createSignal("");
    const query = () => search().trim().toLocaleLowerCase();
    const searching = () => section() !== "values" && query() !== "";
    const shown = createMemo(() => {
        const now = section();
        if (searching()) return COMPONENTS.filter((spec) => spec.label().toLocaleLowerCase().includes(query()));
        return now === "values" ? [] : componentsIn(now);
    });
    const count = () => (section() === "values" ? (editor.document()?.values.length ?? 0) : shown().length);
    const title = () => {
        const now = section();
        if (searching()) return t("library.search");
        return now === "values" ? t("values.title") : categoryLabel(now);
    };
    const icon = () => {
        const now = section();
        if (searching()) return "search";
        return now === "values" ? "data_object" : CATEGORY_ICONS[now];
    };

    const choose = (next: Section) => {
        // the open one picked again folds the flyout; any other opens it on that one
        if (next === section() && open()) setOpen(false);
        else {
            setSection(next);
            setOpen(true);
        }
    };

    /** Where a pressed card's component goes: into the selection while it is an empty container, after it, or at the end of the page. */
    const placeFor = (doc: PageDocument): DropTarget => {
        const selected = editor.selected();
        const node = selected === undefined ? undefined : findNode(doc, selected);
        if (node && node.id !== doc.root.id) return node.children?.length === 0 ? { kind: "inside", of: node.id } : { kind: "after", of: node.id };
        const last = doc.root.children!.at(-1);
        return last ? { kind: "after", of: last.id } : { kind: "inside", of: doc.root.id };
    };
    const add = (type: string) => {
        const node = createNode(type);
        editor.apply((doc) => insertNode(doc, node, placeFor(doc)));
        editor.select(node.id);
    };

    return (
        <PaperFlex direction="row" fullHeight minHeight={0}>
            <div class={styles.rail}>
                <PaperRail name="builder-library" value={open() ? section() : ""} onValueChange={(value) => choose(value as Section)} showLabels>
                    <For each={CATEGORIES}>{(category) => <PaperRailItem value={category} icon={CATEGORY_ICONS[category]} label={categoryLabel(category)} showLabel />}</For>
                    <PaperSeparator direction="horizontal" class={styles.railSeparator} />
                    <PaperRailItem value="values" icon="data_object" label={t("values.title")} showLabel />
                </PaperRail>
            </div>
            <Show when={open()}>
                <PaperFlex direction="column" width="card-min" fullHeight minHeight={0} class={styles.flyout}>
                    <PaperFlex direction="column" gap="half" padding="full">
                        <PaperFlex direction="row" align="center" justify="space-between" gap="half">
                            <PaperFlex direction="row" align="center" gap="half" minWidth={0}>
                                <PaperIcon>{icon()}</PaperIcon>
                                <PaperText preset="heading" truncate>
                                    {title()}
                                </PaperText>
                                <PaperBadge variant="monochrome">{count()}</PaperBadge>
                            </PaperFlex>
                            <Show when={section() === "values"}>
                                <NewValueButton />
                            </Show>
                        </PaperFlex>
                        <Show when={section() !== "values"}>
                            <PaperInput fullWidth size="small" icon="search" placeholder={t("library.searchPlaceholder")} aria-label={t("library.searchPlaceholder")} value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
                        </Show>
                    </PaperFlex>
                    <PaperFlex direction="column" flex minHeight={0} scrollable="y">
                        <Switch>
                            <Match when={section() === "values"}>
                                <ValuesList />
                            </Match>
                            <Match when={shown().length === 0}>
                                <PaperFlex padding="full">
                                    <PaperEmptyState icon="search_off" title={t("library.noMatch")} description={t("library.noMatchHint")} />
                                </PaperFlex>
                            </Match>
                            <Match when={true}>
                                <PaperFlex direction="column" paddingX="full" class={styles.grid}>
                                    <PaperGrid columns={2}>
                                        <For each={shown()}>{(spec) => <ComponentCard spec={spec} onAdd={() => add(spec.type)} />}</For>
                                    </PaperGrid>
                                </PaperFlex>
                            </Match>
                        </Switch>
                    </PaperFlex>
                </PaperFlex>
            </Show>
        </PaperFlex>
    );
}

function ComponentCard(props: { spec: ComponentSpec; onAdd: () => void }) {
    const editor = useEditor();
    let dragged = () => false;
    return (
        <PaperCard
            role="button"
            tabIndex={0}
            aria-label={t("library.add", { component: props.spec.label() })}
            title={props.spec.label()}
            class={styles.card}
            gap="half"
            padding="half"
            onPointerDown={(e: PointerEvent) => {
                if (e.button !== 0) return;
                dragged = followPress(e, props.spec.type, editor);
            }}
            onClick={() => {
                if (!dragged()) props.onAdd();
            }}
            onKeyDown={(e: KeyboardEvent) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                props.onAdd();
            }}
        >
            <PaperFlex direction="column" justify="center" background="surface-sunken" padding="half" class={styles.thumb}>
                <Show
                    when={!props.spec.iconTile}
                    fallback={
                        <PaperText size={10} color="text-subtle" align="center">
                            <PaperIcon>{props.spec.icon}</PaperIcon>
                        </PaperText>
                    }
                >
                    <ComponentPreview type={props.spec.type} />
                </Show>
            </PaperFlex>
            <PaperText preset="caption" align="center" truncate>
                {props.spec.label()}
            </PaperText>
        </PaperCard>
    );
}
