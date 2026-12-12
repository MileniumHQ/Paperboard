// What the Library shows: the categories in its rail (the built-ins, then
// each panel that offers blocks on the computer it shows, then Paperboard's
// own categories, as the computer it shows has them), the chosen one's
// blocks under their headings, or every block a search finds, and a panel's
// projects to choose from. It shows the project's computer's panels, or
// another computer's commands and values. Library.tsx draws the rail and
// header; the list is Blockly's flyout.
import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import * as Blockly from "blockly";
import { panelAssetUrl, type BlockProjectInfo } from "@mileniumhq/paperapi";
import { CORE_BLOCKS_PANEL } from "@mileniumhq/paperapi/blocksSchema";
import { BUILTIN_SECTIONS, builtinSectionName, propertiesCategory, type Definitions } from "./lib/blockDefs";
import { NO_PANEL_ICON, NO_PROJECT_ICON, type BlockIcon } from "./lib/blockStyles";
import { HEADING_KIND, type HeadingInfo } from "./lib/libraryHeading";
import { uiGap } from "./lib/libraryFlyout";
import { panelOn, splitPanel } from "./lib/names";
import { sortVariableReads } from "./lib/naturalOrder";
import type { Registry } from "./editorFlows";
import type { LibraryCategory, LibraryProject } from "./Library";

type Json = Record<string, unknown>;

/** How long typing in the search pauses before the list is searched. */
const SEARCH_PAUSE_MS = 250;
/** What a category heading shows when its panel declared no symbol for it. */
const CATEGORY_SYMBOL = "category";
const PROPERTIES_SYMBOL = "tune";

const builtinId = (id: string) => `builtin:${id}`;
const panelCategoryId = (id: string) => `panel:${id}`;
const coreCategoryId = (name: string) => `core:${name}`;
/** Paperboard's own blocks, by whose name the search heads them */
const CORE_NAME = "Paperboard"; // strings: brand name
const isCore = (panelId: string) => splitPanel(panelId).panelId === CORE_BLOCKS_PANEL;

/** A run of the list under one heading. */
interface Group {
    label?: string;
    icon?: HeadingInfo["icon"];
    blocks: Json[];
}

/** A rail item or project as the Library draws it: its picture, or its symbol. */
const pictured = <T extends { id: string; name: string }>(item: T, icon: BlockIcon) => ({ ...item, ...("src" in icon ? { iconUrl: icon.src } : { icon: icon.symbol }) });

/** Keeps each item's previous object while it reads the same, so a refresh doesn't rebuild its row and reload its icon. */
function kept<T extends LibraryCategory | LibraryProject>(previous: T[], next: T[]): T[] {
    return next.map((item) => {
        const old = previous.find((p) => p.id === item.id);
        return old && old.name === item.name && old.icon === item.icon && old.iconUrl === item.iconUrl ? old : item;
    });
}

/**
 * The rail's categories after the built-ins, for the computer shown: each
 * panel that offers blocks there, by name, then Paperboard's own categories
 * there, in the order Paperboard gives them.
 */
export function railCategories(
    sections: Definitions["sections"],
    shownHere: (panelId: string) => boolean,
    panel: (id: string) => LibraryCategory,
): { panels: LibraryCategory[]; core: LibraryCategory[] } {
    const here = sections.filter((s) => shownHere(s.panelId));
    const panels = [...new Set(here.filter((s) => !isCore(s.panelId)).map((s) => s.panelId))].map(panel).sort((a, b) => a.name.localeCompare(b.name));
    const core = new Map<string, string>();
    for (const s of here) if (isCore(s.panelId) && s.category && !core.has(s.category)) core.set(s.category, s.categoryIcon ?? CATEGORY_SYMBOL);
    return { panels, core: [...core].map(([name, icon]) => ({ id: coreCategoryId(name), name, icon })) };
}

export function createLibraryModel(options: {
    /** the computer the project runs on, whose panels the Library shows first */
    computer: string;
    workspace: () => Blockly.WorkspaceSvg | undefined;
    /** the canvas is drawn */
    ready: () => boolean;
    headingClasses: HeadingInfo["classes"];
}) {
    const [registry, setRegistry] = createSignal<Registry>({ panels: [], projects: [], sections: [] });
    // bumped each time the blocks are (re)defined, so the list draws them anew
    const [definitions, setDefinitions] = createSignal(0);
    const [chosen, setSelected] = createSignal(builtinId(BUILTIN_SECTIONS[0]!.id));
    const [shownComputer, setShownComputer] = createSignal(options.computer);
    /** whether a panel (as the blocks name it) is on the computer the Library shows */
    const shownHere = (panelId: string) => (splitPanel(panelId).computer ?? options.computer) === shownComputer();
    const [chosenProjects, setChosenProjects] = createSignal<Record<string, string>>({});
    const [search, setSearch] = createSignal("");
    // what the list is searched for: the search once typing pauses, so each
    // letter doesn't draw a list the next one replaces (a first letter can
    // match a hundred blocks, a long wait on a slow computer)
    const [query, setQuery] = createSignal("");
    let queryTimer: ReturnType<typeof setTimeout> | undefined;
    const typeSearch = (text: string) => {
        setSearch(text);
        clearTimeout(queryTimer);
        if (!text.trim()) setQuery("");
        else queryTimer = setTimeout(() => setQuery(text), SEARCH_PAUSE_MS);
    };
    // a variable made, renamed or removed changes the Variables list
    const [variablesVersion, setVariablesVersion] = createSignal(0);
    // the workspace's functions, names and parameters: Functions lists a call block for each
    const [functionsShape, setFunctionsShape] = createSignal("");
    // each toolbox block's text as it reads, for search: by the block itself,
    // since Blockly writes to a toolbox block's JSON once it shows it
    const blockText = new WeakMap<Json, string>();
    const scratch = new Blockly.Workspace();
    onCleanup(() => {
        clearTimeout(queryTimer);
        scratch.dispose();
    });

    const panelName = (id: string) => (isCore(id) ? CORE_NAME : (registry().panels.find((p) => p.id === id)?.name ?? splitPanel(id).panelId));
    /** A panel's icon as the app shows it: the image it declares, or the symbol the launcher shows when it has none. */
    const panelIcon = (id: string): BlockIcon => {
        // a block of another computer's panel that isn't offered now looks as that panel does on the project's computer
        const found = registry().panels.find((p) => p.id === id) ?? registry().panels.find((p) => p.id === splitPanel(id).panelId);
        if (found?.iconUrl) return { src: found.iconUrl };
        return found?.icon ? { src: panelAssetUrl(splitPanel(id).panelId, found.icon) } : { symbol: NO_PANEL_ICON };
    };
    /** The icon a block shows: Paperboard's own show their section's, as the rail does, a panel's its panel's. */
    const blockIcon = (id: string, blockType: string): BlockIcon => {
        if (!isCore(id)) return panelIcon(id);
        const section = registry().sections.find((s) => s.panelId === id && s.contents.some((b) => b.type === blockType));
        return { symbol: section?.categoryIcon ?? NO_PANEL_ICON };
    };
    /** A project's picture as its panel gave it (a file in the panel's folder, or a data URL), else its symbol. */
    const projectIcon = (p: BlockProjectInfo): BlockIcon => {
        if (p.image) return { src: p.image.startsWith("data:") ? p.image : panelAssetUrl(splitPanel(p.panelId).panelId, p.image) };
        return { symbol: p.icon ?? NO_PROJECT_ICON };
    };
    const projectOf = (panel: string, project: string) => registry().projects.find((p) => p.panelId === panel && p.id === project);

    const builtins: LibraryCategory[] = BUILTIN_SECTIONS.map((s) => ({ id: builtinId(s.id), name: builtinSectionName(s.id), icon: s.icon }));
    const rail = createMemo(() => railCategories(registry().sections, shownHere, (id) => pictured({ id: panelCategoryId(id), name: panelName(id) }, panelIcon(id))));
    const panels = createMemo<LibraryCategory[]>((previous) => kept(previous, rail().panels), []);
    const core = createMemo<LibraryCategory[]>((previous) => kept(previous, rail().core), []);
    /** Paperboard's own sections on the computer shown */
    const coreSections = () => registry().sections.filter((s) => isCore(s.panelId) && shownHere(s.panelId));
    // a category the computer shown doesn't offer (it went, or isn't read yet there) shows the first built-ins
    const selected = createMemo(() => {
        const id = chosen();
        if (id.startsWith("panel:") && !panels().some((c) => c.id === id)) return builtins[0]!.id;
        if (id.startsWith("core:") && !core().some((c) => c.id === id)) return builtins[0]!.id;
        return id;
    });
    const category = createMemo(() => [...builtins, ...panels(), ...core()].find((c) => c.id === selected()));
    const builtin = createMemo(() => BUILTIN_SECTIONS.find((s) => builtinId(s.id) === selected()));

    const shownPanel = createMemo(() => (selected().startsWith("panel:") ? selected().slice("panel:".length) : null));
    const projectsOf = (id: string) => registry().projects.filter((p) => p.panelId === id && registry().sections.some((s) => s.panelId === id && s.project === p.id));
    // the shown panel's projects, each keeping its object while it reads the same
    const projects = createMemo<LibraryProject[]>((previous) => {
        const id = shownPanel();
        return id ? kept(previous, projectsOf(id).map((p) => pictured({ id: p.id, name: p.name }, projectIcon(p)))) : [];
    }, []);
    /** The project a panel's blocks are for: the one picked in its menu, or its first. */
    const projectFor = (id: string) => {
        const offered = projectsOf(id);
        return offered.find((p) => p.id === chosenProjects()[id])?.id ?? offered[0]?.id ?? null;
    };
    const shownProject = createMemo(() => {
        const id = shownPanel();
        return id ? projectFor(id) : null;
    });

    /** A panel's blocks under their categories: its own, then the chosen project's, then every property. */
    const panelGroups = (id: string, project: string | null): Group[] => {
        const rank = (s: Definitions["sections"][number]) => (s.category === propertiesCategory() ? 2 : s.project ? 1 : 0);
        const groups: Group[] = [];
        for (const s of registry()
            .sections.filter((s) => s.panelId === id && (!s.project || s.project === project))
            .sort((a, b) => rank(a) - rank(b))) {
            // the panel's and the project's categories of one name read as one
            const same = groups.find((g) => g.label === s.category);
            const symbol = s.category === propertiesCategory() ? PROPERTIES_SYMBOL : (s.categoryIcon ?? CATEGORY_SYMBOL);
            if (same) {
                same.blocks = [...same.blocks, ...s.contents];
                // a project's section may know the symbol its panel's section of that name lacked
                if (s.categoryIcon && same.icon && "symbol" in same.icon && same.icon.symbol === CATEGORY_SYMBOL) same.icon = { symbol: s.categoryIcon };
            } else groups.push({ ...(s.category ? { label: s.category, icon: { symbol } } : {}), blocks: s.contents });
        }
        return groups;
    };

    /** A toolbox block's text as the canvas would show it, for search: read once per block. */
    function textOf(block: Json): string {
        let text = blockText.get(block);
        if (text === undefined) {
            const { kind: _kind, ...blockState } = block;
            const made = Blockly.serialization.blocks.append(blockState as unknown as Blockly.serialization.blocks.State, scratch);
            text = made.toString().toLowerCase();
            made.dispose(false);
            blockText.set(block, text);
        }
        return text;
    }

    /** What the list shows now: the category's blocks, or every block the search finds. */
    const groups = createMemo<Group[]>(() => {
        const words = query().trim().toLowerCase();
        if (words) {
            const all: Group[] = [
                ...BUILTIN_SECTIONS.filter((s) => !s.custom).map((s) => ({ label: builtinSectionName(s.id), icon: { symbol: s.icon }, blocks: s.contents })),
                // of a panel's projects, only the one picked in its section (or its first): ten bots aren't ten copies of every block
                ...registry().sections.filter((s) => shownHere(s.panelId) && (!s.project || s.project === projectFor(s.panelId))).map((s) => {
                    const project = s.project ? projectOf(s.panelId, s.project) : undefined;
                    return {
                        // a project's blocks show the project, as its panel shows it
                        icon: project ? projectIcon(project) : isCore(s.panelId) ? { symbol: s.categoryIcon ?? NO_PANEL_ICON } : panelIcon(s.panelId),
                        // a category named for its panel isn't said twice
                        label: [panelName(s.panelId), s.project ? (project?.name ?? s.project) : null, s.category === panelName(s.panelId) ? null : s.category].filter(Boolean).join(" · "),
                        blocks: s.contents,
                    };
                }),
            ];
            return all.map((g) => ({ ...g, blocks: g.blocks.filter((b) => b.kind === "block" && textOf(b).includes(words)) })).filter((g) => g.blocks.length);
        }
        const shown = builtin();
        if (shown) {
            const workspace = options.workspace();
            if (shown.custom === "VARIABLE") {
                variablesVersion();
                // its "Create variable" button is the header's PaperButton, not Blockly's
                if (!options.ready() || !workspace) return [];
                const contents = Blockly.Variables.flyoutCategory(workspace) as unknown as Json[];
                // in the order a person counts: variable_2 comes before variable_10
                return [{ blocks: sortVariableReads(contents.filter((item) => item.kind !== "button"), (id) => workspace.getVariableMap().getVariableById(id)?.getName() ?? id) }];
            }
            if (shown.custom === "PROCEDURE") {
                functionsShape();
                // a function is made by dragging out "to do something" and naming it
                if (!options.ready() || !workspace) return [];
                return [{ blocks: Blockly.Procedures.flyoutCategory(workspace) as unknown as Json[] }];
            }
            return [{ blocks: shown.contents }];
        }
        if (selected().startsWith("core:")) {
            const name = selected().slice("core:".length);
            const shownCategory = category();
            const blocks = coreSections().flatMap((s) => (s.category === name ? s.contents : []));
            return [{ label: name, icon: { symbol: shownCategory?.icon ?? CATEGORY_SYMBOL }, blocks }];
        }
        const id = shownPanel();
        return id ? panelGroups(id, shownProject()) : [];
    });

    /** The list as Blockly's flyout takes it: each group's heading, then its blocks. */
    const flyout = createMemo(() =>
        // a heading after blocks gets more room above it than a block does
        groups().flatMap((g, i) => {
            if (!g.label) return g.blocks;
            const heading: HeadingInfo = {
                kind: HEADING_KIND,
                text: g.label,
                icon: g.icon ?? { symbol: CATEGORY_SYMBOL },
                count: g.blocks.filter((b) => b.kind === "block").length,
                classes: options.headingClasses,
            };
            return [...(i > 0 ? [{ kind: "sep", gap: uiGap() * 2 }] : []), heading as unknown as Json, ...g.blocks];
        }),
    );

    const count = createMemo(() => groups().reduce((n, g) => n + g.blocks.filter((b) => b.kind === "block").length, 0));
    const sectionNames = createMemo(() => groups().flatMap((g) => (g.label ? [g.label] : [])));

    return {
        /** the registry was read again: the blocks are defined anew */
        setRegistry: (next: Registry) =>
            batch(() => {
                setRegistry(next);
                setDefinitions((n) => n + 1);
            }),
        definitions,
        variablesChanged: () => setVariablesVersion((v) => v + 1),
        setFunctionsShape,
        blockIcon,
        builtins,
        panels,
        core,
        category,
        selected,
        /** a category from the rail: the search starts again */
        choose: (id: string) => {
            setSelected(id);
            typeSearch("");
        },
        /** the Variables category is shown, which makes variables */
        showsVariables: () => builtin()?.custom === "VARIABLE",
        shownComputer,
        /** another computer's blocks, or the project's: the panel shown stays shown where that computer has it */
        chooseComputer: (computer: string) => {
            const panel = chosen().startsWith("panel:") ? splitPanel(chosen().slice("panel:".length)).panelId : null;
            batch(() => {
                setShownComputer(computer);
                if (panel) setSelected(panelCategoryId(panelOn(panel, computer === options.computer ? undefined : computer)));
            });
        },
        search,
        query,
        typeSearch,
        projects,
        shownProject,
        chooseProject: (id: string) => {
            const panel = shownPanel();
            if (!panel) throw new Error("No panel is shown to choose a project of");
            setChosenProjects((chosen) => ({ ...chosen, [panel]: id }));
        },
        flyout,
        count,
        sectionNames,
    };
}
