// What the shared list says of a panel: "panel/" and its id. The line stands
// while Paperboard has the panel, with the version every computer runs (the
// newest any of them has), and one that is gone says it was removed.
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";
import { isRecord } from "../core/storage";

const PREFIX = "panel/";

export interface PanelLineValue {
    version: string;
}

export const panelKey = (panelId: string): string => PREFIX + panelId;
export const isPanelLine = (line: SharedLine): boolean => line.key.startsWith(PREFIX);
export const panelIn = (line: SharedLine): string => line.key.slice(PREFIX.length);

// TODO(remove after v0.6): a v0.4 computer's line says only `true`, with no
// version; it stands, and the first computer that has the panel raises it to
// its version.
const fromV04 = (line: SharedLine): boolean => line.value === true;

/** The version every computer runs; null on a v0.4 computer's line, which names none. */
export const panelVersionIn = (line: SharedLine): string | null => (fromV04(line) ? null : (line.value as PanelLineValue).version);

/** Whether a panel's line can stand: its id names a folder here, and it names a version. */
export const panelMakesSense = (line: SharedLine): boolean =>
    isPanelId(panelIn(line)) &&
    (fromV04(line) || (isRecord(line.value) && typeof line.value.version === "string" && line.value.version.length > 0 && line.value.version.length <= 32));
