// The app's own screens: Home and Settings. See packages/shotkit/README.md.
// Settings' Updates and Permissions are the desktop app's alone, and the
// stage is the app in a browser, so they have no scene.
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
        "settings-backups": settings("backups", "Settings, Backups"),
        "settings-endpoints": settings("endpoints", "Settings, Endpoints"),
        "settings-help": settings("help", "Settings, Help"),
    },
});
