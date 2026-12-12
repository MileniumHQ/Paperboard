// How a server status reads on a badge: the panel's Overview and its Home
// widgets show the same words.
import type { PaperBadgeVariant } from "@mileniumhq/paperui";
import type { ServerStatus } from "./state";
import { t } from "../lang";

export function getStatusBadge(status: ServerStatus): {
    label: string;
    variant: PaperBadgeVariant;
} {
    switch (status) {
        case "online":
            return { label: t("core.statusBadge.online"), variant: "success" };
        case "starting":
            return { label: t("core.statusBadge.starting"), variant: "warning" };
        case "stopping":
            return { label: t("core.statusBadge.stopping"), variant: "danger" };
        case "restarting":
            return { label: t("core.statusBadge.restarting"), variant: "warning" };
        case "offline":
        default:
            return { label: t("core.statusBadge.offline"), variant: "monochrome" };
    }
}
