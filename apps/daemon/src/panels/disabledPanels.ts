// The panels this computer doesn't run (local/disabled-panels.json): their
// code and data stay, and nothing of theirs starts. Only this computer's to
// say, so it is never shared.
import * as path from "path";
import { isRecord, readStateFileSync, writeJsonAtomicSync } from "../core/storage";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";

export class DisabledPanels {
    private ids: Set<string> | null = null;
    private readonly file: string;

    constructor(baseDir: string) {
        this.file = path.join(baseDir, "local", "disabled-panels.json");
    }

    has(panelId: string): boolean {
        return this.read().has(panelId);
    }

    set(panelId: string, disabled: boolean): void {
        if (this.has(panelId) === disabled) return;
        const next = new Set(this.read());
        if (disabled) next.add(panelId);
        else next.delete(panelId);
        writeJsonAtomicSync(this.file, { panels: [...next].sort() }, { mode: 0o600 });
        this.ids = next;
    }

    private read(): Set<string> {
        if (this.ids) return this.ids;
        const { panels } = readStateFileSync<{ panels?: unknown }>(this.file, {}, "disabled panels", isRecord);
        return (this.ids = new Set(Array.isArray(panels) ? panels.filter(isPanelId) : []));
    }
}
