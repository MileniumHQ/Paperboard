Panel learn pages
================

Add a `LearnPanel` entry to `panels.ts` to create a page, its navigation links,
related-panel links, and sitemap entry. Use the panel's `store/about.md` as the
source for capability claims. `summary` is the short navigation description;
`description` introduces the page.

A page is one of two kinds. A `FeaturesPanel` opens on its headline and hero
screenshot, lists its `features`, and closes on the download, any
prerequisites in `note`, and links to the other panels. A `StoryPanel` tells
its panel as a story instead, with an `intro`, `chapters`, `integrations` and
a `finale`, all four.

Use a `--paper-panel-*` identity token from PaperUI's `styles/colors.css` for
`accent`. The page derives its background, buttons, and highlights from the
single `--paper-site-accent` token, also used by the main landing page.

A story opens on one screen of its own instead of the headline and hero
screenshot: its `glyph`, the symbol of its icon without the
tiles, enlarged and printed like the lettering (PaperUI's `MarketingGlyph`),
between the two `words` of its name, over the `subtitle` and the download.
`bun run glyphs` crops each listed icon's `layer-3` from `branding/icons` into
`glyphs/`; the build fails while one no longer matches its icon. The words flank the icon on a screen
wider than tall and sit above and below it on a taller one. `headline`,
`description` and `image` still describe the panel on the main landing.

After its intro, a page scrolls through its `chapters`: one `world` beside
their `steps`. Each step's copy (a title, a paragraph and a 4:3 screenshot)
scrolls past on the left while the world holds still on the right; on a phone the world holds at the foot of the screen
and the copy passes over it on the topbar's glass. The world grows with the
steps, a stage each, and turns as they scroll past. A long title can name its
`lines` so it wraps at the size of the others.

The worlds live in `world/`: what stands on each (`worlds.ts`), built from
their models' own numbers (the Tworpians in `tworpian.ts`, scenery of cubes in
`props.ts`) into triangles (`mesh.ts`) that WebGL 1 draws, with no extensions,
on every engine (`renderer.ts`). `page.ts` (`dist/js/learn-world.js`) draws a
frame only when something moves: the build as the world comes on screen, a
stage's pieces popping in, the turn on scroll. Under reduced motion it stands
finished and still. Without scripts or WebGL each chapter shows its own still
of the world, and the finale its wide one: `bun run worlds` draws them
(`stills.ts`) into `public/renders/world-*.png`, and the build fails while one
no longer matches its world.

A panel that stands for several others, like Blocks, can list their colours in
`blend`. The background becomes one soft pool per colour, any number of them,
in list order from the top of the page down; the accent still colours the
buttons and highlights.

Screenshots are the panels' own store screenshots. `bun run screens` copies
each featured panel's dark store screenshots, in store order, from
`panels/<id>/store` to `public/screens/<name>-<n>.png` (1360 × 1020) and removes
copies the store no longer has; run it after a panel's store screenshots
change. The hero and device renders take theirs from `scripts/renders/shots.mjs`
(`bun run renders`). Give every feature a useful alt; the store's alt text is
the place to start.

`LearnPage`, `MarketingChrome`, `DownloadCta`, and `Screenshot` are shared Solid
components. The SSR build produces static pages; sections reveal with a
scroll-driven CSS animation (`learn.css`), so no script ever hides content.
Content is visible without JavaScript, under reduced motion, and in browsers
without scroll-driven animations. Landing-only scroll choreography
is not loaded on learn pages.

Run `bun run gate paperdocs paperui` and `bun run test:browser` in this app.
Set `CHROME_PATH` to your Chrome binary to test in Chrome; otherwise install
Playwright Chromium with `bunx playwright install chromium`. The browser check
serves built static artifacts on an ephemeral loopback port and tears everything down.
`bun run dev -- --port 4320` in `apps/paperdocs` starts the local Worker preview.

Every published picture has its own filename and
contents; the content test rejects reused files and identical image bytes.
