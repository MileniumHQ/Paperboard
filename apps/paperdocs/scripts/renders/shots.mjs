// Every rendered image on the landing (the cover's city and the computers' table),
// drawn by scripts/render-models.mjs.
// width × height is the studio frame; the PNG is trimmed to the model and its
// shadow, and must stay at least minWidth wide: the largest WebP copy the page
// asks for (WIDE_WIDTHS in src/site/landing/images.ts). yaw turns the camera around the model
// (positive looks from its right), pitch raises it. light replaces the studio's
// blue sky with the shot's own: the sky and ground tints, their strength
// (ambient), the key light's colour and strength, and its shadow's normalBias.
// What a computer types to install and open Paperboard (packages/npx).
const NPX = { title: "Terminal", lines: ["$ npx @mileniumhq/paperboard"] };

export const SHOTS = [
    {
        // the landing cover's square city, seen from a corner under a sunset sky
        name: "city",
        minWidth: 3200,
        width: 4800,
        height: 3300,
        yaw: 45,
        pitch: 30,
        fov: 22,
        margin: 0.02,
        // the city floats: no ground under it to catch a shadow
        shadow: 0,
        light: { sky: 0xffe4d6, ground: 0x6a3d7a, ambient: 1.3, sun: 0xfff1e0, key: 2.0, normalBias: 0.15 },
        items: [
            {
                model: "city",
                city: {
                    // (column, row) toward the camera's right is +column, nearer is +column and +row
                    towers: [
                        { at: [0, 2, 1, 1], icon: "terminal", height: 9.4, face: "front" },
                        { at: [1, 4, 1, 0], icon: "drive", height: 7.6, face: "side" },
                        { at: [2, 2, 1, 1], icon: "game-server", height: 11.0, face: "front" },
                        { at: [2, 0, 1, 1], icon: "bot-creator", height: 9.6, face: "side" },
                        { at: [4, 1, 0, 1], icon: "blocks", height: 7.4, face: "front" },
                    ],
                },
            },
        ],
    },
    {
        // the computers section: every model on one oak surface wider than
        // the picture (backdrop: left out of the framing, so it runs off both
        // sides); the desktop, far left, shows the launcher up close, and
        // the others the command that installs Paperboard
        name: "desk",
        minWidth: 3200,
        width: 4000,
        height: 2200,
        yaw: 0,
        pitch: 20,
        fov: 24,
        margin: 0.02,
        // the surface catches the shadows; nothing floats under it
        shadow: 0,
        items: [
            { model: "surface", backdrop: true, surface: { width: 80, depth: 13 } },
            {
                model: "battlestation",
                x: -7.4,
                z: -1.6,
                screen: { src: "/public/screens/launcher.png", crop: [0.22, 0.06, 0.56] },
            },
            { model: "all-in-one", x: 1.2, z: -1.6, rotY: -0.05, scale: 0.85, screen: { terminal: NPX } },
            { model: "laptop", x: 7.6, z: 0.6, rotY: -0.4, scale: 0.85, screen: { terminal: NPX } },
            { model: "mini-pc", x: -1.8, z: 2.8, rotY: 0.25, scale: 0.6 },
            { model: "dev-board", x: 4.0, z: 3.2, rotY: -0.3, scale: 0.42 },
        ],
    },
];
