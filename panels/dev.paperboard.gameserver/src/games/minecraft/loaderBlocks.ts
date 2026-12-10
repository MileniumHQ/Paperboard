// Blocks for the settings a server's software and its crossplay plugins keep
// in their own files, as the Loader and Crossplay tabs show them, and for
// crossplay itself. Which settings there are depends on the software, so each
// block's dropdown asks, and the value's dropdown follows the setting picked
// beside it.
import type { Server } from "../../service/server";
import type { BlockChoice, BlockCommandDefinition, BlockSet, BlockValueDefinition } from "@mileniumhq/paperapi";
import { needsCall, runGameCall } from "../../service/blocks";
import type { CallName } from "../../service/contract";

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
    /** the calls the tab reads and changes them with: a server offers the blocks where it offers these */
    readCall: CallName;
    writeCall: CallName;
    groups(ctx: Server): Promise<SettingGroup[]>;
    change(ctx: Server, id: string, value: string): Promise<unknown>;
}

const SOURCES: SettingsSource[] = [
    {
        id: "loader-setting",
        name: "Loader Setting",
        category: "Loader",
        icon: "settings_applications",
        readCall: "readLoaderSettings",
        writeCall: "writeLoaderSetting",
        groups: async (ctx) => (await runGameCall(ctx, "readLoaderSettings", undefined)).groups,
        change: (ctx, id, value) => runGameCall(ctx, "writeLoaderSetting", { id, value }),
    },
    {
        id: "crossplay-setting",
        name: "Crossplay Setting",
        category: "Crossplay",
        icon: "devices",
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
        if (group.error) throw new Error(`${group.label}: ${group.error}`);
        return setting;
    }
    throw new Error(`This server has no ${source.name.toLowerCase()} "${id}" now`);
}

/** The values a setting offers: its options, on or off, or nothing to pick from (a number or text is typed). */
function valueChoices(setting: SettingGroup["settings"][number]): BlockChoice[] {
    if (setting.control === "select") return (setting.options ?? []).map((o) => ({ label: o.label, value: o.value }));
    if (setting.control === "toggle") return [{ label: "on", value: "true" }, { label: "off", value: "false" }];
    return [];
}

function settingsBlocks(ctx: Server, source: SettingsSource): { value: BlockValueDefinition; command: BlockCommandDefinition } {
    const setting = {
        type: "text",
        name: "Setting",
        choices: async () => (await settingsOf(ctx, source)).map(({ group, setting }) => ({ label: `${setting.title} (${group.label})`, value: setting.id })),
    } as const;
    return {
        value: needsCall(ctx, source.readCall, {
            id: source.id,
            name: source.name,
            category: source.category,
            icon: source.icon,
            description: `What one of the server's ${source.category.toLowerCase()} settings is, as the ${source.category} tab shows it`,
            text: `${source.category.toLowerCase()} setting {setting}`,
            inputs: { setting },
            type: "text",
            read: async ({ setting: id }: { setting: string }) => (await settingNamed(ctx, source, id)).value,
        }),
        command: needsCall(ctx, source.writeCall, {
            id: `set-${source.id}`,
            name: `Set ${source.name}`,
            category: source.category,
            icon: source.icon,
            description: `Changes one of the server's ${source.category.toLowerCase()} settings, as the ${source.category} tab does; it applies when the server next starts`,
            text: `Set ${source.category.toLowerCase()} setting {setting} to {value}`,
            inputs: {
                setting,
                value: {
                    type: "text",
                    name: "Value",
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
            name: "Crossplay",
            category: "Crossplay",
            icon: "devices",
            description: "Whether Bedrock players can join, as the Crossplay tab's switch shows it",
            type: "boolean",
            read: async () => {
                const view = await runGameCall(ctx, "readCrossplay", undefined);
                return Boolean(view.geyser && view.floodgate);
            },
        }),
        command: needsCall(ctx, "setCrossplay", {
            id: "set-crossplay",
            name: "Turn Crossplay On or Off",
            category: "Crossplay",
            icon: "toggle_on",
            description: "Turns crossplay on, installing Geyser and Floodgate, or off, moving them to the trash, as the Crossplay tab does; it applies when the server next starts",
            text: "Turn crossplay {on}",
            inputs: { on: { type: "boolean", name: "On", choices: [{ label: "on", value: true }, { label: "off", value: false }] } },
            run: async ({ on }: { on: boolean }) => {
                await runGameCall(ctx, "setCrossplay", { on });
            },
        }),
    };
}

export function loaderBlocks(ctx: Server): BlockSet {
    const made = [...SOURCES.map((source) => settingsBlocks(ctx, source)), crossplayBlocks(ctx)];
    return { values: made.map((m) => m.value), commands: made.map((m) => m.command) };
}
