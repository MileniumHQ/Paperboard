// What the shared list says of Home: "home/window" and "home/phone", each an
// arrangement every paired computer shows the same. What one holds is the
// app's to read (its homeLayout.ts); here a line only has to be an object.
import { HOME_LAYOUTS, type HomeLayoutName, type SharedLine } from "@mileniumhq/paperapi/protocol";
import { isRecord } from "../core/storage";

const PREFIX = "home/";

export const homeKey = (layout: HomeLayoutName): string => PREFIX + layout;
export const isHomeLine = (line: SharedLine): boolean => line.key.startsWith(PREFIX);
export const isHomeLayout = (layout: unknown): layout is HomeLayoutName => HOME_LAYOUTS.includes(layout as HomeLayoutName);

/** Whether a Home line can stand: one of the arrangements, holding an object. */
export const homeMakesSense = (line: SharedLine): boolean => HOME_LAYOUTS.some((layout) => homeKey(layout) === line.key) && isRecord(line.value);
