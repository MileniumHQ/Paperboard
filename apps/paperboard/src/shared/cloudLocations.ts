// The backup locations that are signed in to in a browser.
import type { BackupLocation } from "@mileniumhq/paperapi";

export type CloudKind = Extract<BackupLocation["kind"], "gdrive" | "onedrive" | "dropbox">;

// strings: brand names
export const CLOUD_NAMES: Record<CloudKind, string> = { gdrive: "Google Drive", onedrive: "OneDrive", dropbox: "Dropbox" };

export const isCloudKind = (kind: unknown): kind is CloudKind => typeof kind === "string" && Object.hasOwn(CLOUD_NAMES, kind);
