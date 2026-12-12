// The flags the Flag widget can fly: horizontal stripes, top to bottom,
// equal heights (a wider band is a colour repeated). Each is its original
// design except Pride, which is drawn in PaperUI's own colours so it
// follows the theme. Apple's 1977 logo flies last.
import { t } from "../../../../../shared/lang";

export interface Flag {
    id: string;
    /** a `--paper-*` token name or a hex colour */
    stripes: string[];
}

export const FLAGS: Flag[] = [
    {
        id: "pride",
        stripes: ["--paper-danger", "--paper-attention", "--paper-warning", "--paper-success", "--paper-primary", "--paper-extra-2"],
    },
    { id: "trans", stripes: ["#5bcefa", "#f5a9b8", "#ffffff", "#f5a9b8", "#5bcefa"] },
    { id: "bi", stripes: ["#d60270", "#d60270", "#9b4f96", "#0038a8", "#0038a8"] },
    { id: "pan", stripes: ["#ff218c", "#ffd800", "#21b1ff"] },
    { id: "lesbian", stripes: ["#d52d00", "#ff9a56", "#ffffff", "#d362a4", "#a30262"] },
    { id: "gay", stripes: ["#078d70", "#26ceaa", "#98e8c1", "#ffffff", "#7bade2", "#5049cc", "#3d1a78"] },
    { id: "nonbinary", stripes: ["#fcf434", "#ffffff", "#9c59d1", "#2c2c2c"] },
    { id: "genderfluid", stripes: ["#ff76a4", "#ffffff", "#c011d7", "#000000", "#2f3cbe"] },
    { id: "genderqueer", stripes: ["#b57edc", "#ffffff", "#4a8123"] },
    { id: "agender", stripes: ["#000000", "#bcc4c7", "#ffffff", "#b7f684", "#ffffff", "#bcc4c7", "#000000"] },
    { id: "asexual", stripes: ["#000000", "#a3a3a3", "#ffffff", "#800080"] },
    { id: "aromantic", stripes: ["#3da542", "#a7d379", "#ffffff", "#a9a9a9", "#000000"] },
    { id: "apple", stripes: ["#61bb46", "#fdb827", "#f5821f", "#e03a3e", "#963d97", "#009ddc"] },
];

/** A flag's name, as the gallery and the widget's label say it. */
export function flagName(id: string): string {
    switch (id) {
        case "pride":
            return t("flags.pride");
        case "trans":
            return t("flags.trans");
        case "bi":
            return t("flags.bi");
        case "pan":
            return t("flags.pan");
        case "lesbian":
            return t("flags.lesbian");
        case "gay":
            return t("flags.gay");
        case "nonbinary":
            return t("flags.nonbinary");
        case "genderfluid":
            return t("flags.genderfluid");
        case "genderqueer":
            return t("flags.genderqueer");
        case "agender":
            return t("flags.agender");
        case "asexual":
            return t("flags.asexual");
        case "aromantic":
            return t("flags.aromantic");
        case "apple":
            return "Apple"; // strings: brand name
        default:
            throw new Error(`No flag "${id}"`);
    }
}

/** A stripe as CSS: a token is read through `var()`, a hex is used as is. */
export function stripeColor(stripe: string): string {
    return stripe.startsWith("--paper-") ? `var(${stripe})` : stripe;
}

export function flagById(id: string | undefined): Flag | undefined {
    return FLAGS.find((flag) => flag.id === id);
}
