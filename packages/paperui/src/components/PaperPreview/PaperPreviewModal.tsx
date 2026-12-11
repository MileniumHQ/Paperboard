import styles from "./PaperPreviewModal.module.css";
import { createEffect, createMemo, createSignal, Index, on, onCleanup, Show, splitProps, type JSX } from "solid-js";
import { PictureFitContext, type PictureFit } from "./fit";
import { ModalLayer } from "../PaperModal/layer";
import { PaperButton } from "../PaperButton";
import { PaperIcon } from "../PaperIcon";
import { PaperTable } from "../PaperTable";
import { prefersNativeVideo } from "../PaperVideo";
import { cx } from "../../utils/cx";
import { previewKind } from "./kinds";
import { PaperPreview, type PaperPreviewFile } from "./PaperPreview";

/** A row of a preview's details: what it is, and its value for this file. */
export interface PaperPreviewDetail {
    label: string;
    value: JSX.Element;
}

export interface PaperPreviewModalProps extends PaperPreviewFile, Omit<JSX.HTMLAttributes<HTMLDivElement>, "title" | "onError"> {
    open?: boolean;
    onClose?: () => void;
    /** More buttons beside Close, like a Save. */
    actions?: JSX.Element;
    /** Called with what went wrong when the file can't be read or drawn; it is also shown in place. */
    onError?: (message: string) => void;
    /** Called with an arrow key while it is open: the host shows the file before or after. With it, Space closes the preview. */
    onStep?: (delta: 1 | -1) => void;
    /** Facts about the file, such as its size and where it is: a Details button shows them beside it, or under it on a narrow screen. */
    details?: readonly PaperPreviewDetail[];
    /** Called once a closed preview has left the screen: what it showed may go now (a blob: URL revoked). */
    onExited?: () => void;
}

/**
 * A file, shown over the page the way PaperModal shows a dialog, rising in
 * as one does: PaperPreview picks its viewer, and its name, its actions and
 * Close sit above it. A press on the space around the file closes it, as the
 * scrim's does. Its details, when it has some, slide out beside it from a
 * Details button, and stay out for the next file until it's pressed again.
 * On a phone or tablet, a video goes straight to the system's own player,
 * and leaving that closes the preview.
 */
export function PaperPreviewModal(props: PaperPreviewModalProps) {
    const [local, file, rest] = splitProps(
        props,
        ["open", "onClose", "actions", "details", "onError", "onStep", "onExited", "class"],
        ["src", "name", "type", "kind", "language", "size", "error"],
    );
    // the file as it was while open: a host that clears it as the preview
    // closes would otherwise swap the viewer for an empty card during the fade
    const shown = createMemo<PaperPreviewFile & { details?: readonly PaperPreviewDetail[] }>(
        (last) =>
            local.open
                ? { src: file.src, name: file.name, type: file.type, kind: file.kind, language: file.language, size: file.size, error: file.error, details: local.details }
                : last,
        { name: "" },
    );
    const [detailsOut, setDetailsOut] = createSignal(false);
    const kind = () => {
        const f = shown();
        return f.kind !== undefined ? f.kind : previewKind(f.name, f.type);
    };

    // the bar sits right above a picture, as wide as it is, however it is zoomed
    const [fit, setFit] = createSignal<PictureFit | null>(null);
    const overPicture = (): JSX.CSSProperties => {
        const picture = fit();
        return picture ? { width: `${picture.width}px`, transform: `translateY(${(picture.frame - picture.height) / 2}px)` } : {};
    };
    // and the details are level with its top
    const besidePicture = (): JSX.CSSProperties => {
        const picture = fit();
        return picture ? { "--picture-top": `${(picture.frame - picture.height) / 2}px` } : {};
    };

    const onKeys = (e: KeyboardEvent) => {
        if (e.defaultPrevented) return;
        const at = e.target as HTMLElement;
        if (e.key === " " && !at.closest("input, textarea, video, audio")) {
            e.preventDefault();
            e.stopPropagation();
            return local.onClose?.();
        }
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        if (at.closest("input, textarea, video, audio, [role=slider]")) return;
        e.preventDefault();
        e.stopPropagation();
        local.onStep?.(e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1);
    };
    createEffect(
        on(
            () => !!local.open && !!local.onStep,
            (listens) => {
                if (!listens) return;
                window.addEventListener("keydown", onKeys, true);
                onCleanup(() => window.removeEventListener("keydown", onKeys, true));
            },
        ),
    );

    // a press that starts and ends on the space around the file closes it; a
    // text selection dragged out of a sheet ends there too, and must not
    let pressedOn: EventTarget | null = null;
    const notePress = (e: PointerEvent) => (pressedOn = e.target);
    const closeOnSpace = (e: MouseEvent) => {
        if (e.target === e.currentTarget && pressedOn === e.currentTarget) local.onClose?.();
    };

    return (
        <ModalLayer
            open={local.open}
            onClose={local.onClose}
            onExited={() => local.onExited?.()}
            aria-label={shown().name}
            {...rest}
            class={cx(styles.PaperPreviewModal, local.class)}
            data-kind={shown().error ? "error" : (kind() ?? "file")}
            onPointerDown={notePress}
            onClick={closeOnSpace}
            content={() => (
                <div class={styles.body} onClick={closeOnSpace}>
                    <div class={styles.group} onClick={closeOnSpace}>
                        <div class={styles.top} classList={{ [styles.eased]: fit()?.eased }} style={overPicture()} onClick={closeOnSpace}>
                            <span class={styles.name} title={shown().name}>
                                {shown().name}
                            </span>
                            <div class={styles.actions}>
                                <Show when={shown().details?.length}>
                                    <PaperButton
                                        icon
                                        size="small"
                                        variant={detailsOut() ? undefined : "text"}
                                        class={styles.detailsButton}
                                        aria-pressed={detailsOut()}
                                        aria-label="Details"
                                        title="Details"
                                        onClick={() => setDetailsOut(!detailsOut())}
                                    >
                                        info
                                    </PaperButton>
                                </Show>
                                {local.actions}
                                <PaperButton size="small" onClick={() => local.onClose?.()}>
                                    <PaperIcon zeroHeight>close</PaperIcon>
                                    Close
                                </PaperButton>
                            </div>
                        </div>
                        <PictureFitContext.Provider value={setFit}>
                            <PaperPreview
                                class={styles.preview}
                                src={shown().src}
                                name={shown().name}
                                type={shown().type}
                                kind={shown().kind}
                                language={shown().language}
                                size={shown().size}
                                error={shown().error}
                                onError={(message) => local.onError?.(message)}
                                nativeVideo={prefersNativeVideo()}
                                onNativeVideoClose={() => local.onClose?.()}
                                onClick={closeOnSpace}
                            />
                        </PictureFitContext.Provider>
                    </div>
                    <Show when={shown().details?.length}>
                        <div class={styles.detailsSlot} classList={{ [styles.out]: detailsOut() }} inert={!detailsOut()}>
                            <aside class={styles.details} style={besidePicture()} aria-label="Details">
                                <PaperTable borderless>
                                    <tbody>
                                        <Index each={shown().details}>
                                            {(detail) => (
                                                <tr>
                                                    <th scope="row">{detail().label}</th>
                                                    <td>{detail().value}</td>
                                                </tr>
                                            )}
                                        </Index>
                                    </tbody>
                                </PaperTable>
                            </aside>
                        </div>
                    </Show>
                </div>
            )}
        />
    );
}
