// The builders that never reach Discord themselves (embeds, buttons, menus,
// modal fields): in every Discord bot's project, beside its own blocks.
import { t } from "../lang";
import type { BlockChoice, BlockValueDefinition } from "@mileniumhq/paperapi";
import { MAX_SELECT_OPTIONS, MAX_MODAL_FIELDS, buildButtonComponent, buildComponentRow, buildDiscordEmbed, buildModalField, buildSelectMenuComponent } from "../payloads";

// ─── the builders: every Discord bot has them ───────────────────────────────

export const choice = (label: string, value: string | number | boolean): BlockChoice => ({ label, value });
export const VISIBILITY = () => ([choice(t("discord.shared.visibility.choices.forEveryone"), false), choice(t("discord.shared.visibility.choices.onlyForThem"), true)]);
const count = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => choice(String(from + i), from + i));
export const contentInputs = () => ({
    embeds: { type: "list<embed>", name: t("discord.shared.contentInputs.embeds.name"), optional: true },
    components: { type: "list<component>", name: t("names.components"), optional: true },
} as const);
/** A length or count where 0 means "none": a number socket starts at 0. */
export const unlessZero = (n: number | undefined) => (n ? n : undefined);

/** Values built from their inputs and never reach Discord: the panel's own. */
export const builderValues = (): BlockValueDefinition[] => ([
    {
        id: "create-embed",
        name: t("discord.embeds.createEmbed.name"),
        category: t("categories.embeds"),
        icon: "article",
        description: t("discord.embeds.createEmbed.description"),
        text: t("discord.embeds.createEmbed.text"),
        inputs: {
            title: { type: "text", name: t("names.title"), maxLength: 256 },
            description: { type: "text", name: t("names.description"), optional: true, maxLength: 4096 },
            color: { type: "color", name: t("names.color"), optional: true },
            url: { type: "url", name: t("names.link"), optional: true },
            footer: { type: "text", name: t("discord.embeds.createEmbed.inputs.footer.name"), optional: true, maxLength: 2048 },
            image: { type: "url", name: t("discord.embeds.createEmbed.inputs.image.name"), optional: true },
        },
        type: "embed",
        read: async (inputs: { title: string; description?: string; color?: string; url?: string; footer?: string; image?: string }) =>
            (await buildDiscordEmbed(inputs)).toJSON(),
    },
    {
        id: "create-button",
        name: t("names.button"),
        category: t("categories.buttonsMenus"),
        icon: "smart_button",
        description: t("discord.buttonsMenus.createButton.description"),
        text: t("discord.buttonsMenus.createButton.text"),
        inputs: {
            style: {
                type: "text",
                name: t("names.style"),
                choices: [choice(t("choices.primary"), "primary"), choice(t("discord.buttonsMenus.createButton.inputs.style.choices.secondary"), "secondary"), choice(t("discord.buttonsMenus.createButton.inputs.style.choices.success"), "success"), choice(t("choices.danger"), "danger"), choice(t("discord.buttonsMenus.createButton.inputs.style.choices.link"), "link")],
            },
            label: { type: "text", name: t("names.label"), maxLength: 80 },
            "component-id": { type: "text", name: t("names.componentID"), optional: true, maxLength: 100 },
            url: { type: "url", name: t("names.link"), optional: true },
            emoji: { type: "text", name: t("names.emoji"), optional: true },
            disabled: { type: "boolean", name: t("discord.buttonsMenus.createButton.inputs.disabled.name"), choices: [choice(t("discord.buttonsMenus.createButton.inputs.disabled.choices.enabled"), false), choice(t("discord.buttonsMenus.createButton.inputs.disabled.choices.disabled"), true)] },
        },
        type: "component",
        read: (inputs: { style: string; label: string; "component-id"?: string; url?: string; emoji?: string; disabled: boolean }) => {
            return buildButtonComponent({
                style: inputs.style,
                label: inputs.label,
                ...(inputs["component-id"] ? { customId: inputs["component-id"] } : {}),
                ...(inputs.url ? { url: inputs.url } : {}),
                ...(inputs.emoji ? { emoji: inputs.emoji } : {}),
                disabled: inputs.disabled,
            });
        },
    },
    {
        id: "create-select-menu",
        name: t("discord.buttonsMenus.createSelectMenu.name"),
        category: t("categories.buttonsMenus"),
        icon: "arrow_drop_down_circle",
        description: t("discord.buttonsMenus.createSelectMenu.description"),
        text: t("discord.buttonsMenus.createSelectMenu.text"),
        inputs: {
            menu: { type: "text", name: t("discord.buttonsMenus.createSelectMenu.inputs.menu.name"), choices: [choice(t("discord.buttonsMenus.createSelectMenu.inputs.menu.choices.text"), "text"), choice(t("discord.buttonsMenus.createSelectMenu.inputs.menu.choices.user"), "user"), choice(t("discord.buttonsMenus.createSelectMenu.inputs.menu.choices.role"), "role"), choice(t("discord.buttonsMenus.createSelectMenu.inputs.menu.choices.channel"), "channel")] },
            "component-id": { type: "text", name: t("names.componentID"), maxLength: 100 },
            options: { type: "list<text>", name: t("names.options"), optional: true },
            "min-picks": { type: "number", name: t("discord.buttonsMenus.createSelectMenu.inputs.minPicks.name"), choices: [...count(1, MAX_SELECT_OPTIONS), choice("0", 0)] },
            "max-picks": { type: "number", name: t("discord.buttonsMenus.createSelectMenu.inputs.maxPicks.name"), choices: count(1, MAX_SELECT_OPTIONS) },
            placeholder: { type: "text", name: t("names.hint"), optional: true, maxLength: 150 },
        },
        type: "component",
        read: (inputs: { menu: string; "component-id": string; options?: string[]; "min-picks": number; "max-picks": number; placeholder?: string }) =>
            buildSelectMenuComponent({
                menu: inputs.menu,
                customId: inputs["component-id"],
                options: inputs.options,
                minValues: inputs["min-picks"],
                maxValues: inputs["max-picks"],
                placeholder: inputs.placeholder,
            }),
    },
    {
        id: "create-interaction-row",
        name: t("discord.buttonsMenus.createInteractionRow.name"),
        category: t("categories.buttonsMenus"),
        icon: "view_week",
        description: t("discord.buttonsMenus.createInteractionRow.description"),
        text: t("discord.buttonsMenus.createInteractionRow.text"),
        inputs: { components: { type: "list<component>", name: t("names.components") } },
        type: "component",
        read: (inputs: { components: unknown[] }) => buildComponentRow(inputs.components),
    },
    {
        id: "create-text-field",
        name: t("names.textField"),
        category: t("categories.modals"),
        icon: "text_fields",
        description: t("discord.modals.createTextField.description", { max: MAX_MODAL_FIELDS }),
        text: t("discord.modals.createTextField.text"),
        inputs: {
            style: { type: "text", name: t("names.style"), choices: [choice(t("choices.oneLine"), "short"), choice(t("choices.paragraph"), "paragraph")] },
            label: { type: "text", name: t("names.label"), maxLength: 45 },
            placeholder: { type: "text", name: t("names.hint"), optional: true, maxLength: 100 },
            value: { type: "text", name: t("discord.modals.createTextField.inputs.value.name"), optional: true, maxLength: 4000 },
            required: { type: "boolean", name: t("names.required"), choices: [choice(t("choices.required"), true), choice(t("choices.optional"), false)] },
            "min-length": { type: "number", name: t("discord.modals.createTextField.inputs.minLength.name"), optional: true, integer: true, min: 0, max: 4000 },
            "max-length": { type: "number", name: t("discord.modals.createTextField.inputs.maxLength.name"), optional: true, integer: true, min: 0, max: 4000 },
        },
        type: "text-field",
        read: (inputs: { style: string; label: string; placeholder?: string; value?: string; required: boolean; "min-length"?: number; "max-length"?: number }) =>
            buildModalField({
                style: inputs.style,
                label: inputs.label,
                placeholder: inputs.placeholder,
                value: inputs.value,
                required: inputs.required,
                minLength: unlessZero(inputs["min-length"]),
                maxLength: unlessZero(inputs["max-length"]),
            }),
    },
]);
