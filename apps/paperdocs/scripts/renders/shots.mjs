// Every rendered image on the landing (the cover's city and the computers' table),
// drawn by scripts/render-models.mjs.
// width × height is the studio frame; the PNG is trimmed to the model and its
// shadow, and must stay at least minWidth wide: the largest WebP copy the page
// asks for (WIDE_WIDTHS in src/site/landing/images.ts). yaw turns the camera around the model
// (positive looks from its right), pitch raises it. light replaces the studio's
// blue sky with the shot's own: the sky and ground tints, their strength
// (ambient), the key light's colour and strength, and its shadow's normalBias.
export const SHOTS = [
    {
        // the landing cover's square city, seen from a corner under a sunset sky
        name: "city",
        minWidth: 2240,
        width: 4400,
        height: 3000,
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
        // the computers section: every model on an oak table, linked by one
        // airwave (wave: the items it runs through, in order); the desktop
        // shows Home up close, the others a command line
        name: "desk",
        minWidth: 2240,
        width: 3800,
        height: 2600,
        yaw: 14,
        pitch: 22,
        fov: 24,
        margin: 0.03,
        wave: [2, 4, 5, 1, 3],
        // (the airwave runs over the tallest thing on the table)
        items: [
            { model: "table", table: { width: 21, depth: 10.5, height: 3.2 } },
            {
                model: "battlestation",
                y: 3.2,
                x: 0.4,
                z: -2.0,
                // the wave meets the monitor, not the tower beside it
                waveAt: [2.7, 4.1, 0],
                screen: { src: "/public/screens/home-widgets.png", crop: [0.07, 0.11, 0.5] },
            },
            {
                model: "all-in-one",
                y: 3.2,
                x: -7.0,
                z: -1.4,
                rotY: 0.35,
                scale: 0.85,
                screen: {
                    terminal: {
                        title: "Minecraft server",
                        lines: [
                            "Starting Minecraft 1.21.4",
                            "Preparing level \"world\"",
                            "Done (3.2s)!",
                            "kat joined the game",
                            "cam joined the game",
                        ],
                    },
                },
            },
            {
                model: "laptop",
                y: 3.2,
                x: 6.9,
                z: 0.9,
                rotY: -0.45,
                scale: 0.85,
                screen: {
                    terminal: {
                        title: "Terminal",
                        lines: [
                            "$ zip -r backup.zip world",
                            "✓ backup.zip  48 MB",
                            "$ ls backups",
                            "dec-04.zip  dec-05.zip",
                        ],
                    },
                },
            },
            { model: "mini-pc", y: 3.2, x: -2.6, z: 2.9, rotY: 0.25, scale: 0.6 },
            { model: "dev-board", y: 3.2, x: 0.9, z: 3.3, rotY: -0.3, scale: 0.42 },
        ],
    },
];
