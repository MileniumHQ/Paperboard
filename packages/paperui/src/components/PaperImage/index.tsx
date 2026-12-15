import { createEffect, createSignal, on, Show, splitProps, type JSX } from "solid-js";
import { PaperIcon } from "../PaperIcon";
import { PaperPreviewModal } from "../PaperPreview";
import { cx } from "../../utils/cx";
import { t } from "../../lang";
import styles from "./index.module.css";

export interface PaperImageProps extends Omit<JSX.HTMLAttributes<HTMLSpanElement>, "onError" | "onClick"> {
    /** The image's address: a URL, a blob: URL or a data: URL. */
    src: string;
    /** What the image shows, for people who can't see it. */
    alt: string;
    /** The title over the larger view; the alt by default. */
    name?: string;
    /** A press opens the image larger, over the page. On by default. */
    preview?: boolean;
    /** Fills its container's width, keeping its shape. */
    fullWidth?: boolean;
    /** Called with what went wrong when the image can't be drawn; it is also shown in its place. */
    onError?: (message: string) => void;
}

/**
 * An image with rounded corners. A press opens it larger, over the whole
 * screen, the way PaperPreviewModal shows a file; Escape or Close puts it
 * away. An image that can't be drawn says so in its place.
 */
export function PaperImage(props: PaperImageProps) {
    const [local, rest] = splitProps(props, ["src", "alt", "name", "preview", "fullWidth", "onError", "class"]);
    const [open, setOpen] = createSignal(false);
    const [failed, setFailed] = createSignal(false);
    // a new address is a new image: it may draw where the old one didn't
    createEffect(on(() => local.src, () => setFailed(false), { defer: true }));
    const title = () => local.name || local.alt;
    const fail = () => {
        setFailed(true);
        local.onError?.(t("image.failed"));
    };
    const img = () => <img class={styles.img} src={local.src} alt={local.alt} draggable={false} onError={fail} />;

    return (
        <span {...rest} class={cx(styles.PaperImage, local.fullWidth && styles.fullWidth, local.class)}>
            <Show
                when={!failed()}
                fallback={
                    <span class={styles.failed} role="img" aria-label={t("image.failedNamed", { name: title() })}>
                        <PaperIcon>broken_image</PaperIcon>
                        <span>{t("image.failed")}</span>
                    </span>
                }
            >
                <Show when={local.preview ?? true} fallback={img()}>
                    <button type="button" class={styles.open} aria-label={t("image.open", { name: title() })} aria-haspopup="dialog" onClick={() => setOpen(true)}>
                        {img()}
                    </button>
                    <PaperPreviewModal open={open()} src={local.src} name={title()} kind="image" onClose={() => setOpen(false)} />
                </Show>
            </Show>
        </span>
    );
}
