// Every rendered image on the landing (the cover's city and the computers' surface),
// drawn by scripts/render-models.mjs.
// width × height is the studio frame; the PNG is trimmed to the model and its
// shadow, and must stay at least minWidth wide: the largest WebP copy the page
// asks for (WIDE_WIDTHS in src/site/landing/images.ts). yaw turns the camera around the model
// (positive looks from its right), pitch raises it. light replaces the studio's
// blue sky with the shot's own: the sky and ground tints, their strength
// (ambient), the key light's colour and strength, and its shadow's normalBias.
// wires cable one item (from) into another's next free port (to), along the
// surface through via ([x, z] points) to keep clear of the models between,
// plugging into from where a line toward aim ([x, z]) meets it.

// What packages/npx prints: opening the installed app, and a first run on a
// Mac that installs it.
const OPEN = { title: "Terminal", lines: ["$ npx @mileniumhq/paperboard", "Opening Paperboard..."] };
const INSTALL = {
    title: "Terminal",
    columns: 34,
    lines: [
        "$ npx @mileniumhq/paperboard",
        "Paperboard isn't installed on this computer. Install it now? [Y/n] y",
        "Downloading Paperboard (paperboard-macos-arm64.zip)...",
        "Paperboard is installed in /Applications. Open it from Launchpad or Spotlight.",
        "Opening Paperboard...",
    ],
};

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
        // sides), all cabled into one switch; the desktop, far left, shows
        // the launcher up close, the all-in-one installs Paperboard with npx
        // and the laptop opens it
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
                screen: { src: "/public/screens/launcher.png", fit: [0.24, 0.045, 0.76, 0.69] },
            },
            { model: "all-in-one", x: 1.2, z: -1.6, rotY: -0.05, scale: 0.85, screen: { terminal: INSTALL } },
            { model: "laptop", x: 7.6, z: 0.6, rotY: -0.4, scale: 0.85, screen: { terminal: OPEN } },
            { model: "mini-pc", x: -1.8, z: 2.8, rotY: 0.25, scale: 0.6 },
            { model: "dev-board", x: 4.0, z: 3.2, rotY: -0.3, scale: 0.42 },
            { model: "switch", x: -4.8, z: 2.6, rotY: 0.5 },
        ],
        // every computer cabled into the switch (item 6)
        wires: [
            { from: 1, to: 6, via: [[-5.8, 1.0]], aim: [-8.4, -1.6] },
            { from: 2, to: 6, via: [[-0.9, -0.4]], aim: [1.2, -2.0] },
            { from: 4, to: 6 },
            { from: 5, to: 6 },
            { from: 3, to: 6, via: [[4.4, -0.2], [-0.8, 0.6]] },
        ],
    },
];
