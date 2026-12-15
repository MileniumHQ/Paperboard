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

const picker = (type: "color" | "symbol", value: string, about: string, ready: string, search?: string): Scene => ({
    about,
    size: { width: 1120, height: 1200 },
    async go({ app }) {
        await app.evaluate(`import("/src/pickerShot.tsx").then((shot) => shot.openPickerField("Aurora", "${type}", ${JSON.stringify(value)}))`);
        await app.click('button[role="combobox"][aria-haspopup="dialog"]');
        await app.waitFor(ready);
        if (search) {
            await app.click('input[type="search"]');
            await app.keys(search);
            await app.waitFor(ready);
        }
        // The picker focuses its field after placement. Leave no blinking caret in the shot.
        await app.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
        await app.evaluate(`doc.activeElement.blur()`);
    },
});

const account = (section: string, ready: string): Scene => ({
    about: `Paperboard Cloud, ${section}`,
    async go({ app }) {
        await app.evaluate(`import("/src/accountShot.tsx").then((shot) => shot.openAccountShot("${section}"))`);
        if (section === "signin") await app.clickText("passkey", { within: "button" });
        await app.waitForText(ready);
    },
});

const selected = '[role="option"][aria-selected="true"]';

export default defineShots({
    scenes: {
        "cloud-signin": account("signin", "B5EN-KJ79"),
        "cloud-computers": account("computers", "Studio"),
        "cloud-endorse": account("endorse", "Studio"),
        "cloud-apps": account("apps", "Assistant"),
        "cloud-billing": account("billing", "receipt"),
        "cloud-passkeys": account("passkeys", "Mac"),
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
        "picker-color": picker("color", "#7854e6cc", "Choosing a color and its opacity", '[role="slider"]'),
        "picker-icon": picker("symbol", "laptop_mac", "Searching for a laptop icon", selected, "laptop"),
        "picker-emoji": picker("symbol", "emoji:😎", "Choosing an emoji", selected),
        "picker-monogram": picker("symbol", "monogram:AU", "Previewing a monogram", 'input[type="text"][aria-describedby]'),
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
