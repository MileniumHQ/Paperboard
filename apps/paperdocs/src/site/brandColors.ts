import colorsCss from "@mileniumhq/paperui/colors.css?raw";

export interface BrandColor {
    name: string;
    hex: string;
    use: string;
}

type Theme = "light" | "dark";

// The brand page shows PaperUI's own colors for each theme, read from the
// forced-theme blocks in colors.css at build time so a palette change can't
// leave the page showing old values.
function themeTokens(theme: Theme): Map<string, string> {
    const selector = `[data-theme="${theme}"] {`;
    const start = colorsCss.indexOf(selector);
    if (start < 0) throw new Error(`brand colors: colors.css has no ${selector} block`);
    const block = colorsCss.slice(start, colorsCss.indexOf("}", start));
    return new Map([...block.matchAll(/--paper-([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2].toUpperCase()]));
}

const ROLES: Array<{ token: string; name: string; use: Record<Theme, string> }> = [
    {
        token: "primary",
        name: "Primary blue",
        use: { light: "Buttons, links, and selection.", dark: "Buttons, links, and selection." },
    },
    {
        token: "primary-deep",
        name: "Primary deep",
        use: { light: "Edges under blue controls, and blue text.", dark: "Edges under blue controls." },
    },
    {
        token: "text",
        name: "Text",
        use: { light: "Body text and the light logo's lettering.", dark: "Body text." },
    },
    {
        token: "surface-app",
        name: "Background",
        use: { light: "Behind everything.", dark: "Behind everything." },
    },
];

// Deep shades aren't written in colors.css: derived.css mixes the role toward
// black by --paper-deep-amount in sRGB, and this does the same sum.
function deepAmount(): number {
    const match = /--paper-deep-amount:\s*([\d.]+)%/.exec(colorsCss);
    if (!match) throw new Error("brand colors: colors.css sets no --paper-deep-amount");
    return Number(match[1]) / 100;
}

function deepen(hex: string, amount: number): string {
    const channels = [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - amount)));
    return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function brandColors(theme: Theme): BrandColor[] {
    const tokens = themeTokens(theme);
    const amount = deepAmount();
    for (const [token, hex] of [...tokens]) tokens.set(`${token}-deep`, deepen(hex, amount));
    return ROLES.map((role) => {
        const hex = tokens.get(role.token);
        if (!hex) throw new Error(`brand colors: colors.css sets no --paper-${role.token} for ${theme}`);
        return { name: role.name, hex, use: role.use[theme] };
    });
}

export const LIGHT_COLORS = brandColors("light");
export const DARK_COLORS = brandColors("dark");
