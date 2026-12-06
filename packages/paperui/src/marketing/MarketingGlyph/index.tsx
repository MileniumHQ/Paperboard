import { createMemo, createUniqueId, splitProps, type JSX } from "solid-js";
import { cx } from "../../utils/cx";
import { reliefFilters, reliefStyles } from "../elements/relief";
// imported here, not only from the index, so a bundler that skips the index keeps the tokens
import "../marketing.css";
import styles from "./index.module.css";

export interface MarketingGlyphProps extends Omit<JSX.HTMLAttributes<HTMLSpanElement>, "children" | "style"> {
    /** A standalone SVG's markup, such as a `?raw` import, cropped to the glyph: its viewBox is the glyph's box. Its shapes are drawn twice (face and grain), so they carry no ids. */
    svg: string;
    /** What the glyph shows; empty when the words beside it already say it. */
    alt: string;
    /** Height in pixels. */
    size: number;
    /** The page sets the height instead, as a font size sets a letter's, so the glyph grows with the lettering beside it. */
    fluid?: boolean;
    /** The rounded relief, as MarketingText's `deep`. */
    deep?: boolean;
    style?: JSX.CSSProperties;
}

const VIEW_BOX = /<svg\b[^>]*\bviewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/;

/**
 * A symbol printed like MarketingText: its shapes take the lettering's white
 * face, accent-tinted inner edge, soft drop and paper grain, so it reads as
 * one more letter beside the words. The shadows scale with the glyph's own
 * height, as the lettering's do with its font size. It is plain SVG, so a
 * prerendered page shows it without a script.
 */
export function MarketingGlyph(props: MarketingGlyphProps) {
    const [local, rest] = splitProps(props, ["svg", "alt", "size", "fluid", "deep", "class", "style"]);
    const id = `marketing-glyph-${createUniqueId()}`;
    const drawing = createMemo(() => {
        const match = local.svg.match(VIEW_BOX);
        if (!match) throw new Error("MarketingGlyph: svg needs an <svg> element with a viewBox");
        const box = match[1].trim().split(/[\s,]+/).map(Number);
        if (box.length !== 4 || box.some(Number.isNaN) || box[2] <= 0 || box[3] <= 0) {
            throw new Error(`MarketingGlyph: the viewBox "${match[1]}" is not a box`);
        }
        if (/\sid=/.test(match[2])) throw new Error("MarketingGlyph: the svg's shapes are drawn twice, so they can't carry ids");
        return { viewBox: box.join(" "), width: box[2], height: box[3], shapes: match[2] };
    });
    return (
        <span
            {...rest}
            class={cx(styles.glyph, local.class)}
            style={{
                "aspect-ratio": `${drawing().width} / ${drawing().height}`,
                height: local.fluid ? undefined : `${local.size}px`,
                ...local.style,
            }}
            role={local.alt ? "img" : undefined}
            aria-label={local.alt || undefined}
            aria-hidden={local.alt ? undefined : "true"}
        >
            <svg id={id} viewBox={drawing().viewBox} aria-hidden="true">
                <style>{`${reliefStyles(`#${id}`)} #${id} .face * { fill: var(--paper-on-color); }`}</style>
                <defs innerHTML={reliefFilters(id, drawing().height, local.deep)} />
                <g filter={`url(#${id}-drop)`}>
                    <g class="face" filter={`url(#${id}-inner)`} innerHTML={drawing().shapes} />
                    <g class="grain" filter={`url(#${id}-grain)`} innerHTML={drawing().shapes} />
                </g>
            </svg>
        </span>
    );
}
