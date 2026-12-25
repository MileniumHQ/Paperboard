// Pictures in one row, moved by the arrows or a swipe. An arrow is only for where there's more to see.
import { PaperButton, PaperIcon, prefersReducedMotion } from "@mileniumhq/paperui";
import { createSignal, For, onCleanup, onMount } from "solid-js";
import type { Node } from "./tree";
import { useView } from "./view";

interface Shot {
    src: string;
    dark: string;
    alt: string;
}

export function Gallery(props: { node: Node; isDark: () => boolean }) {
    const view = useView();
    let track!: HTMLDivElement;
    const [ends, setEnds] = createSignal([true, true]);
    const look = () => setEnds([track.scrollLeft <= 1, track.scrollLeft + track.clientWidth >= track.scrollWidth - 1]);
    const step = (by: 1 | -1) => {
        const wide = (track.firstElementChild as HTMLElement).offsetWidth + parseFloat(getComputedStyle(track).columnGap);
        track.scrollBy({ left: by * wide, behavior: prefersReducedMotion(track) ? "auto" : "smooth" });
    };
    onMount(() => {
        const sized = new ResizeObserver(look);
        sized.observe(track);
        onCleanup(() => sized.disconnect());
    });
    const arrow = (symbol: string, title: () => string, isEnd: () => boolean, by: 1 | -1) => (
        <PaperButton icon variant="text" aria-label={title()} title={title()} disabled={isEnd()} onClick={() => step(by)}>
            <PaperIcon symbol={symbol} />
        </PaperButton>
    );
    return (
        <section class="gallery" aria-label={props.node.label} data-key={props.node.key || undefined}>
            {arrow("chevron_left", () => props.node.previous, () => ends()[0], -1)}
            <div ref={track} onScroll={look}>
                <For each={props.node.pictures as Shot[]}>
                    {(shot, place) => (
                        <button type="button" onClick={() => view.act(props.node.onOpen, place())}>
                            <img src={view.picture((props.isDark() && shot.dark) || shot.src)} alt={shot.alt} draggable={false} />
                        </button>
                    )}
                </For>
            </div>
            {arrow("chevron_right", () => props.node.next, () => ends()[1], 1)}
        </section>
    );
}
