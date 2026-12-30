import styles from "./index.module.css";
import { createSignal, splitProps, Show, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { roleVars, isPaperRole } from "../../utils/colors";
import type { PaperRole } from "../../types";
import { mergeStyle } from "../../utils/style";
import { cx } from "../../utils/cx";
import { t } from "../../lang";

export type PaperAvatarSize = "small" | "medium" | "large" | "xlarge";

export interface PaperAvatarProps extends JSX.HTMLAttributes<HTMLSpanElement> {
    src?: string;
    alt?: string;
    size?: PaperAvatarSize;
    /** square: rounded tiles for app and plugin icons; sharp: square corners
     * for art that draws its own edge, such as pixel art */
    shape?: "circle" | "square" | "sharp";
    /** shown when src is missing or fails: an icon's name, an emoji or a monogram, as PaperIcon's symbol */
    fallbackIcon?: string;
    /** tint the fallback chip with a semantic role (the active item of a set) */
    accent?: PaperRole;
    /** makes the avatar a button: hovering darkens it under an edit glyph */
    onEdit?: () => void;
    /** the edit button's accessible name and tooltip */
    editLabel?: string;
}

/**
 * An avatar: image when available, icon on a surface chip when not. The chip
 * background belongs to the fallback glyph only — an image avatar is drawn on
 * a transparent background so its own pixels (and any transparency) show.
 */
export function PaperAvatar(props: PaperAvatarProps) {
    const [local, rest] = splitProps(props, [
        "src",
        "alt",
        "size",
        "shape",
        "fallbackIcon",
        "accent",
        "onEdit",
        "editLabel",
        "class",
        "classList",
        "style",
    ]);

    // the src that failed to load: it shows the fallback glyph until the
    // src changes to one that may load
    const [failedSrc, setFailedSrc] = createSignal<string>();
    const image = () => (local.src && local.src !== failedSrc() ? local.src : undefined);

    const className = () =>
        cx(
            styles.PaperAvatar,
            styles[local.size ?? "medium"],
            local.shape === "square" ? styles.square : "",
            local.shape === "sharp" ? styles.sharp : "",
            image() ? "" : styles.chip,
            !image() && local.accent ? styles.accent : "",
            local.onEdit ? styles.editable : "",
            local.class,
        );

    return (
        <span
            {...rest}
            class={className()}
            classList={local.classList}
            style={mergeStyle(isPaperRole(local.accent) ? { ...roleVars(local.accent) } : {}, local.style)}
        >
            <Show
                when={image()}
                fallback={
                    <span class={styles.fallback}>
                        <PaperIcon symbol={local.fallbackIcon || "person"} />
                    </span>
                }
            >
                {(src) => (
                    <img
                        src={src()}
                        alt={local.alt || ""}
                        class={styles.image}
                        onError={() => setFailedSrc(src())}
                    />
                )}
            </Show>
            <Show when={local.onEdit}>
                {(onEdit) => (
                    <button
                        type="button"
                        class={styles.edit}
                        title={local.editLabel || t("common.edit")}
                        aria-label={local.editLabel || t("common.edit")}
                        onClick={() => onEdit()()}
                    >
                        <PaperIcon>edit</PaperIcon>
                    </button>
                )}
            </Show>
        </span>
    );
}
