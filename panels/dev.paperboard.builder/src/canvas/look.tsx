// A page's look (its document's style) as PaperUI draws it: a PaperProvider
// around the page alone, with its own theme and a few tokens over PaperUI's.
// The canvas and Preview both wrap the page in it, so the editor around the
// page keeps Paperboard's look while the page shows its own.
import type { JSX } from "solid-js";
import { cx, getVarCss, PaperProvider, type PaperRole, type PaperTokens } from "@mileniumhq/paperui";
import type { PageStyle } from "../lib/contract";
import styles from "./render.module.css";

/** The PaperUI role each accent is; blue is PaperUI's own primary. */
export const ACCENT_ROLES: Record<PageStyle["accent"], PaperRole> = {
    blue: "primary",
    purple: "extra-2",
    green: "success",
    orange: "attention",
    pink: "extra-3",
    teal: "extra-1",
};

/** The tokens a look sets over PaperUI's own. */
export function lookTokens(style: PageStyle): PaperTokens {
    const tokens: PaperTokens = {};
    if (style.accent !== "blue") tokens.primary = getVarCss(ACCENT_ROLES[style.accent]);
    if (style.corners === "sharp") tokens["border-radius"] = getVarCss("uigap-third");
    if (style.corners === "round") {
        tokens["border-radius"] = getVarCss("uigap-double");
        tokens["control-radius"] = getVarCss("border-radius-pill");
        tokens["toggle-radius"] = getVarCss("border-radius-pill");
    }
    if (style.font === "rounded") tokens["font-family"] = getVarCss("font-family-rounded");
    if (style.font === "mono") tokens["font-family"] = getVarCss("font-family-code");
    return tokens;
}

/** The page, in its own look. Without a style yet (a page still loading), PaperUI's. */
export function PageLook(props: { style: PageStyle | undefined; class?: string; children: JSX.Element }) {
    // auto follows Paperboard's light or dark, as the editor around it does
    const theme = () => {
        const mode = props.style?.mode;
        return mode === "auto" ? undefined : mode;
    };
    return (
        <PaperProvider
            class={cx(styles.look, props.class)}
            theme={theme()}
            tokens={props.style ? lookTokens(props.style) : undefined}
        >
            {props.children}
        </PaperProvider>
    );
}
