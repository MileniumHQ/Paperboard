# Shotkit

Screenshots of any screen in Paperboard, in any language and theme, from one
command. Nothing needs signing in, a bot token or a download: each panel
brings made-up data and a stand-in for whatever it would ask the outside
world.

```sh
bun run shot --list                                  # every scene
bun run shot botcreator/overview                     # one scene, light and dark
bun run shot botcreator --locale en,de --theme dark  # a panel's scenes, two languages
bun run shot all --out ~/shots                       # everything
bun run shot botcreator --store                      # retake the panel's store screenshots
bun run shot botcreator --store --locale fr-CA       # the same in French, in store/fr-CA/
bun run stage blocks                                 # a group's stage that stays up, to look around in
```

The paths of the PNGs are printed: `<out>/<locale>/<group>-<scene>-<theme>.png`.
Without `--out` they go in a new folder in the temp dir. A scene that fails
leaves what the page showed as `…-<theme>-failed.png` beside them.

## How it works

`shot` starts a **stage** for each group (a panel's scenes, or the app's)
and language: Paperboard in browser mode with its own throwaway data folder
and home. Every panel in the repo is installed on it as a copy, each service
through its stand-in where it has one, and the group's `prepare` seeds it. A
headless Chrome then opens the stage with:

- the language, as the system's (`LANGUAGE`, `LANG`), the browser's and
  `Accept-Language`, and the time zone (`America/Los_Angeles`)
- a fixed clock (`SHOTKIT_NOW`, by default 2026-12-11 18:30 UTC), which the
  panels' services keep too, so what they write down carries the same time
- light or dark from `prefers-color-scheme`

The stage has its own registry too, which lists the repository's panels as
Origami lists their releases: their manifests' store listings, about text
and screenshots in every language. The Panel Library's scenes show those.

A group's scenes share its stage and run in the order they're written, so
what one scene does (a project opened, a file moved) is there in the next.

Shotkit never translates anything. The app's own words come out in the
language Paperboard picks for that system, as where none was chosen in
Settings, and the made-up data stays as written. Dates and numbers follow
the same language.

Store screenshots come in every language Paperboard is written in: English's
are the ones the manifest names, `store/<n>-<theme>.png`, and another
language's have the same names in `store/<language>/`
(`bun run shot botcreator --store --locale es-419,fr-CA`). The manifest stays
one for all of them.

The scenes get around through `window.paperboardDev`, which development
builds install (`apps/paperboard/src/renderer/src/lib/devNavigation.ts`). You
can call it from a browser console on a stage too:
`paperboardDev.openPanel("dev.paperboard.botcreator")`, `.openSettings("backups")`,
`.home()`, `.home({ raised: true })` for Home's widgets.

The stage is the app in a browser, so what only the desktop app shows
(Settings' Updates and Permissions) has no scene.

## Adding scenes

A panel's scenes are in `panels/<panel>/shots/shots.ts`, the app's in
`apps/paperboard/shots/shots.ts`:

```ts
import { defineShots } from "shotkit/scenes";

export default defineShots({
    panel: "dev.paperboard.example",
    // writes what the panel reads when it starts, in the stage's data folder
    prepare({ dataDir }) { … },
    scenes: {
        overview: {
            about: "What the scene shows",
            async go({ openPanel }) {
                const page = await openPanel();
                await page.clickText("Made-up name");
                await page.click(`[data-value="settings"]`);
            },
        },
    },
});
```

- Find things by selectors, values and icon names, never by the app's own
  words: those change with the language. `clickText` and `waitForText` are for
  made-up data (a bot's name, a file's) and icon names; `clickText(icon, {
  within: "button" })` picks the button when a block or a list shows the same
  icon.
- A page has `click`, `type`, `keys` (into what has the focus, such as a
  terminal), `press`, `scroll`, `waitFor`, `until` (an expression over `doc`,
  for what no selector says) and `evaluate`. The scene's context has
  `openPanel`, `openHome`, `openSettings`, `openLibrary` and `app`, the
  shell's own document (its breadcrumb, around a panel).
- A scene with `frame: "panel"` shows only the panel's page. With `store: n` it is
  the panel's `store/<n>-<theme>.png`. Store screenshots are 1360×1020, and
  `--store` refuses a scene whose `about` isn't the manifest's alt for it.
- A group's scenes share one stage, and each runs once per theme, so a scene
  finds what the ones before it left: a view picked, a console's lines, the
  pointer where the last shot parked it. Set what the shot needs rather than
  counting on the panel's first state.
- The shot is taken once fonts, the pictures in view and animations have
  come to rest, and nothing is `aria-busy`. A page that throws fails the
  scene.

### Made-up data

`prepare({ dataDir })` writes what the panels read when they start, in the
forms Paperboard keeps on disk. `shotkit/seed` writes them:
`writeConfig`, `writePanelFile` (a panel's own files), `writeShared` and
`writeHome` (Home's widgets). `writeBackups` makes real backups of a
folder as it was at each moment, with the daemon's own code, so they can be
looked through and brought back. Other records that name this computer take
its id from `stageComputerId(dataDir)`. A group whose screens show other panels' things
names them in `alongside`, and their `prepare` runs first: Blocks' flows use
Bot Creator's bots and Terminal's saved commands, so it has
`alongside: ["dev.paperboard.botcreator", "dev.paperboard.terminal"]`.

For data that belongs to just one scene, put `prepare` on that scene. It runs
after the group’s `prepare` on a separate stage shared by the scene’s themes.
Use `bun run stage app/settings-computer` to explore one such stage.

### Other computers

A group whose screens show more than one computer lists them in
`computers: [{ name, prepare }]`. Each is a Paperboard server from this
checkout over a folder of its own, with every panel installed, paired with
the stage's computer and named. Its `prepare` writes its data as the group's
does. Drive's sidebar shows three computers this way.

### Stand-ins

What a panel's service would ask the outside world (Discord, a download
server) is answered from made-up data by `panels/<panel>/shots/standIn.ts`.
It re-exports the panel's service and replaces only those edges. Everything
else is the panel's real code. Bot Creator's stand-in is the example:

- its sessions answer from `shots/data.ts`
- `shots/calls.ts` replaces the calls that would reach Discord
- every `bot-token.*` secret reads as set

`shotkit/standIn` has the helpers: `now()`, the stage's moment;
`ago("3d 7h")`, that long before it; `art(file)` for a picture in
`shots/art/`; and `otherComputer()`, the name of the other computer the
stand-in runs on (null on the stage's own).

Pictures in `shots/art/` are our own. Never borrowed art or real people.
