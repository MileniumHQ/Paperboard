import { LOCATION_LABEL_MAX } from "@mileniumhq/paperapi";

/** A name for a location the user didn't name: the provider's own name, or
 * "<name> 2", "<name> 3"... when the computer already has one by that name,
 * cut to fit the longest a location's name may be. */
export function uniqueLocationLabel(base: string, taken: readonly string[]): string {
    const names = new Set(taken);
    const fit = (name: string, suffix: string) => `${name.slice(0, LOCATION_LABEL_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!names.has(fit(base, ""))) return fit(base, "");
    for (let n = 2; ; n++) if (!names.has(fit(base, ` ${n}`))) return fit(base, ` ${n}`);
}

/** A storage device's name as a location: a Windows drive's letter is where it is now, not its name. */
export const deviceLocationLabel = (deviceName: string, taken: readonly string[]): string => uniqueLocationLabel(deviceName.replace(/ \([A-Z]:\)$/, ""), taken);
