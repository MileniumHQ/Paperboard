import { currentLanguage } from "@mileniumhq/paperapi/strings";

/** Presentation shared by the Modrinth add-on browsers. */
export function formatCount(count: number): string {
    return new Intl.NumberFormat(currentLanguage(), { notation: "compact", maximumFractionDigits: 1 }).format(count);
}

/** Modrinth version numbers are free text, including both 4.4.4 and v4.4.4. */
export const versionLabel = (version: string) => (/^v\d/i.test(version) ? version : `v${version}`);
