// A token's color as hex, for code that takes nothing else. It reads the page
// only when it's called, so a test can import what imports it.

/**
 * A token's current color as #rrggbb, laid over `under` when it's see-through
 * (without `under`, a see-through color comes out as itself, fully opaque).
 * For code that takes only hex, such as Blockly or xterm: a derived token
 * computes to color(srgb …), which getVar returns as it is. The name takes
 * getVar's forms. Throws when the token isn't set or there's no canvas to work
 * it out on.
 */
export function getVarHex(name: string, under?: string): string {
    const varName = name.startsWith("--") ? name : name.startsWith("paper-") ? `--${name}` : `--paper-${name}`;
    const color = getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || getComputedStyle(document.body).getPropertyValue(varName).trim();
    if (!color) throw new Error(`The color ${varName} isn't set`);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error(`There's no canvas to work out the color ${varName} on`);
    if (under) {
        ctx.fillStyle = under;
        ctx.fillRect(0, 0, 1, 1);
    }
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
