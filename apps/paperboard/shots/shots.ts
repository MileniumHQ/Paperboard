// The app's own screens: Home, Settings and the Panel Library. See packages/shotkit/README.md.
// Settings' Updates and Permissions are the desktop app's alone, and the
// stage is the app in a browser, so they have no scene.
import * as fs from "node:fs";
import * as path from "node:path";
import { defineShots, type Scene } from "shotkit/scenes";

const settings = (section: string, about: string): Scene => ({
    about,
    async go({ openSettings }) {
        await openSettings(section);
    },
});

export default defineShots({
    scenes: {
        home: { about: "Home: the panels on This Computer and its widgets" },
        "settings-general": settings("general", "Settings, General"),
        "settings-appearance": settings("appearance", "Settings, Appearance"),
        "settings-computers": settings("computers", "Settings, Computers"),
        "settings-computer": {
            about: "Settings, This Computer's page, with an icon chosen for it",
            // This Computer with an icon chosen for it, as its daemon keeps one before it pairs
            prepare({ dataDir }) {
                fs.writeFileSync(path.join(dataDir, "local", "peers.json"), JSON.stringify({ customIcon: "emoji:🦊" }));
            },
            async go({ openSettings }) {
                await openSettings("computers", "local");
            },
        },
        "settings-backups": settings("backups", "Settings, Backups"),
        "settings-endpoints": settings("endpoints", "Settings, Endpoints"),
        "settings-help": settings("help", "Settings, Help"),
        // an installed panel's own listing: the stage reaches no registry
        "library-listing": {
            about: "The Panel Library, on Game Server's page",
            async go({ openLibrary }) {
                await openLibrary("dev.paperboard.gameserver");
            },
        },
    },
});
