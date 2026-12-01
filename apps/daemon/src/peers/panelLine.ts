// What the shared list says of a panel: "panel/" and its id. The line stands
// while Paperboard has the panel, and one that is gone says it was removed.
import type { SharedLine } from "@mileniumhq/paperapi/protocol";
import { isPanelId } from "@mileniumhq/paperapi/panelIdentity";

const PREFIX = "panel/";

export const panelKey = (panelId: string): string => PREFIX + panelId;
export const isPanelLine = (line: SharedLine): boolean => line.key.startsWith(PREFIX);
export const panelIn = (line: SharedLine): string => line.key.slice(PREFIX.length);

/** Whether a panel's line can stand: its id names a folder here. */
export const panelMakesSense = (line: SharedLine): boolean => isPanelId(panelIn(line)) && line.value === true;
