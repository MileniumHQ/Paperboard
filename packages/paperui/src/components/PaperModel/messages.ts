// What the viewer says when it can't show a model: one place, so the
// component, its scene and the thumbnails say the same thing.

import { t } from "../../lang";

export type ModelProblem = "unreachable" | "missing" | "unreadable" | "empty" | "foreign" | "compression" | "format" | "viewer" | "webgl" | "lost";

export function modelMessage(problem: ModelProblem): string {
    switch (problem) {
        case "unreachable":
            return t("model.unreachable");
        case "missing":
            return t("model.missing");
        case "unreadable":
            return t("model.unreadable");
        case "empty":
            return t("model.empty");
        case "foreign":
            return t("model.foreign");
        case "compression":
            return t("model.compression");
        case "format":
            return t("model.format");
        case "viewer":
            return t("model.viewer");
        case "webgl":
            return t("model.webgl");
        case "lost":
            return t("model.lost");
    }
}

/** A failure the viewer shows, with Retry when trying again could help. */
export interface ModelFailure {
    message: string;
    retry?: () => void;
}
