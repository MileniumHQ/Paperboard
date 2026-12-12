import type { ServerSoftwareType } from "./catalog";
import type { LoaderFile, LoaderSetting, LoaderSettingsSchema } from "./loaderSettings";
import { t } from "../lang";

// Crossplay: Geyser lets Bedrock players join, Floodgate lets them in
// without a Java account. Both are ordinary add-ons; this table says where
// each comes from on every software that can run them, what the jars call
// themselves (a filename is not a name) and which of their settings the
// Crossplay tab shows. Keys and defaults were read from the files Geyser
// 2.12.1 (b1276) and Floodgate 2.2.5 (b141) wrote on a real Paper server.
// Both accept a partial config.yml and fill in the rest on start, so their
// files are seeded: settings can be changed before the first start.

export const GEYSER_MODRINTH_ID = "wKkoqHrH";
export const FLOODGATE_MODRINTH_ID = "bWrNNfkb";

/** where Floodgate comes from: Modrinth only carries the modded builds */
export type FloodgateSource =
    | { kind: "modrinth"; projectId: typeof FLOODGATE_MODRINTH_ID }
    | { kind: "geysermc"; project: "floodgate"; platform: "spigot"; filename: string };

export interface CrossplayPlatform {
    /** the name inside the jar: a plugin's `name` or a mod's id */
    geyserName: string;
    floodgateName: string;
    floodgate: FloodgateSource;
    schema: LoaderSettingsSchema;
}

export const DEFAULT_BEDROCK_PORT = 19132;

function files(geyserDir: string, floodgateDir: string): LoaderFile[] {
    return [
        { id: "geyser", format: "yaml", label: "Geyser", locations: () => [`${geyserDir}/config.yml`], seeded: true },
        { id: "floodgate", format: "yaml", label: "Floodgate", locations: () => [`${floodgateDir}/config.yml`], seeded: true },
    ];
}

const SETTINGS: LoaderSetting[] = [
    {
        id: "geyser.port",
        file: "geyser",
        path: ["bedrock", "port"],
        get title() { return t("software.crossplay.geyser.port.title"); },
        get description() { return t("software.crossplay.geyser.port.description"); },
        control: "number",
        min: 1,
        max: 65535,
        defaultValue: String(DEFAULT_BEDROCK_PORT),
    },
    {
        id: "geyser.webrtc-port",
        file: "geyser",
        path: ["bedrock", "webrtc-port"],
        get title() { return t("software.crossplay.geyser.webrtcPort.title"); },
        get description() { return t("software.crossplay.geyser.webrtcPort.description"); },
        control: "number",
        min: 1,
        max: 65535,
        // Geyser's own: 0 shares the Bedrock port, which "both" cannot
        defaultValue: "0",
    },
    {
        id: "geyser.server-name",
        file: "geyser",
        path: ["gameplay", "server-name"],
        get title() { return t("software.crossplay.geyser.serverName.title"); },
        get description() { return t("software.crossplay.geyser.serverName.description"); },
        control: "text",
        maxLength: 32,
        defaultValue: "Geyser",
    },
    {
        id: "geyser.passthrough-motd",
        file: "geyser",
        path: ["motd", "passthrough-motd"],
        get title() { return t("software.crossplay.geyser.passthroughMotd.title"); },
        get description() { return t("software.crossplay.geyser.passthroughMotd.description"); },
        control: "toggle",
        defaultValue: "true",
    },
    {
        id: "geyser.show-coordinates",
        file: "geyser",
        path: ["gameplay", "show-coordinates"],
        get title() { return t("software.crossplay.geyser.showCoordinates.title"); },
        get description() { return t("software.crossplay.geyser.showCoordinates.description"); },
        control: "toggle",
        defaultValue: "true",
    },
    {
        id: "geyser.cooldown-type",
        file: "geyser",
        path: ["gameplay", "cooldown-type"],
        get title() { return t("software.crossplay.geyser.cooldownType.title"); },
        get description() { return t("software.crossplay.geyser.cooldownType.description"); },
        control: "select",
        options: [
            { value: "crosshair", get label() { return t("software.crossplay.geyser.cooldownType.options.underTheCrosshair"); } },
            { value: "hotbar", get label() { return t("software.crossplay.geyser.cooldownType.options.aboveTheHotbar"); } },
            { value: "disabled", get label() { return t("software.crossplay.geyser.cooldownType.options.hidden"); } },
        ],
        defaultValue: "crosshair",
    },
    {
        id: "geyser.emotes",
        file: "geyser",
        path: ["gameplay", "emotes-enabled"],
        get title() { return t("software.crossplay.geyser.emotes.title"); },
        get description() { return t("software.crossplay.geyser.emotes.description"); },
        control: "toggle",
        defaultValue: "true",
    },
    {
        id: "geyser.command-suggestions",
        file: "geyser",
        path: ["gameplay", "command-suggestions"],
        get title() { return t("software.crossplay.geyser.commandSuggestions.title"); },
        get description() { return t("software.crossplay.geyser.commandSuggestions.description"); },
        control: "toggle",
        defaultValue: "true",
    },
    {
        id: "geyser.xbox-achievements",
        file: "geyser",
        path: ["gameplay", "xbox-achievements-enabled"],
        get title() { return t("software.crossplay.geyser.xboxAchievements.title"); },
        get description() { return t("software.crossplay.geyser.xboxAchievements.description"); },
        control: "toggle",
        defaultValue: "false",
    },
    {
        id: "floodgate.username-prefix",
        file: "floodgate",
        path: ["username-prefix"],
        get title() { return t("software.crossplay.floodgate.usernamePrefix.title"); },
        get description() { return t("software.crossplay.floodgate.usernamePrefix.description"); },
        control: "text",
        maxLength: 16,
        defaultValue: ".",
    },
    {
        id: "floodgate.replace-spaces",
        file: "floodgate",
        path: ["replace-spaces"],
        get title() { return t("software.crossplay.floodgate.replaceSpaces.title"); },
        get description() { return t("software.crossplay.floodgate.replaceSpaces.description"); },
        control: "toggle",
        defaultValue: "true",
    },
    {
        id: "floodgate.global-linking",
        file: "floodgate",
        path: ["player-link", "enable-global-linking"],
        get title() { return t("software.crossplay.floodgate.globalLinking.title"); },
        get description() { return t("software.crossplay.floodgate.globalLinking.description"); },
        control: "toggle",
        defaultValue: "true",
    },
    {
        id: "floodgate.require-link",
        file: "floodgate",
        path: ["player-link", "require-link"],
        get title() { return t("software.crossplay.floodgate.requireLink.title"); },
        get description() { return t("software.crossplay.floodgate.requireLink.description"); },
        control: "toggle",
        defaultValue: "false",
    },
];

/**
 * Turning crossplay on sets this: Bedrock players log in through Floodgate
 * instead of needing a Java account. Not shown; it is what crossplay means.
 */
export const AUTH_TYPE_SETTING: LoaderSetting = {
    id: "geyser.auth-type",
    file: "geyser",
    path: ["java", "auth-type"],
    get title() { return t("software.crossplay.geyser.authType.title"); },
    description: "",
    control: "select",
    options: [{ value: "floodgate", label: "Floodgate" }],
    defaultValue: "online",
};

/**
 * How Bedrock players connect. Geyser's default is "nethernet" alone, which
 * turns away every client still connecting over RakNet, so crossplay sets
 * "both", each on its own UDP port. Not shown: "raknet" is only for someone
 * editing the file, and stays as they set it.
 */
export const TRANSPORT_SETTING: LoaderSetting = {
    id: "geyser.transport",
    file: "geyser",
    path: ["bedrock", "transport"],
    get title() { return t("software.crossplay.geyser.transport.title"); },
    description: "",
    control: "select",
    options: [
        { value: "both", get label() { return t("software.crossplay.geyser.transport.options.nethernetAndRakNet"); } },
        { value: "nethernet", label: "NetherNet" },
        { value: "raknet", label: "RakNet" },
    ],
    defaultValue: "nethernet",
};

export const BEDROCK_PORT_SETTING_ID = "geyser.port";
export const NETHERNET_PORT_SETTING_ID = "geyser.webrtc-port";

// Forge has no Geyser build; Vanilla has no add-ons at all
export const CROSSPLAY: Readonly<Partial<Record<ServerSoftwareType, CrossplayPlatform>>> = {
    paper: {
        geyserName: "Geyser-Spigot",
        floodgateName: "floodgate",
        floodgate: { kind: "geysermc", project: "floodgate", platform: "spigot", filename: "floodgate-spigot.jar" },
        schema: { files: files("plugins/Geyser-Spigot", "plugins/floodgate"), settings: SETTINGS },
    },
    fabric: {
        geyserName: "geyser-fabric",
        floodgateName: "floodgate",
        floodgate: { kind: "modrinth", projectId: FLOODGATE_MODRINTH_ID },
        schema: { files: files("config/Geyser-Fabric", "config/floodgate"), settings: SETTINGS },
    },
    neoforge: {
        geyserName: "geyser_neoforge",
        floodgateName: "floodgate",
        floodgate: { kind: "modrinth", projectId: FLOODGATE_MODRINTH_ID },
        schema: { files: files("config/Geyser-NeoForge", "config/floodgate"), settings: SETTINGS },
    },
};

export function crossplaySetting(id: unknown): LoaderSetting | null {
    return SETTINGS.find((setting) => setting.id === id) ?? null;
}
