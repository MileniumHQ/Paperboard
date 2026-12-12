import type { SourceOption } from "./index";
import { PAPERBOARD_MAPCYCLE } from "./mapcycle";
import { singleLine } from "../options";
import { t } from "../../lang";

// Source config files and RCON commands are console lines: a quote ends a
// value and a semicolon or newline starts another command, and neither can be
// escaped. Values holding them are refused rather than mangled.

/** A console value: numbers and on/off as they are, text quoted. */
export function cvarValue(value: unknown, label: string): string {
    if (typeof value === "boolean") return value ? "1" : "0";
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value !== "string") throw new Error(t("games.source.config.noConsoleValue", { label }));
    if (/["\r\n;\0]/.test(value)) throw new Error(t("games.source.config.noQuotes", { label }));
    return `"${value}"`;
}

/** A chat line for `say`: one line with no quotes or semicolons, so it can't carry a second command. */
export function chatText(value: unknown): string {
    if (typeof value !== "string" || /["\r\n;\0]/.test(value)) throw new Error(t("games.source.config.chatNoQuotes"));
    return value;
}

// what the console leaves to Paperboard: the RCON password it signs in with,
// the Steam account token it writes, and stopping the server
const RESERVED_COMMANDS = new Set(["rcon_password", "sv_setsteamaccount", "quit", "exit"]);
// characters the engine's tokenizer makes tokens of their own, so quit: is quit
const BREAKS = new Set("{}()':");
// what ends a word: the engine reads a signed char and stops at anything up
// to a space, so a control character, and every byte of a non-ASCII one
// (negative as a signed char); DEL is 127 and stays in the word
const isGap = (c: string) => c <= " " || c > "\u007f";
// how deep an alias's own alias is read before the line is refused
const ALIAS_DEPTH = 8;

// the commands of a line, split on semicolons outside quotes
function consoleCommands(line: string): string[] {
    const commands: string[] = [];
    let quoted = false;
    let start = 0;
    for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') quoted = !quoted;
        else if (line[i] === ";" && !quoted) {
            commands.push(line.slice(start, i));
            start = i + 1;
        }
    }
    commands.push(line.slice(start));
    return commands;
}

// a command's words as the engine reads them: a quoted run is one word
// without its quotes, and each break character is a word
function consoleWords(command: string): string[] {
    const words: string[] = [];
    let i = 0;
    while (i < command.length) {
        const c = command[i]!;
        if (isGap(c)) i++;
        else if (c === '"') {
            const end = command.indexOf('"', i + 1);
            words.push(command.slice(i + 1, end < 0 ? undefined : end));
            i = end < 0 ? command.length : end + 1;
        } else if (BREAKS.has(c)) {
            words.push(c);
            i++;
        } else {
            let end = i;
            while (end < command.length && !isGap(command[end]!) && command[end] !== '"' && !BREAKS.has(command[end]!)) end++;
            words.push(command.slice(i, end));
            i = end;
        }
    }
    return words;
}

// whether any command of the line, or what an alias in it would run, is reserved
function runsReserved(line: string, depth: number): boolean {
    return consoleCommands(line).some((command) => {
        const [name = "", , ...body] = consoleWords(command);
        const lower = name.toLowerCase();
        if (RESERVED_COMMANDS.has(lower)) return true;
        if (lower !== "alias" || !body.length) return false;
        return depth >= ALIAS_DEPTH || runsReserved(body.join(" "), depth + 1);
    });
}

/**
 * A console line someone typed, for Source and CS2. The console runs every
 * command a semicolon separates, and an alias runs the command it names, so
 * each is read the way the engine reads it, not just the first word.
 */
export function consoleCommand(value: unknown): string {
    const line = singleLine(value, t("games.shared.commandLabel")).trim();
    if (runsReserved(line, 0)) throw new Error(t("games.source.config.reservedCommand"));
    return line;
}

/** The value an option has: its saved one, else its default. */
export function optionValue(option: SourceOption, saved: Record<string, unknown>): unknown {
    if (Object.hasOwn(saved, option.id)) return saved[option.id];
    return "default" in option ? option.default : undefined;
}

/**
 * The server.cfg Paperboard generates into the install. Source runs it on
 * every map load, after the map's own settings. A server.cfg the user keeps in
 * the server folder follows as paperboard_user.cfg, so it has the last word.
 * A map rotation set in Paperboard (saved.mapCycle) is the server's map cycle.
 */
export function serverCfg(options: readonly SourceOption[], saved: Record<string, unknown>, user: boolean): string {
    const lines = ["// Written by Paperboard at each start. Edit Options, or server.cfg in the server folder.", "log on", "sv_logecho 1", "sv_logfile 1", "sv_rcon_log 0", "sv_rcon_whitelist_address 127.0.0.1"];
    for (const option of options) {
        if (!option.cvar) continue;
        const value = optionValue(option, saved);
        if (value !== undefined) lines.push(`${option.cvar} ${cvarValue(value, option.label)}`);
    }
    if (Array.isArray(saved.mapCycle)) lines.push(`mapcyclefile ${PAPERBOARD_MAPCYCLE}`);
    lines.push("exec banned_user.cfg");
    if (user) lines.push("exec paperboard_user.cfg");
    return `${lines.join("\n")}\n`;
}

/**
 * The passwords a start needs, run once from the command line before the map
 * loads and deleted once the server is up; the server keeps them in memory.
 */
export function secretsCfg(secrets: { rcon: string; join: string; token: string }): string {
    const lines = [`rcon_password ${cvarValue(secrets.rcon, t("games.source.options.rconPassword"))}`, `sv_password ${cvarValue(secrets.join, t("games.source.options.joinPassword"))}`];
    if (secrets.token) lines.push(`sv_setsteamaccount ${cvarValue(secrets.token, t("games.source.options.token"))}`);
    return `${lines.join("\n")}\n`;
}

/** Map names as Source takes them: a .bsp's name in the maps folder. */
export function mapName(value: unknown): string {
    // a Steam Workshop map is named by its item id; nothing else may carry a slash
    if (typeof value === "string" && /^workshop\/[1-9]\d{0,19}$/.test(value)) return value;
    if (typeof value !== "string" || !/^[A-Za-z0-9_\-]{1,64}$/.test(value)) throw new Error(t("games.source.config.mapName"));
    return value;
}
