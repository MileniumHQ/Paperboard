import type { CallName } from "../service/contract";
/** Bundled game metadata. Safe to import in renderers and widgets. */
export interface GameOptions {
    settings?: Readonly<Record<string, unknown>>;
    software: string;
    version: string;
}
/**
 * What the console line under a running server does. "stdin": console
 * commands, written to the server's input. "rcon": console commands, sent
 * by the game service over its remote console. "broadcast": the game has no
 * console; the line is a message to everyone on the server. "none": the
 * console only shows output.
 */
/**
 * What the Overview's console line does. `placeholder` says what it takes,
 * where that isn't a plain command: a game whose console takes a command only
 * after a slash, and sends anything else as chat, says so there.
 */
export type Control = { kind: "none" } | { kind: "stdin" | "rcon"; placeholder?: string } | { kind: "broadcast" };
export interface PackageRequirement {
    id: string;
    purpose: string;
}
export interface GameTab {
    id: string;
    label: string;
    icon: string;
    group?: string;
    owner: "shared" | "game";
    variant?: "fill" | "full";
    /**
     * The variant on a phone, where it differs: "page" for a tab that fills
     * the screen beside a menu but is too tall for a phone's, such as an
     * Overview with its console, so it scrolls as a whole there.
     */
    compactVariant?: "page";
    width?: "full";
}
type OptionBase = {
    id: string;
    label: string;
    description?: string;
    restartRequired: boolean;
    /**
     * Where the option is edited instead of Options. "world": applies when a
     * world is generated, so New World asks for it. "overview": the game's
     * Overview edits it, as Terraria's message of the day.
     */
    scope?: "world" | "overview";
    /** Options sharing a section are listed together under its title, after the unsectioned ones. */
    section?: OptionSection;
    /** The shared options tab that lists it, such as "advanced"; "options" when unset. */
    tab?: string;
};
export interface OptionSection {
    title: string;
    description?: string;
}
export type GameOption = OptionBase & (
    | { kind: "text"; maxLength?: number; default?: string }
    /** `step` below 1 allows decimals in that step, as a 0.1 multiplier; whole numbers otherwise. */
    /** `joinPort`: the port players join on, the game's first; a number that's taken is refused before it's saved */
    | { kind: "number"; min: number; max: number; step?: number; default?: number; joinPort?: true }
    /** A number picked on a range, shown with its unit ("10 chunks"); whole numbers unless `step` says otherwise; marks are the ticks under it. */
    | { kind: "slider"; min: number; max: number; step?: number; unit: string; marks?: readonly number[]; default?: number }
    | { kind: "boolean"; default?: boolean }
    | { kind: "select"; choices: readonly { value: string; label: string }[]; default?: string }
    /** noun: what the secret is, for its empty and set field ("token"); a password otherwise */
    | { kind: "secret"; noun?: string }
);
export interface GameFeatures {
    options: readonly GameOption[];
    /**
     * What a running server does with an option edit. "locked": options are
     * edited while it is stopped. "next-start": edits are saved at once; an
     * option with restartRequired false applies at once, the rest when the
     * server next starts.
     */
    optionsWhileRunning: "locked" | "next-start";
    /**
     * What a backup does to a running server, matching its service's backup
     * mode. "quiesce": it keeps running with saving paused for the copy.
     * "offline": it is saved, stopped for the copy and started again.
     */
    backupWhileRunning: "quiesce" | "offline";
    control: Control;
    tabs: readonly GameTab[];
    /** The calls this game, with this software and version, answers. */
    calls: readonly CallName[];
    widgets: readonly string[];
    packages: readonly PackageRequirement[];
    /**
     * For a game that lists its online players in lower case: the server
     * file (a JSON list of `{ name }`) that holds each name as the player
     * typed it.
     */
    nameBook?: string;
}
/** Art under public/assets/games/<id>/, fetched once by scripts/fetch-game-art.ts. */
export interface GameArt {
    tagline: string;
    /** Wide band, about 3:1. */
    banner: string;
    /** The game's square app icon. */
    icon: string;
}
/**
 * An agreement the game's maker requires before its server runs, kept as the
 * game keeps it: in a file of the server's folder. The server starts only
 * once that file says it is agreed to.
 */
export interface GameEula {
    /** its title, as its holder names it */
    name: string;
    /** who it is with, as "Mojang" */
    holder: string;
    /** where its text is */
    url: string;
    /** the file in the server's folder the game reads the agreement from */
    file: string;
    /** whether that file's text, null while there is none, says it is agreed to */
    accepted(text: string | null): boolean;
    /** the file's text once agreed to, from its text before (null while there is none) */
    accept(text: string | null): string;
}
export interface GameDefinition {
    id: string;
    name: string;
    art: GameArt;
    icon: string;
    /** the agreement its server needs; none for a game that asks for none */
    eula?: GameEula;
    hostSupport(host: { os: string; arch: string }, options: GameOptions): { supported: boolean; reason?: string };
    describe(options: GameOptions): GameFeatures;
    softwareLabel(options: GameOptions): string;
}
