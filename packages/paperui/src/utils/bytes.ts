import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { t } from "../lang";

// kilo-, mega-, giga- and terabytes
const UNIT_COUNT = 4;
const STEP = 1024;

function unitName(unit: number): string {
    switch (unit) {
        case 0:
            return t("bytes.kb");
        case 1:
            return t("bytes.mb");
        case 2:
            return t("bytes.gb");
        default:
            return t("bytes.tb");
    }
}

// under ten keeps one decimal so a slow download still visibly moves, and a
// whole number drops it; written the language's way ("1,5" in French)
function amount(value: number): string {
    return new Intl.NumberFormat(currentLanguage(), { maximumFractionDigits: value < 10 ? 1 : 0, useGrouping: false }).format(value);
}

/**
 * How much of a download has arrived, both numbers in the total's unit:
 * "5.6 / 6 GB". The one wording every download in Paperboard uses.
 */
export function formatByteProgress(done: number, total: number): string {
    if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
        throw new Error(`formatByteProgress needs a positive total, got ${done} of ${total}`);
    }
    let unit = 0;
    let divisor = STEP;
    while (unit < UNIT_COUNT - 1 && total >= divisor * STEP) {
        unit += 1;
        divisor *= STEP;
    }
    const clamped = Math.min(Math.max(done, 0), total);
    return t("bytes.progress", { done: amount(clamped / divisor), total: amount(total / divisor), unit: unitName(unit) });
}

/** A size as people read it: "820 bytes", "48 KB", "1.2 GB", in the same units and rounding as formatByteProgress. */
export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) throw new Error(`formatBytes needs a size, got ${bytes}`);
    const whole = Math.round(bytes);
    if (whole < STEP) return t("bytes.bytes", { count: whole });
    let unit = 0;
    let value = bytes / STEP;
    // promoted on the amount shown, so 1023.6 KB reads "1 MB", not "1024 KB"
    while (unit < UNIT_COUNT - 1 && Math.round(value) >= STEP) {
        unit += 1;
        value /= STEP;
    }
    return t("bytes.size", { amount: amount(value), unit: unitName(unit) });
}
