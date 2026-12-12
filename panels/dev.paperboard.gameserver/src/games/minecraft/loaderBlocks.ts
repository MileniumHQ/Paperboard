// Blocks for the settings a server's software and its crossplay plugins keep
// in their own files, as the Loader and Crossplay tabs show them, and for
// crossplay itself. Which settings there are depends on the software, so each
// block's dropdown asks, and the value's dropdown follows the setting picked
// beside it.
import type { Server } from "../../service/server";
import type { BlockChoice, BlockCommandDefinition, BlockSet, BlockValueDefinition } from "@mileniumhq/paperapi";
import { needsCall, runGameCall } from "../../service/blocks";
import type { CallName } from "../../service/contract";
import { t } from "../../lang";

interface SettingGroup {
    label: string;
    settings: { id: string; title: string; control: "number" | "text" | "toggle" | "select"; options?: { value: string; label: string }[]; value: string }[];
    error?: string;
}

/** One kind of settings: where they're read and written, and how its blocks are named. */
interface SettingsSource {
    id: string;
    name: string;
    category: string;
    icon: string;
    /** the refusal for a setting this server doesn't have */
    missing(id: string): string;
    /** the words of the value block and of the command block of the kind's settings */
    valueDescription: string;
    valueText: string;
    setName: string;
    setDescription: string;
    setText: string;
    /** the calls the tab reads and changes them with: a server offers the blocks where it offers these */
    readCall: CallName;
    writeCall: CallName;
    groups(ctx: Server): Promise<SettingGroup[]>;
    change(ctx: Server, id: string, value: string): Promise<unknown>;
}

const sources = (): SettingsSource[] => [
    {
        id: "loader-setting",
        name: t("games.minecraft.loaderBlocks.loaderSetting.name"),
        category: t("serviceMain.categories.loader"),
        icon: "settings_applications",
        missing: (id) => t("games.minecraft.loaderBlocks.loaderSetting.missing", { id }),
        valueDescription: t("games.minecraft.loaderBlocks.loaderSetting.valueDescription"),
        valueText: t("games.minecraft.loaderBlocks.loaderSetting.valueText"),
        setName: t("games.minecraft.loaderBlocks.loaderSetting.setName"),
        setDescription: t("games.minecraft.loaderBlocks.loaderSetting.setDescription"),
        setText: t("games.minecraft.loaderBlocks.loaderSetting.setText"),
        readCall: "readLoaderSettings",
        writeCall: "writeLoaderSetting",
        groups: async (ctx) => (await runGameCall(ctx, "readLoaderSettings", undefined)).groups,
        change: (ctx, id, value) => runGameCall(ctx, "writeLoaderSetting", { id, value }),
    },
    {
        id: "crossplay-setting",
        name: t("games.minecraft.loaderBlocks.crossplaySetting.name"),
        category: t("serviceMain.categories.crossplay"),
        icon: "devices",
        missing: (id) => t("games.minecraft.loaderBlocks.crossplaySetting.missing", { id }),
        valueDescription: t("games.minecraft.loaderBlocks.crossplaySetting.valueDescription"),
        valueText: t("games.minecraft.loaderBlocks.crossplaySetting.valueText"),
        setName: t("games.minecraft.loaderBlocks.crossplaySetting.setName"),
        setDescription: t("games.minecraft.loaderBlocks.crossplaySetting.setDescription"),
        setText: t("games.minecraft.loaderBlocks.crossplaySetting.setText"),
        readCall: "readCrossplay",
        writeCall: "writeCrossplaySetting",
        groups: async (ctx) => (await runGameCall(ctx, "readCrossplay", undefined)).groups,
        change: (ctx, id, value) => runGameCall(ctx, "writeCrossplaySetting", { id, value }),
    },
];


/** Every setting there is now, each with the group it's in. */
async function settingsOf(ctx: Server, source: SettingsSource) {
    return (await source.groups(ctx)).flatMap((group) => group.settings.map((setting) => ({ group, setting })));
}

/** The setting `id`, as the tab reads it now; a group the tab can't read says why. */
async function settingNamed(ctx: Server, source: SettingsSource, id: string) {
    for (const group of await source.groups(ctx)) {
        const setting = group.settings.find((s) => s.id === id);
        if (!setting) continue;
        if (group.error) throw new Error(t("games.minecraft.loaderBlocks.groupError", { group: group.label, error: group.error }));
        return setting;
    }
    throw new Error(source.missing(id));
}

/** The values a setting offers: its options, on or off, or nothing to pick from (a number or text is typed). */
function valueChoices(setting: SettingGroup["settings"][number]): BlockChoice[] {
    if (setting.control === "select") return (setting.options ?? []).map((o) => ({ label: o.label, value: o.value }));
    if (setting.control === "toggle") return [{ label: t("games.minecraft.loaderBlocks.valueOn"), value: "true" }, { label: t("games.minecraft.loaderBlocks.valueOff"), value: "false" }];
    return [];
}

function settingsBlocks(ctx: Server, source: SettingsSource): { value: BlockValueDefinition; command: BlockCommandDefinition } {
    const setting = {
        type: "text",
        name: t("games.minecraft.loaderBlocks.settingInput"),
        choices: async () => (await settingsOf(ctx, source)).map(({ group, setting }) => ({ label: `${setting.title} (${group.label})`, value: setting.id })),
    } as const;
    return {
        value: needsCall(ctx, source.readCall, {
            id: source.id,
            name: source.name,
            category: source.category,
            icon: source.icon,
            description: source.valueDescription,
            text: source.valueText,
            inputs: { setting },
            type: "text",
            read: async ({ setting: id }: { setting: string }) => (await settingNamed(ctx, source, id)).value,
        }),
        command: needsCall(ctx, source.writeCall, {
            id: `set-${source.id}`,
            name: source.setName,
            category: source.category,
            icon: source.icon,
            description: source.setDescription,
            text: source.setText,
            inputs: {
                setting,
                value: {
                    type: "text",
                    name: t("games.minecraft.loaderBlocks.valueInput"),
                    // what the setting picked beside it offers; a number or text is typed in
                    anyValue: true,
                    choices: async (_ctx, { setting: id }) => {
                        if (typeof id !== "string") return [];
                        const found = (await settingsOf(ctx, source)).find(({ setting }) => setting.id === id);
                        return found ? valueChoices(found.setting) : [];
                    },
                    follows: ["setting"],
                },
            },
            run: async ({ setting: id, value }: { setting: string; value: string }) => {
                await settingNamed(ctx, source, id);
                await source.change(ctx, id, value);
            },
        }),
    };
}

/** Crossplay itself, on or off, as the Crossplay tab's switch shows and turns it. */
function crossplayBlocks(ctx: Server): { value: BlockValueDefinition; command: BlockCommandDefinition } {
    return {
        value: needsCall(ctx, "readCrossplay", {
            id: "crossplay",
            name: t("games.minecraft.loaderBlocks.crossplay.name"),
            category: t("serviceMain.categories.crossplay"),
            icon: "devices",
            description: t("games.minecraft.loaderBlocks.crossplay.description"),
            type: "boolean",
            read: async () => {
                const view = await runGameCall(ctx, "readCrossplay", undefined);
                return Boolean(view.geyser && view.floodgate);
            },
        }),
        command: needsCall(ctx, "setCrossplay", {
            id: "set-crossplay",
            name: t("games.minecraft.loaderBlocks.setCrossplay.name"),
            category: t("serviceMain.categories.crossplay"),
            icon: "toggle_on",
            description: t("games.minecraft.loaderBlocks.setCrossplay.description"),
            text: t("games.minecraft.loaderBlocks.setCrossplay.text"),
            inputs: { on: { type: "boolean", name: t("games.minecraft.loaderBlocks.setCrossplay.inputs.on.name"), choices: [{ label: t("games.minecraft.loaderBlocks.valueOn"), value: true }, { label: t("games.minecraft.loaderBlocks.valueOff"), value: false }] } },
            run: async ({ on }: { on: boolean }) => {
                await runGameCall(ctx, "setCrossplay", { on });
            },
        }),
    };
}

export function loaderBlocks(ctx: Server): BlockSet {
    const made = [...sources().map((source) => settingsBlocks(ctx, source)), crossplayBlocks(ctx)];
    return { values: made.map((m) => m.value), commands: made.map((m) => m.command) };
}
