// Every rendered image on the landing (the cover's city and the devices),
// drawn by scripts/render-models.mjs.
// width × height is the studio frame; the PNG is trimmed to the model and its
// shadow, and must stay at least minWidth wide: the largest WebP copy the page
// asks for (RENDER_WIDTHS, WIDE_WIDTHS and DEVICE_WIDTHS in src/site/landing/images.ts). yaw turns the camera around the model
// (positive looks from its right), pitch raises it. light replaces the studio's
// blue sky with the shot's own: the sky and ground tints, their strength
// (ambient), the key light's colour and strength, and its shadow's normalBias.
export const SHOTS = [
    {
        // the landing cover's city, under a sunset sky; the icons face the camera
        name: "city",
        minWidth: 2880,
        width: 4200,
        height: 1900,
        yaw: 0,
        pitch: 24,
        fov: 24,
        margin: 0.02,
        shadow: 0.22,
        light: { sky: 0xffe0d2, ground: 0x51306a, ambient: 1.25, sun: 0xfff0dc, key: 2.1, normalBias: 0.2 },
        items: [
            {
                model: "city",
                city: {
                    iconYaw: 0,
                    park: 3,
                    towers: [
                        { block: 1, icon: "terminal", height: 8.6, color: 0x4c4f9e },
                        { block: 2, icon: "drive", height: 10.4, color: 0x6f6fd0, shift: -0.6 },
                        { block: 4, icon: "game-server", height: 12.6, color: 0x3f3a7c },
                        { block: 5, icon: "bot-creator", height: 10.8, color: 0xd8668a, shift: 0.8 },
                        { block: 6, icon: "blocks", height: 9.0, color: 0x3f8f9a },
                    ],
                },
            },
        ],
    },
    {
        name: "laptop",
        minWidth: 960,
        width: 2000,
        height: 1700,
        yaw: 22,
        pitch: 16,
        items: [{ model: "laptop", screen: "/public/screens/agents-5.png" }],
    },
    {
        name: "mini-pc",
        minWidth: 960,
        width: 2000,
        height: 1700,
        yaw: -22,
        pitch: 16,
        items: [{ model: "mini-pc" }],
    },
    {
        name: "dev-board",
        minWidth: 960,
        width: 2000,
        height: 1700,
        yaw: -22,
        pitch: 16,
        items: [{ model: "dev-board" }],
    },
    {
        name: "desktop",
        minWidth: 960,
        width: 2000,
        height: 1700,
        yaw: 22,
        pitch: 12,
        items: [{ model: "battlestation", screen: "/public/screens/gameserver-servers.png" }],
    },
];
