import type { BlockInputDefinition, BlockSet } from "@mileniumhq/paperapi";
import { t } from "./lang";
import type { Sites } from "./service/sites";

export const PRESSED = "button-pressed";

export function builderBlocks(sites: Sites): BlockSet {
    const page = { type: "page", name: t("blocks.page") };
    const dependent = (name: string, list: (id: string) => Iterable<string>): BlockInputDefinition => ({
        type: "text", name, follows: ["page"],
        choices: (_, { page }) => typeof page === "string" && page ? Array.from(list(page), (value) => ({ label: value, value })) : [],
    });
    const name = dependent(t("blocks.name"), (id) => sites.valueNames(id));
    const event = dependent(t("blocks.event"), (id) => sites.events(id));

    return {
        types: [{
            id: "page", name: page.name, base: "text", icon: "web",
            choices: () => sites.pageChoices().map(({ id, name }) => ({ label: name, value: id })),
            fields: { name: { type: "text", name: t("blocks.pageName"), resolve: (id: string) => sites.pageName(id) } },
        }],
        commands: [
            {
                id: "set-page-value", name: t("blocks.set"), text: t("blocks.setText"), icon: "edit",
                // Blocks sockets have a fixed type. The selected definition
                // determines which of text, number or list<text> the service accepts.
                inputs: { page, name, value: { type: "any", name: t("blocks.value") } },
                run: ({ page, name, value }) => sites.set(page, name, value),
            },
            {
                id: "clear-page-value", name: t("blocks.clear"), text: t("blocks.clearText"), icon: "ink_eraser",
                inputs: { page, name },
                run: ({ page, name }) => sites.clear(page, name),
            },
        ],
        values: [
            {
                id: "page-value", name: t("blocks.read"), text: t("blocks.readText"), icon: "data_object",
                type: "any", optional: true, inputs: { page, name },
                read: ({ page, name }) => sites.read(page, name),
            },
            {
                id: "list-pages", name: t("blocks.list"), type: "list<page>", icon: "web",
                read: () => sites.pageChoices().map(({ id }) => id),
            },
        ],
        events: [{
            id: PRESSED, name: t("blocks.pressed"), text: t("blocks.pressedText"), icon: "smart_button",
            inputs: { page, event }, filters: { page: "page", event: "event" },
            values: { page, event: { type: "text", name: event.name } },
        }],
    };
}
