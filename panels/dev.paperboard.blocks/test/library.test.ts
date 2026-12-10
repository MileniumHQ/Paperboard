// The Library's rail: the built-ins, then each panel, then Paperboard's own
// categories at the bottom, as the computer the Library shows has them.
import { describe, expect, test } from "bun:test";
import type { BlockInfo } from "@mileniumhq/paperapi";
import { CORE_BLOCKS_PANEL } from "@mileniumhq/paperapi/blocksSchema";
import { registryDefinitions } from "../src/lib/blockDefs";
import { panelOn, splitPanel } from "../src/lib/names";
import { railCategories } from "../src/libraryModel";

const ATTIC = "c-attic";

const command = (panelId: string, id: string, category: string, categoryIcon: string): BlockInfo => ({
    panelId,
    entry: `command.${id}`,
    schema: { kind: "command", id, name: id, category, categoryIcon } as BlockInfo["schema"],
});

// Paperboard's own blocks on a computer: the panel the blocks name, with that computer when it isn't the project's
const core = (on: string | undefined, categories: string[]) =>
    categories.map((category) => command(panelOn(CORE_BLOCKS_PANEL, on), category.toLowerCase(), category, category === "System" ? "computer" : "widgets"));

const sections = registryDefinitions([
    command("dev.test.zeta", "spin", "Zeta", "cyclone"),
    ...core(undefined, ["System", "Panels"]),
    command("dev.test.alpha", "wave", "Alpha", "waves"),
    command(panelOn("dev.test.alpha", ATTIC), "wave", "Alpha", "waves"),
    ...core(ATTIC, ["System"]),
]).sections;
const panel = (id: string) => ({ id: `panel:${id}`, name: splitPanel(id).panelId.slice("dev.test.".length) });
const on = (computer: string | undefined) => (id: string) => splitPanel(id).computer === computer;

describe("the Library's rail", () => {
    test("lists each panel by name, then Paperboard's own categories in the order it gives them", () => {
        const { panels, core: own } = railCategories(sections, on(undefined), panel);
        expect(panels.map((c) => c.name)).toEqual(["alpha", "zeta"]);
        expect(own).toEqual([
            { id: "core:System", name: "System", icon: "computer" },
            { id: "core:Panels", name: "Panels", icon: "widgets" },
        ]);
    });

    test("another computer shows its own panels and its own Paperboard categories", () => {
        const { panels, core: own } = railCategories(sections, on(ATTIC), panel);
        expect(panels.map((c) => c.id)).toEqual([`panel:${panelOn("dev.test.alpha", ATTIC)}`]);
        expect(own.map((c) => c.name)).toEqual(["System"]);
    });
});
