import type { GameArt } from "./types";
import { t } from "../lang";
const tagline = (id: string): string => {
    switch (id) {
        case "minecraft": return t("games.shared.taglines.minecraft");
        case "terraria": return t("games.shared.taglines.terraria");
        case "counter-strike-2": return t("games.shared.taglines.counterStrike2");
        case "team-fortress-2": return t("games.shared.taglines.teamFortress2");
        case "garrys-mod": return t("games.shared.taglines.garrysMod");
        case "palworld": return t("games.shared.taglines.palworld");
        case "rust": return t("games.shared.taglines.rust");
        case "valheim": return t("games.shared.taglines.valheim");
        case "factorio": return t("games.shared.taglines.factorio");
        default: throw new Error(`No tagline for game "${id}"`);
    }
};
/**
 * Where scripts/fetch-game-art.ts puts a game's art; the panel never fetches art at runtime.
 * Relative to the panel's folder, not the host's root: a browser host serves the panel from
 * /_panel/<computer>/<panel>/, where a leading slash would land on the shell's own files.
 */
export const gameArt = (id: string): GameArt => ({
    get tagline() { return tagline(id); },
    banner: `assets/games/${id}/banner.webp`,
    icon: `assets/games/${id}/icon.webp`,
});
