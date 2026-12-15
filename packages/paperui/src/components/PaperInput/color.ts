// Keep hue independent of RGB while editing. White, black and grays lose
// the hue in hex, but moving back into the spectrum should bring it back.
export interface Color {
    hue: number;
    saturation: number;
    brightness: number;
    opacity: number;
}

export function parseHex(text: string, alpha: boolean): Color | undefined {
    const hex = text.trim().replace(/^#/, "");
    if (!(alpha ? /^(?:[\da-f]{6}|[\da-f]{8})$/i : /^[\da-f]{6}$/i).test(hex)) return;
    const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
    const r = channel(0), g = channel(2), b = channel(4);
    const brightness = Math.max(r, g, b);
    const delta = brightness - Math.min(r, g, b);
    const sector = !delta ? 0 : brightness === r ? (g - b) / delta
        : brightness === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    return {
        hue: (sector * 60 + 360) % 360,
        saturation: brightness ? delta / brightness : 0,
        brightness,
        opacity: hex.length === 8 ? channel(6) : 1,
    };
}

export function toHex(color: Color, alpha: boolean): string {
    const { hue, saturation, brightness, opacity } = color;
    const byte = (value: number) => Math.round(value * 255).toString(16).padStart(2, "0");
    // Each RGB channel follows the same six-sector ramp, shifted by 120°.
    const channel = (offset: number) => {
        const k = (offset + hue / 60) % 6;
        return byte(brightness * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return "#" + channel(5) + channel(3) + channel(1) + (alpha ? byte(opacity) : "");
}
