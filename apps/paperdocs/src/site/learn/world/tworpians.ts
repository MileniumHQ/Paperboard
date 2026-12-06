import type { Design, EyeShape } from "./tworpian";

// Pxl's Tworpians, from their 3D models: each one's colours and the
// measurements that differ from the defaults.
export const TWORPIANS = {
    lucas: { body: "#ffd36e", head: "#ffe39c", sides: 8 },
    cam: { body: "#b9d6a2", head: "#d2e7c0", up: 3.15, down: 1.35, headRadius: 0.9, eyes: { size: 0.13 } },
    pxl: { body: "#ff78b4", head: "#ff9fcb", headRadius: 0.8, bow: true },
    ash: { body: "#ffa3a0", head: "#ffc5c1", up: 2.05, down: 1.05, headRadius: 0.96, eyes: { size: 0.155, spacing: 0.38 } },
    kat: { body: "#92d6f5", head: "#b5e5fb", eyes: { size: 0.158, spacing: 0.37 }, hat: "captain" },
} satisfies Record<string, Design>;

/** The 3D model's smug look: Ash's usual face. */
export const SMUG: EyeShape = { upperLid: 0.1, upperTilt: 0.15, lowerLid: -0.7, lowerTilt: 0.25, wide: 1.1, gazeX: 0.22 };
