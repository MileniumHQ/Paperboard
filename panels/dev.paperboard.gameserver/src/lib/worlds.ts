import { minecraftSoftware } from "../games/minecraft/index";
import type { ServerPage } from "./server";
import { levelTypeOptionsFor } from "./versionProfile";
import type { PropertyField } from "./properties";
import { t } from "../lang";

// The New World creator's fields, in display order. These are the
// generation-time choices; runtime settings (allow-nether,
// spawn-protection, difficulty, …) live in Options/Advanced and always
// apply to whichever world is active. Seed is a field here, not a special
// input, so the creator is one consistent settings list.
export const worldCreateFields = (server: ServerPage): PropertyField[] => [
    {
        key: "level-seed",
        title: t("lib.worlds.seed.title"),
        description: t("lib.worlds.seed.description"),
        control: "text",
        defaultValue: "",
    },
    {
        key: "level-type",
        title: t("lib.worlds.worldType.title"),
        description: t("lib.worlds.worldType.description"),
        control: "select",
        // preset ids differ by era (see versionProfile), so the options resolve per render
        defaultValue: "normal",
        options: () => levelTypeOptionsFor(minecraftSoftware(server.serverSoftware()), server.serverVersion()),
    },
    {
        key: "generate-structures",
        title: t("lib.worlds.structures.title"),
        description: t("lib.worlds.structures.description"),
        control: "toggle",
        defaultValue: "true",
    },
    {
        key: "bonus-chest",
        title: t("lib.worlds.bonusChest.title"),
        description: t("lib.worlds.bonusChest.description"),
        control: "toggle",
        defaultValue: "false",
    },
    {
        key: "hardcore",
        title: t("lib.worlds.hardcore.title"),
        description: t("lib.worlds.hardcore.description"),
        control: "toggle",
        defaultValue: "false",
    },
    {
        key: "max-world-size",
        title: t("lib.worlds.worldSize.title"),
        description: t("lib.worlds.worldSize.description"),
        control: "number",
        defaultValue: "29999984",
        min: 1,
        max: 29999984,
    },
];

export { WORLD_NAME_PATTERN, isWorldNameTaken } from "../core/worlds";
export type { WorldInfo } from "../core/worlds";

// server.properties stores a preset id with an escaped colon
// (`minecraft\:flat`); older builds can double-escape it. Match against the
// bare id the select options use, so the label renders instead of the raw id.
export function normalizeLevelType(value: string): string {
    return value.replace(/\\+/g, "");
}
