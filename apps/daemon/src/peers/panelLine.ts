// What the shared list holds of a panel: "panel/", its id, the field its
// contract names and the line's own name. The value is the panel's to say;
// a page or service that can't read one leaves it out.
import type { SharedLine, SharedValues } from "@mileniumhq/paperapi/protocol";
import { Refusal } from "../rpc/errors";

const PREFIX = "panel/";
// small lines, not a database: what every computer holds a copy of
const LINES_MAX = 200;
// of every panel together and those taken out, so there is always room for computers
const ALL_LINES_MAX = 2000;
const CHARS_MAX = 256 * 1024;
const KEY_MAX = 256;
const VALUE_MAX = 16 * 1024;

export const isPanelKey = (key: string): boolean => key.startsWith(PREFIX);
export const panelKey = (panelId: string, field: string, name: string): string => `${PREFIX}${panelId}/${field}/${name}`;
/** the panel a line is about */
export const panelIn = (key: string): string => key.slice(PREFIX.length, key.indexOf("/", PREFIX.length));

const present = (lines: readonly SharedLine[], panelId: string) => lines.filter((line) => !line.gone && line.key.startsWith(`${PREFIX}${panelId}/`));

/** A panel's lines by field and name. */
export function panelValues(lines: readonly SharedLine[], panelId: string): SharedValues {
    // a name is whatever a panel says, so none of them may be an object's own
    const values = Object.create(null) as SharedValues;
    for (const line of present(lines, panelId)) {
        const [, , field, name] = line.key.split("/");
        if (field && name) (values[field] ??= Object.create(null) as SharedValues[string])[name] = line.value;
    }
    return values;
}

/** Refuses a line the panel has no room for. */
export function requireRoom(lines: readonly SharedLine[], panelId: string, key: string, value: unknown): void {
    if (value === undefined) throw new Refusal("A shared value is missing");
    // the panel, the field and the name are told apart by the slashes
    if (key.length > KEY_MAX || key.split("/").length !== 4) throw new Refusal(`A shared value's name has no slash, and is at most ${KEY_MAX} characters with its panel and field`);
    const size = JSON.stringify(value).length;
    if (size > VALUE_MAX) throw new Refusal(`A shared value holds at most ${VALUE_MAX / 1024} KB`);
    if (!lines.some((line) => line.key === key) && lines.filter((line) => isPanelKey(line.key)).length >= ALL_LINES_MAX) throw new Refusal("The computers can't hold any more of what panels share");
    const others = present(lines, panelId).filter((line) => line.key !== key);
    if (others.length >= LINES_MAX) throw new Refusal(`A panel shares at most ${LINES_MAX} values`);
    if (others.reduce((sum, line) => sum + JSON.stringify(line.value).length, size) > CHARS_MAX) throw new Refusal(`A panel shares at most ${CHARS_MAX / 1024} KB`);
}
