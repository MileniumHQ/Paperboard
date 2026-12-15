import styles from "./index.module.css";
import { splitProps, Show, type JSX } from "solid-js";
import type { PaperColor } from "../../types";
import { resolveColor } from "../../utils/theme";
import { cx } from "../../utils/cx";
import { parseSymbol, type PaperSymbol } from "../../symbols";

export interface PaperIconProps extends JSX.HTMLAttributes<HTMLSpanElement> {
    zeroHeight?: boolean;
    /** the children are up to three letters, drawn in their place */
    monogram?: boolean;
    /** the children are one emoji, drawn by the system's emoji font */
    emoji?: boolean;
    /**
     * A symbol someone picked: an icon's name, an emoji or a monogram, kept
     * as one string (see parseSymbol). Drawn in place of the children.
     * Throws on a malformed one: check a symbol read from outside with
     * isSymbol first.
     */
    symbol?: PaperSymbol;
    src?: string;
    alt?: string;
    /**
     * draw `src` as a stencil, for one-color logos: in the current text
     * color, or in the color named. A logo inside a control that colors its
     * icons (a PaperSelectorItem's are the primary color) names "text" to
     * stay the brand's single color.
     */
    tint?: boolean | PaperColor;
    /** keep pixel art crisp when `src` is scaled up */
    pixelated?: boolean;
    /**
     * What the icon means, for an icon that carries information no nearby
     * text does. Without it the icon is decorative and hidden from
     * assistive technology: a symbol's ligature text ("content_copy") is a
     * font trick, not a name, and must never be read out or become part of
     * a control's accessible name.
     */
    label?: string;
}

export function PaperIcon(props: PaperIconProps) {
    const [local, rest] = splitProps(props, [
        "zeroHeight",
        "monogram",
        "emoji",
        "symbol",
        "src",
        "alt",
        "tint",
        "pixelated",
        "class",
        "classList",
        "children",
        "label",
    ]);

    // explicit aria-* from the caller (in rest) still win
    const semantics = () =>
        local.label
            ? { role: "img" as const, "aria-label": local.label }
            : { "aria-hidden": "true" as const };

    const symbol = () => (local.symbol === undefined ? undefined : parseSymbol(local.symbol));
    const kind = () => symbol()?.kind ?? (local.monogram ? "monogram" : local.emoji ? "emoji" : "icon");

    const className = () =>
        cx(
            styles.PaperIcon,
            local.zeroHeight ? styles.zeroHeight : "",
            kind() === "monogram" ? styles.monogram : "",
            kind() === "emoji" ? styles.emoji : "",
            local.class,
        );

    const content = () => {
        const parts = symbol();
        if (!parts) return local.children;
        return parts.kind === "icon" ? parts.name : parts.kind === "emoji" ? parts.emoji : parts.text;
    };

    return (
        <span {...semantics()} {...rest} class={className()} classList={local.classList}>
            <Show when={local.src} fallback={content()}>
                {(src) => (
                    <Show
                        when={local.tint}
                        fallback={
                            <img
                                src={src()}
                                alt={local.alt ?? ""}
                                class={cx(styles.iconImage, local.pixelated ? styles.pixelated : "")}
                            />
                        }
                    >
                        {/* the image's alpha cut out of the text color. Set here, not
                            through a custom property, so a relative address is read
                            against the page and not the stylesheet */}
                        <span
                            class={[styles.iconImage, styles.tint].join(" ")}
                            style={{
                                "mask-image": `url(${JSON.stringify(src())})`,
                                "background-color": typeof local.tint === "string" ? resolveColor(local.tint) : undefined,
                            }}
                        />
                    </Show>
                )}
            </Show>
        </span>
    );
}
