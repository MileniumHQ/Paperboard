// Every rendered image on the landing (the cover's city and the computers' surface),
// drawn by scripts/render-models.mjs.
// width × height is the studio frame; the PNG is trimmed to the model and its
// shadow, and must stay at least minWidth wide: the largest WebP copy the page
// asks for (WIDE_WIDTHS in src/site/landing/images.ts). yaw turns the camera around the model
// (positive looks from its right), pitch raises it. light replaces the studio's
// blue sky with the shot's own: the sky and ground tints, their strength
// (ambient), the key light's colour and strength, and its shadow's normalBias.
// cables are power cables: plugged into an item where a line at y above the
// surface, coming from side ([x, z], the back by default) toward aim ([x, z]),
// meets it, then along the surface through via ([x, z] points) and off its
// back edge.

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
        // sides), each plugged in at the back; the desktop, far left, shows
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
        ],
        cables: [
            // the tower's power supply, low at its back
            { item: 1, aim: [-9.8, -1.6], y: 0.6 },
            // into the back of the monitor's stand
            { item: 1, aim: [-5.1, -1.75], y: 0.6 },
            { item: 2 },
            { item: 4, via: [[-2.2, -1.0], [-2.4, -5.0]] },
            // the Pi's USB-C power port, on its side
            { item: 5, aim: [3.31, 3.14], side: [-0.955, -0.296], y: 0.085, via: [[3.3, 1.6], [4.2, -0.6], [4.5, -5.0]] },
        ],
    },
];
