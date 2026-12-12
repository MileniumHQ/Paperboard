import { createEffect, createSignal, For, on, onCleanup, onMount, type Component } from "solid-js";
import { PaperButton, PaperIcon, PaperPreviewModal, prefersReducedMotion, usePaper } from "@mileniumhq/paperui";
import type { StoreScreenshot } from "@mileniumhq/paperapi/internal";
import { shotPicture } from "./library";
import styles from "./Library.module.css";
import { t } from "../../../../shared/lang";

/**
 * A panel's screenshots in one row, moved by the arrows or a swipe. The arrows
 * disable at either end, so the row never pretends there is more to see.
 */
const LibraryGallery: Component<{ panelName: string; shots: StoreScreenshot[] }> = (props) => {
    const paper = usePaper();
    const picture = (shot: StoreScreenshot) => shotPicture(shot, paper?.resolvedTheme() === "dark");
    const alt = (shot: StoreScreenshot, index: number) => shot.alt ?? t("library.screenshot", { name: props.panelName, number: index + 1 });
    const [preview, setPreview] = createSignal<number | null>(null);
    const previewed = () => (preview() === null ? undefined : props.shots[preview()!]);

    let track!: HTMLDivElement;
    const [atStart, setAtStart] = createSignal(true);
    const [atEnd, setAtEnd] = createSignal(true);
    const sync = () => {
        setAtStart(track.scrollLeft <= 1);
        setAtEnd(track.scrollLeft + track.clientWidth >= track.scrollWidth - 1);
    };
    const step = (direction: 1 | -1) => {
        const frame = track.firstElementChild as HTMLElement;
        track.scrollBy({ left: direction * (frame.offsetWidth + parseFloat(getComputedStyle(track).columnGap)), behavior: prefersReducedMotion(track) ? "auto" : "smooth" });
    };
    // frames added or removed move the end without resizing the track
    createEffect(on(() => props.shots.length, sync, { defer: true }));
    onMount(() => {
        const observer = new ResizeObserver(sync);
        observer.observe(track);
        onCleanup(() => observer.disconnect());
    });

    return (
        <section class={styles.gallery} aria-label={t("library.screenshots")}>
            <PaperButton class={styles.arrow} icon variant="text" aria-label={t("library.previousScreenshot")} disabled={atStart()} onClick={() => step(-1)}>
                <PaperIcon aria-hidden="true">chevron_left</PaperIcon>
            </PaperButton>
            <div class={styles.shots} ref={track} onScroll={sync}>
                <For each={props.shots}>
                    {(shot, index) => (
                        <button type="button" class={styles.shot} onClick={() => setPreview(index())}>
                            <img src={picture(shot)} alt={alt(shot, index())} decoding="async" draggable={false} />
                        </button>
                    )}
                </For>
            </div>
            <PaperButton class={styles.arrow} icon variant="text" aria-label={t("library.nextScreenshot")} disabled={atEnd()} onClick={() => step(1)}>
                <PaperIcon aria-hidden="true">chevron_right</PaperIcon>
            </PaperButton>
            <PaperPreviewModal
                open={previewed() !== undefined}
                onClose={() => setPreview(null)}
                src={previewed() && picture(previewed()!)}
                name={previewed() ? alt(previewed()!, preview()!) : ""}
                kind="image"
            />
        </section>
    );
};

export default LibraryGallery;
