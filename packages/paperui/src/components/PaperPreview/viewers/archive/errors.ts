import { t } from "../../../../lang";

// An archive's failures, said the way the preview says them; `why` is where
// the archive went wrong, kept as the error's cause for whoever debugs it.

/** The archive is broken partway. */
export const damaged = (why: string) => new Error(t("preview.errors.archiveDamaged"), { cause: why });
/** Not an archive at all, or broken where it says what it is. */
export const unreadable = (why: string) => new Error(t("preview.errors.notAnArchive"), { cause: why });
/** A real archive, packed in a way the preview doesn't unpack. */
export const unsupported = (why: string) => new Error(t("preview.errors.archiveUnsupported"), { cause: why });
