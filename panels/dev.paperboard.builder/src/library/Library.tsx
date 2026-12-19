// The library, Blocks' sibling: a rail of the Pages, the site's Styling, the
// categories and the page's Values, and beside it a flyout with the section's name, a search
// over every component, and the components as cards to drag onto the page.
// Pressing a card without dragging adds it after the selection, or at the
// end of the page. Picking the open section again folds the flyout away.
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import {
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
import { NewPageButton, PagesList } from "./Pages";
import { StylingPane } from "./Styling";
import { NewValueButton, ValuesList } from "./Values";
import { t } from "../lang";
import styles from "./Library.module.css";

type Section = "pages" | "styling" | Category | "values";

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
    /** a section of its own, not components: it has no search */
    const listing = () => section() === "pages" || section() === "styling" || section() === "values";
    const searching = () => !listing() && query() !== "";
    const shown = createMemo(() => {
        const now = section();
        if (searching()) return COMPONENTS.filter((spec) => spec.label().toLocaleLowerCase().includes(query()));
        return now === "pages" || now === "styling" || now === "values" ? [] : componentsIn(now);
    });
    const title = () => {
        const now = section();
        if (searching()) return t("library.search");
        if (now === "pages") return t("regions.pages");
        if (now === "styling") return t("styling.title");
        return now === "values" ? t("values.title") : categoryLabel(now);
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
                    <PaperRailItem value="pages" icon="web_stories" label={t("regions.pages")} showLabel />
                    <PaperRailItem value="styling" icon="palette" label={t("styling.title")} showLabel />
                    <PaperSeparator direction="horizontal" class={styles.railSeparator} />
                    <For each={CATEGORIES}>{(category) => <PaperRailItem value={category} icon={CATEGORY_ICONS[category]} label={categoryLabel(category)} showLabel />}</For>
                    <PaperSeparator direction="horizontal" class={styles.railSeparator} />
                    <PaperRailItem value="values" icon="data_object" label={t("values.title")} showLabel />
                </PaperRail>
            </div>
            <Show when={open()}>
                <PaperFlex direction="column" width="card-min" fullHeight minHeight={0} class={styles.flyout}>
                    <PaperFlex direction="column" gap="half" padding="full">
                        <PaperFlex direction="row" align="center" justify="space-between" gap="half">
                            <PaperText preset="heading" truncate>
                                {title()}
                            </PaperText>
                            <Switch>
                                <Match when={section() === "pages"}>
                                    <NewPageButton />
                                </Match>
                                <Match when={section() === "values"}>
                                    <NewValueButton />
                                </Match>
                            </Switch>
                        </PaperFlex>
                        <Show when={!listing()}>
                            <PaperInput fullWidth size="small" icon="search" placeholder={t("library.searchPlaceholder")} aria-label={t("library.searchPlaceholder")} value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
                        </Show>
                    </PaperFlex>
                    <PaperFlex direction="column" flex minHeight={0} scrollable="y">
                        <Switch>
                            <Match when={section() === "pages"}>
                                <PagesList />
                            </Match>
                            <Match when={section() === "styling"}>
                                <PaperFlex direction="column" paddingX="full" class={styles.grid}>
                                    <StylingPane />
                                </PaperFlex>
                            </Match>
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
    let thumb!: HTMLDivElement;
    // nothing can be added until the page's document is here to add it to
    const ready = () => editor.document() !== undefined;
    return (
        <PaperFlex
            direction="column"
            role="button"
            tabIndex={0}
            aria-disabled={!ready()}
            aria-label={t("library.add", { component: props.spec.label() })}
            title={props.spec.label()}
            class={styles.card}
            gap="onefourth"
            onPointerDown={(e: PointerEvent) => {
                if (e.button !== 0 || !ready()) return;
                dragged = followPress(e, props.spec.type, thumb, editor);
            }}
            onClick={() => {
                if (!dragged() && ready()) props.onAdd();
            }}
            onKeyDown={(e: KeyboardEvent) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                if (ready()) props.onAdd();
            }}
        >
            <PaperFlex ref={thumb} direction="column" align="center" justify="center" padding="half" class={styles.thumb}>
                <Show
                    when={!props.spec.iconTile}
                    fallback={<PaperIcon class={styles.tileIcon}>{props.spec.icon}</PaperIcon>}
                >
                    <ComponentPreview type={props.spec.type} />
                </Show>
            </PaperFlex>
            <PaperText preset="caption" color="text-subtle" align="center" truncate>
                {props.spec.label()}
            </PaperText>
        </PaperFlex>
    );
}
