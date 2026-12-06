// The relief every piece of display artwork is printed with: an
// accent-tinted inner edge, a soft drop and the paper grain. <marketing-text>
// and MarketingGlyph draw their shapes through these filters, so the
// lettering and a symbol beside it look pressed into the same page.
//
// `size` is the artwork's size in the drawing's own units (a font size, a
// glyph's height); the shadows and grain scale with it.

const round = (value: number) => +value.toFixed(2);

/**
 * The relief's <filter> definitions, ids prefixed with `id`; the colours come
 * from the classes in reliefStyles. `deep` rounds the artwork into a filled
 * shape, for the one display line a screen opens on: lit from straight
 * above, its face fills toward the accent through its lower body and darkens
 * at its lowest edges, under a heavier grain, over a dark contact shadow in
 * an accent glow and a longer, darker drop.
 */
export function reliefFilters(id: string, size: number, deep = false): string {
    const r = (value: number) => round(value * (size / 200));
    const drop = deep
        ? `<feGaussianBlur in="SourceAlpha" stdDeviation="${r(3)}" />
            <feOffset dx="0" dy="${r(5)}" result="contactOffset" />
            <feFlood class="core" flood-opacity="0.85" />
            <feComposite in2="contactOffset" operator="in" result="contact" />
            <feGaussianBlur in="SourceAlpha" stdDeviation="${r(10)}" />
            <feOffset dx="0" dy="${r(12)}" result="nearOffset" />
            <feFlood class="shade" flood-opacity="0.6" />
            <feComposite in2="nearOffset" operator="in" result="near" />
            <feGaussianBlur in="SourceAlpha" stdDeviation="${r(22)}" result="farBlur" />
            <feOffset in="farBlur" dx="0" dy="${r(20)}" result="farOffset" />
            <feFlood class="drop" flood-opacity="0.55" />
            <feComposite in2="farOffset" operator="in" result="far" />
            <feMerge><feMergeNode in="far" /><feMergeNode in="near" /><feMergeNode in="contact" /><feMergeNode in="SourceGraphic" /></feMerge>`
        : `<feDropShadow class="drop" dx="0" dy="0" stdDeviation="${r(19)}" flood-opacity="0.35" />`;
    // Lit from straight above, as real light falls: a broad accent fill
    // through the lower body, an accent rim along the lower edges, and a
    // plain dark core where the face turns furthest from the light. Below,
    // a dark contact shadow sits in an accent glow.
    const shade = (name: string, rise: number, blur: number, opacity: number, colour = "inner") =>
        `<feOffset in="inverted" dx="0" dy="${r(-rise)}" />
            <feGaussianBlur stdDeviation="${r(blur)}" />
            <feComposite in2="SourceAlpha" operator="in" result="${name}Edge" />
            <feFlood class="${colour}" flood-opacity="${opacity}" />
            <feComposite in2="${name}Edge" operator="in" result="${name}" />`;
    const inner = deep
        ? `<feComponentTransfer in="SourceAlpha" result="inverted"><feFuncA type="linear" slope="-1" intercept="1" /></feComponentTransfer>
            ${shade("fill", 22, 16, 0.35)}
            ${shade("rim", 10, 6, 0.7)}
            ${shade("core", 4, 3, 0.55, "core")}
            <feMerge><feMergeNode in="SourceGraphic" /><feMergeNode in="fill" /><feMergeNode in="rim" /><feMergeNode in="core" /></feMerge>`
        : `<feComponentTransfer in="SourceAlpha" result="inverted"><feFuncA type="linear" slope="-1" intercept="1" /></feComponentTransfer>
            <feOffset in="inverted" dx="${r(6)}" dy="${r(6)}" result="shifted" />
            <feGaussianBlur in="shifted" stdDeviation="${r(2)}" result="blurred" />
            <feComposite in="blurred" in2="SourceAlpha" operator="in" result="edge" />
            <feFlood class="inner" flood-opacity="0.4" result="tint" />
            <feComposite in="tint" in2="edge" operator="in" result="tinted" />
            <feMerge><feMergeNode in="SourceGraphic" /><feMergeNode in="tinted" /></feMerge>`;
    const grain = deep ? 0.07 : 0.033;
    return `<filter id="${id}-drop" x="-50%" y="-50%" width="200%" height="200%">
            ${drop}
        </filter>
        <filter id="${id}-inner" x="-30%" y="-30%" width="160%" height="160%">
            ${inner}
        </filter>
        <filter id="${id}-grain" x="0%" y="0%" width="100%" height="100%">
            <feTurbulence type="fractalNoise" baseFrequency="${round(0.8 * Math.max(0.4, Math.min(3, 200 / size)))}" numOctaves="3" stitchTiles="stitch" result="noise" />
            <feColorMatrix type="matrix" in="noise" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${grain} ${grain} ${grain} 0 0" result="speckle" />
            <feFlood class="ink" result="ink" />
            <feComposite in="ink" in2="speckle" operator="in" result="inkSpeckle" />
            <feComposite in="inkSpeckle" in2="SourceAlpha" operator="in" />
        </filter>`;
}

/** The filters' colours, every selector under `scope` (empty inside a shadow root). */
export function reliefStyles(scope = ""): string {
    return `
${scope} .drop {
    flood-color: var(--paper-marketing-ink);
}
${scope} .inner {
    flood-color: var(--marketing-accent);
}
${scope} .core {
    flood-color: color-mix(in srgb, var(--marketing-accent) 18%, var(--paper-marketing-ink));
}
${scope} .shade {
    flood-color: color-mix(in srgb, var(--marketing-accent) 58%, var(--paper-marketing-ink));
}
${scope} .ink {
    flood-color: var(--paper-marketing-ink);
}
${scope} .grain {
    fill: var(--paper-marketing-ink);
    pointer-events: none;
}
`;
}
