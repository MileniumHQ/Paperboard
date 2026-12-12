// How full a backup location is, in words, for the chooser and settings.
import type { Accessor } from "solid-js";
import { backupLocationsApi, type BackupLocation, type BackupLocationUsage } from "@mileniumhq/paperapi";
import { createRead, formatBytes, type Read } from "@mileniumhq/paperui";
import { t } from "../../../../shared/lang";

/** A location's usage, read as it appears and again each time `round` changes. */
export function createLocationUsage(locationId: string, computerId: string, round?: Accessor<number>): Read<BackupLocationUsage> {
    return createRead(() => backupLocationsApi.usage(locationId, computerId), round ? { source: round } : {});
}

export function usageText(usage: Read<BackupLocationUsage>, kind: BackupLocation["kind"]): string {
    const failed = usage.error();
    if (failed) return kind === "computer" ? t("backupUsage.unreachable") : kind === "device" ? failed : t("backupUsage.unavailable", { reason: failed });
    const now = usage.value();
    if (!now) return t("backupUsage.checking");
    return now.available === null
        ? t("backupUsage.noLimit", { used: formatBytes(now.used) })
        : t("backupUsage.free", { used: formatBytes(now.used), free: formatBytes(now.available) });
}
