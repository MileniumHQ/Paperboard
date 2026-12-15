// Colors as numbers: reading and writing #rrggbb, how far apart two colors
// read (WCAG contrast), and OKLCH, where a lightness step looks the same in
// every hue. Pure math with no page, so a service can use it too.

/** A color's red, green and blue, each 0–255. */
export interface Rgb {
    r: number;
    g: number;
    b: number;
}

/** A color in OKLCH: lightness 0–1, chroma from 0 (grey) up, hue in degrees. */
export interface Oklch {
    l: number;
    c: number;
    h: number;
}

/** A color's hue in degrees, saturation 0–1 and value 0–1, as a picker shows it. */
export interface Hsv {
    h: number;
    s: number;
    v: number;
}

const HEX = /^#[\da-f]{6}$/i;

/** Whether `value` is a #rrggbb color. */
export function isHexColor(value: unknown): value is string {
    return typeof value === "string" && HEX.test(value);
}

/** #rrggbb as its channels. Throws on anything else. */
export function hexToRgb(hex: string): Rgb {
    if (!isHexColor(hex)) throw new Error(`"${hex}" isn't a #rrggbb color`);
    const n = Number.parseInt(hex.slice(1), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Channels as lowercase #rrggbb, each rounded and held to 0–255. */
export function rgbToHex({ r, g, b }: Rgb): string {
    const part = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
    return `#${part(r)}${part(g)}${part(b)}`;
}

const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** A color's WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance(hex: string): number {
    const { r, g, b } = hexToRgb(hex);
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG contrast between two colors, 1 to 21: 4.5 is enough for small text, 3 for large text and shapes. */
export function contrastRatio(a: string, b: string): number {
    const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
}

/** #rrggbb as OKLCH. */
export function hexToOklch(hex: string): Oklch {
    const { r, g, b } = hexToRgb(hex);
    const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const c = Math.hypot(A, B);
    const h = c < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
    return { l: L, c, h };
}

function oklchToLinear({ l, c, h }: Oklch): [number, number, number] {
    const a = c * Math.cos((h * Math.PI) / 180);
    const b = c * Math.sin((h * Math.PI) / 180);
    const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
        4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
        -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
        -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
    ];
}

/**
 * OKLCH as #rrggbb. A color past what a screen shows keeps its lightness and
 * hue and loses chroma until it fits, so it never turns another hue.
 */
export function oklchToHex(color: Oklch): string {
    const l = Math.min(1, Math.max(0, color.l));
    const fits = (c: number) => oklchToLinear({ l, c, h: color.h }).every((v) => v >= -1e-4 && v <= 1 + 1e-4);
    let c = Math.max(0, color.c);
    if (!fits(c)) {
        let lo = 0;
        let hi = c;
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (fits(mid)) lo = mid;
            else hi = mid;
        }
        c = lo;
    }
    const [r, g, b] = oklchToLinear({ l, c, h: color.h });
    return rgbToHex({ r: fromLinear(Math.min(1, Math.max(0, r))), g: fromLinear(Math.min(1, Math.max(0, g))), b: fromLinear(Math.min(1, Math.max(0, b))) });
}

/** #rrggbb as hue, saturation and value. A grey has no hue of its own: it comes out 0. */
export function hexToHsv(hex: string): Hsv {
    const { r, g, b } = hexToRgb(hex);
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    let h = 0;
    if (d > 0) {
        if (max === r) h = ((g - b) / d + 6) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
    }
    return { h: h * 60, s: max === 0 ? 0 : d / max, v: max / 255 };
}

/** Hue, saturation and value as #rrggbb. */
export function hsvToHex({ h, s, v }: Hsv): string {
    const f = (n: number) => {
        const k = (n + h / 60) % 6;
        return 255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    };
    return rgbToHex({ r: f(5), g: f(3), b: f(1) });
}

/** `a` mixed `amount` (0–1) of the way to `b`, channel by channel, as color-mix(in srgb) does. */
export function mixHex(a: string, b: string, amount: number): string {
    const x = hexToRgb(a);
    const y = hexToRgb(b);
    const t = Math.min(1, Math.max(0, amount));
    return rgbToHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}
