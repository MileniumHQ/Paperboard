import { Show } from "solid-js";
import { Render } from "../../landing/Screenshot";

// A world's box on the page (learn.css, .learn-world). With scripts and WebGL
// its canvas draws the live world (page.ts), larger than the box so what
// stands tallest is never cut off; without, a still of the same frame
// (stills.ts, public/renders/world-*.png) stands in, so the page lays out
// alike either way. The worlds are decoration: the copy beside them says it.

/** The worlds a page can show: the chapters' growing one, or the finale's wide one. */
export type WorldName = "growing" | "wide";

const SIZES = { growing: "(max-width: 900px) 100vw, 640px", wide: "100vw" } satisfies Record<WorldName, string>;

/** The live world; `still` names the picture that stands in for it in its own box. */
export function LiveWorld(props: { name: WorldName; still?: string }) {
    return (
        <div class={`learn-world is-${props.name}`} data-world={props.name}>
            <canvas class="learn-world-canvas" aria-hidden="true" />
            <Show when={props.still}>{(still) => <StillPicture name={props.name} render={still()} />}</Show>
        </div>
    );
}

/** A still of the world alone, where the live one is drawn elsewhere (a chapter's, beside the chapters' one stage). */
export function StillWorld(props: { name: WorldName; render: string }) {
    return (
        <div class={`learn-world is-${props.name}`}>
            <StillPicture name={props.name} render={props.render} />
        </div>
    );
}

function StillPicture(props: { name: WorldName; render: string }) {
    return (
        <div class="learn-world-still">
            <Render name={props.render} alt="" sizes={SIZES[props.name]} />
        </div>
    );
}
