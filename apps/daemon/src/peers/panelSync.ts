// What panels share between the paired computers: sync/<panel id>.json, one
// list per panel, so no panel takes another's room. A line is named after the
// field its panel's contract names and its own name; what it says is the
// panel's, and one a page or service can't read is left out there.
//
// Two computers compare a fingerprint of each panel's lines, and hand each
// other only the panels that differ (Peers does). A deletion stays as a line
// too, so that a computer that was off doesn't bring back what was deleted.
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import type { SharedLine, SharedValues } from "@mileniumhq/paperapi/protocol";
import { Refusal } from "../rpc/errors";
import { SharedList } from "./sharedList";

// small things, not a database: what every computer holds a copy of
const VALUES_MAX = 200;
const CHARS_MAX = 256 * 1024;
const VALUE_MAX = 16 * 1024;
const KEY_MAX = 256;
const GONE_MAX = 500;

const isKey = (key: string): boolean => key.length <= KEY_MAX && key.split("/").length === 2;

export class PanelSync {
    private readonly lists = new Map<string, SharedList>();
    private readonly prints = new Map<string, string>();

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
        for (const { key, value, gone } of this.list(panelId).all()) {
            if (gone) continue;
            const [field, name] = key.split("/") as [string, string];
            (values[field] ??= Object.create(null) as SharedValues[string])[name] = value;
        }
        return values;
    }

    /** Changes one value, as this computer (`by`); null takes it out. False when it already was so. */
    set(panelId: string, field: string, name: string, value: unknown, by: string): boolean {
        const list = this.list(panelId);
        const key = `${field}/${name}`;
        const changed = value === null ? list.end(key, by, true) : this.setIn(list, key, value, by);
        if (changed) this.prints.delete(panelId);
        return changed;
    }

    private setIn(list: SharedList, key: string, value: unknown, by: string): boolean {
        if (value === undefined) throw new Refusal("A shared value is missing");
        if (!isKey(key)) throw new Refusal(`A shared value's name has no slash, and is at most ${KEY_MAX} characters with its field`);
        const size = JSON.stringify(value).length;
        if (size > VALUE_MAX) throw new Refusal(`A shared value holds at most ${VALUE_MAX / 1024} KB`);
        const others = list.all().filter((line) => !line.gone && line.key !== key);
        if (others.length >= VALUES_MAX) throw new Refusal(`A panel shares at most ${VALUES_MAX} values`);
        if (others.reduce((sum, line) => sum + JSON.stringify(line.value).length, size) > CHARS_MAX) throw new Refusal(`A panel shares at most ${CHARS_MAX / 1024} KB`);
        if (!list.get(key)?.gone) return list.set(key, value, by);
        list.start(key, value, by);
        return true;
    }

    /** Each panel's lines, as a fingerprint. */
    fingerprints(): Record<string, string> {
        return Object.fromEntries(this.panels().flatMap((panelId) => {
            const print = this.fingerprint(panelId);
            return print ? [[panelId, print]] : [];
        }));
    }

    /** The panels another computer and this one don't hold the same of. */
    differing(theirs: Record<string, string>): string[] {
        const ids = new Set([...Object.keys(theirs).filter(isPanelId), ...this.panels()]);
        return [...ids].filter((panelId) => this.fingerprint(panelId) !== (Object.hasOwn(theirs, panelId) ? theirs[panelId] : undefined));
    }

    lines(panelId: string): SharedLine[] {
        return this.list(panelId).all();
    }

    /** Another computer's lines of a panel: those that are newer stand. Whether anything changed. */
    take(panelId: string, lines: readonly SharedLine[]): boolean {
        const changed = this.list(panelId).take(lines);
        if (changed) this.prints.delete(panelId);
        return changed;
    }

    /** Deletes this computer's copy. Another computer's copy comes back with the next sync. */
    forget(panelId: string): void {
        fs.rmSync(this.file(panelId), { force: true });
        this.lists.delete(panelId);
        this.prints.delete(panelId);
    }

    private panels(): string[] {
        return fs.readdirSync(this.dir).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -".json".length)).filter(isPanelId);
    }

    private fingerprint(panelId: string): string | undefined {
        const known = this.prints.get(panelId);
        if (known) return known;
        const lines = this.list(panelId).all();
        if (lines.length === 0) return undefined;
        const said = lines.map(({ key, value, by, count, life, gone }) => JSON.stringify([key, value, by, count, life, gone === true])).sort().join("\n");
        const print = crypto.createHash("sha256").update(said).digest("base64url");
        this.prints.set(panelId, print);
        return print;
    }

    // a panel's id names its file, whoever says it
    private file(panelId: string): string {
        if (!isPanelId(panelId)) throw new Refusal(`Invalid panel id: ${JSON.stringify(panelId)}`);
        return path.join(this.dir, `${panelId}.json`);
    }

    private list(panelId: string): SharedList {
        let list = this.lists.get(panelId);
        if (!list) this.lists.set(panelId, (list = new SharedList(this.file(panelId), (line) => isKey(line.key), GONE_MAX)));
        return list;
    }
}
