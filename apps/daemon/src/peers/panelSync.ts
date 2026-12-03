// What panels share between the paired computers: sync/<panel id>.json, one
// file per panel, so no panel takes another's room. A line is named after the
// field its panel's contract names and its own name; what it says is the
// panel's, and one a page or service can't read is left out there.
//
// Two computers compare a fingerprint of each panel's list, and hand each
// other only those that differ (Peers does).
import * as fs from "fs";
import * as path from "path";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import type { PanelList, SharedValues } from "@mileniumhq/paperapi/protocol";
import { Refusal } from "../rpc/errors";
import { isKey, KEY_MAX, PanelLines, VALUE_MAX } from "./panelLines";

// small things, not a database: what every computer holds a copy of
const VALUES_MAX = 200;
const CHARS_MAX = 256 * 1024;

export class PanelSync {
    private readonly panels = new Map<string, PanelLines>();

    constructor(
        /** sync/ */
        private readonly dir: string,
    ) {
        fs.mkdirSync(dir, { recursive: true });
    }

    /** What a panel shares, by field and name. */
    values(panelId: string): SharedValues {
        // a name is whatever a panel says, so none of them may be an object's own
        const values = Object.create(null) as SharedValues;
        for (const { key, value } of this.of(panelId).all()) {
            const [field, name] = key.split("/") as [string, string];
            (values[field] ??= Object.create(null) as SharedValues[string])[name] = value;
        }
        return values;
    }

    /** Changes one value; null takes it out. False when it already was so. */
    set(panelId: string, field: string, name: string, value: unknown): boolean {
        const lines = this.of(panelId);
        const key = `${field}/${name}`;
        if (value === null) return lines.delete(key);
        if (value === undefined) throw new Refusal("A shared value is missing");
        if (!isKey(key)) throw new Refusal(`A shared value's name has no slash, and is at most ${KEY_MAX} characters with its field`);
        const size = JSON.stringify(value).length;
        if (size > VALUE_MAX) throw new Refusal(`A shared value holds at most ${VALUE_MAX / 1024} KB`);
        const others = lines.all().filter((line) => line.key !== key);
        if (others.length >= VALUES_MAX) throw new Refusal(`A panel shares at most ${VALUES_MAX} values`);
        if (others.reduce((sum, line) => sum + JSON.stringify(line.value).length, size) > CHARS_MAX) throw new Refusal(`A panel shares at most ${CHARS_MAX / 1024} KB`);
        return lines.set(key, value);
    }

    /** Takes out all a panel shares. False when it shared nothing. */
    clear(panelId: string): boolean {
        return this.of(panelId).delete();
    }

    /** Each panel's list, as a fingerprint. */
    fingerprints(): Record<string, string> {
        return Object.fromEntries(this.known().flatMap((panelId) => {
            const print = this.of(panelId).fingerprint();
            return print ? [[panelId, print]] : [];
        }));
    }

    /** The panels another computer and this one don't hold the same of. */
    differing(theirs: Record<string, string>): string[] {
        const known = new Set(this.known());
        const ids = new Set([...Object.keys(theirs).filter(isPanelId), ...known]);
        return [...ids].filter((panelId) => (known.has(panelId) ? this.of(panelId).fingerprint() : null) !== (Object.hasOwn(theirs, panelId) ? theirs[panelId] : null));
    }

    list(panelId: string): PanelList {
        return this.of(panelId).list();
    }

    /** Another computer's list of a panel. Whether anything changed here. */
    take(panelId: string, list: PanelList): boolean {
        return this.of(panelId).take(list);
    }

    private known(): string[] {
        return fs.readdirSync(this.dir).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length)).filter(isPanelId);
    }

    private of(panelId: string): PanelLines {
        let lines = this.panels.get(panelId);
        if (!lines) {
            // a panel's id names its file, whoever says it
            if (!isPanelId(panelId)) throw new Refusal(`Invalid panel id: ${JSON.stringify(panelId)}`);
            this.panels.set(panelId, (lines = new PanelLines(path.join(this.dir, `${panelId}.json`))));
        }
        return lines;
    }
}
