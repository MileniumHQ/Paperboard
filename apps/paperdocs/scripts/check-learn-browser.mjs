import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDownloads, checkLinuxDownload } from './check-download-browser.mjs';
import { checkBlog } from './check-blog-browser.mjs';
import { checkTopbarWordmark } from './check-topbar-browser.mjs';

// Perceived brightness of an "rgb(...)"/"color(srgb ...)" string, so a test can
// assert one layer actually sits darker than the field it rests on.
function luminance(color) {
    const values = color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const [r, g, b] = color.startsWith("color(")
        ? values.map((value) => value * 255)
        : values;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Check the distributed static documents, not a Vite SPA fallback. The Worker
// routing has its own tests; this loopback server owns and tears down its sockets.
const dist = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
const mime = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
};
const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const target = resolve(dist, `.${path.endsWith("/") ? `${path}index.html` : path}`);
    if (!target.startsWith(`${dist}${sep}`)) {
        res.writeHead(403).end();
        return;
    }
    try {
        const data = await readFile(target);
        res.writeHead(200, {
            "Content-Type": mime[extname(target)] || "application/octet-stream",
        }).end(data);
    } catch (error) {
        if (error.code === "ENOENT") res.writeHead(404).end();
        else {
            console.error(error);
            res.writeHead(500).end();
        }
    }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
    browser = await chromium.launch({
        ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
        headless: true,
        // WebGL, in software where there is no GPU, for the learn pages' worlds
        args: ["--force-color-profile=srgb", "--enable-unsafe-swiftshader"],
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
    const failures = [];
    page.on("pageerror", (error) => failures.push(error.message));
    page.on("response", (response) => {
        if (response.status() >= 400 && !response.url().endsWith("/favicon.ico"))
            failures.push(`${response.status()} ${response.url()}`);
    });
    // each learn page's feature count, as src/site/learn/panels.ts lists them
    // (a story page has none, and no outro)
    const FEATURES = { "game-server": 0, "bot-creator": 4, agents: 6, blocks: 4, drive: 5 };
    // the learn pages that tell a story (StoryPanel): they open on an intro
    const INTROS = ["game-server"];
    // and close on a finale
    const FINALES = ["game-server"];
    const logoColors = new Set();
    const buttonShadows = new Set();
    for (const slug of ["blocks", "game-server", "bot-creator", "agents", "drive"]) {
        assert.equal((await page.goto(`${origin}/${slug}/`)).status(), 200);
        assert.equal(await page.locator("h1").count(), 1);
        assert.equal(await page.locator('link[rel="icon"]').getAttribute('href'), '/paperboard.png');
        assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), `https://paperboard.dev/${slug}/`);
        assert.equal(await page.locator('meta[name="twitter:description"]').getAttribute('content'), await page.locator('meta[name="description"]').getAttribute('content'));
        assert.equal(await page.locator('.site-topbar__item-text').first().evaluate(element => getComputedStyle(element).textAlign), 'left');
        assert.equal(await page.locator(".learn-kicker, .learn-eyebrow").count(), 0);
        assert.equal(await page.locator("h1.marketing-heading, h1.learn-lockup, .learn-feature h2.marketing-heading, .learn-outro h2.marketing-heading, .learn-finale h2.marketing-heading").count(), FEATURES[slug] + 2, "a headline, one per feature, and the outro or finale");
        assert.ok(!(await page.locator("main").innerText()).includes("—"));
        if (!FINALES.includes(slug)) {
            assert.ok(await page.locator(".learn-outro h2").evaluate(element => element.classList.contains("marketing-heading")));
            assert.equal(await page.locator(".learn-outro h2 .marketing-heading-label").innerText(), `Get ${{ agents: "Agent", "bot-creator": "Bot Creator", blocks: "Blocks", drive: "Drive" }[slug]}`);
        }
        assert.ok(await page.locator(".learn-feature-copy").evaluateAll(elements => elements.every(element => getComputedStyle(element).textAlign === "center")));
        assert.ok(await page.locator(".site-topbar__trigger, .site-topbar__link").evaluateAll(elements => elements.every(element => {
            const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d"); ctx.fillStyle = getComputedStyle(element).color; ctx.fillRect(0, 0, 1, 1);
            const rgb = ctx.getImageData(0, 0, 1, 1).data;
            return Math.min(rgb[0], rgb[1], rgb[2]) > 180;
        })), "Topbar links need light ink on the smoked glass bar");
        assert.ok(await page.locator(".site-topbar__item-text strong").evaluateAll(elements => elements.every(element => {
            const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d"); ctx.fillStyle = getComputedStyle(element).color; ctx.fillRect(0, 0, 1, 1);
            const rgb = ctx.getImageData(0, 0, 1, 1).data;
            return Math.min(rgb[0], rgb[1], rgb[2]) > 180;
        })), "Dropdown items need light ink on the smoked glass menu");
        assert.ok(
            luminance(await page.locator(".site-topbar__dropdown").first().evaluate(element => getComputedStyle(element).backgroundColor)) < 40,
            "The dropdown must be the same smoked glass as the bar, not a white card",
        );
        assert.deepEqual(
            await page.locator(".site-topbar__bar").evaluate(element => [getComputedStyle(element).backdropFilter, getComputedStyle(element, "::before").backdropFilter.includes("blur"), getComputedStyle(element.querySelector(".site-topbar__dropdown")).backdropFilter.includes("blur")]),
            ["none", true, true],
            "The bar's glass must sit on its ::before layer: a backdrop-filter on the bar itself makes it the dropdowns' backdrop root, so they could not blur the page",
        );
        // A page with an intro opens on its icon between its name's words;
        // every other page leans its hero screenshot back.
        if (INTROS.includes(slug)) {
            assert.equal(await page.locator(".learn-hero-shot").count(), 0, `${slug} opens on its intro, not a screenshot`);
        } else {
            const heroTilt = await page.locator(".learn-hero-shot").evaluate(element => new DOMMatrix(getComputedStyle(element).transform));
            assert.ok(
                heroTilt.m11 === 1 && heroTilt.m12 === 0 && heroTilt.m13 === 0 && heroTilt.m23 > 0.05,
                "The hero screenshot only leans back",
            );
            assert.equal(await page.locator(".learn-hero-shot").evaluate(element => getComputedStyle(element, "::before").transform), "matrix(1, 0, 0, 1, 14, 16)");
        }
        const featureTilt = await page.locator(".learn-feature-shot").evaluateAll(elements => elements.map(element => new DOMMatrix(getComputedStyle(element).transform)));
        assert.ok(
            featureTilt.every((matrix, index) => matrix.m12 === 0 && matrix.m21 === 0 && matrix.m23 === 0 && (index % 2 ? matrix.m13 > 0.05 : matrix.m13 < -0.05)),
            "Feature screenshots turn on their vertical axis only, toward their copy, with no lean or skew",
        );
        assert.equal(
            await page.locator(".site-topbar__download .download-label").innerText(),
            "Download",
        );
        await page.waitForFunction(() =>
            document
                .querySelector(".site-topbar__name marketing-text")?.shadowRoot?.querySelector("text.face"),
        );
        logoColors.add(
            await page
                .locator(".site-topbar__name marketing-text")
                .evaluate((element) =>
                    getComputedStyle(
                        element.shadowRoot.querySelector("text.face"),
                    ).fill,
                ),
        );
        const wordmarkAccent = await page
            .locator(".site-topbar__name")
            .evaluate((element) => {
                const probe = document.createElement("span");
                element.append(probe);
                const colorOf = (value) => {
                    probe.style.color = value;
                    return getComputedStyle(probe).color;
                };
                const colors = { accent: colorOf("var(--marketing-accent)"), primary: colorOf("var(--paper-primary)") };
                probe.remove();
                return colors;
            });
        assert.equal(
            wordmarkAccent.accent,
            wordmarkAccent.primary,
            "Wordmark must pin its accent to the landing blue instead of inheriting the panel accent",
        );
        await page.waitForFunction(() =>
            document
                .querySelector(".download-cta a[data-download-button]"),
        );
        buttonShadows.add(
            await page
                .locator(".download-cta a[data-download-button]")
                .first()
                .evaluate((element) => getComputedStyle(element).boxShadow),
        );
        const backLayer = await page
            .locator(".download-cta a[data-download-button]")
            .first()
            // the raised edge is the button wrapper's ::before
            .evaluate((element) => getComputedStyle(element.parentElement, "::before").backgroundColor);
        const pageField = await page.evaluate(() => {
            const field = document.querySelector(".learn-page");
            const probe = document.createElement("div");
            probe.style.background =
                "color-mix(in srgb, var(--paper-site-accent) 25%, var(--paper-marketing-ink))";
            field.appendChild(probe);
            const color = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return color;
        });
        assert.ok(
            luminance(backLayer) < luminance(pageField),
            `The button back layer on ${slug} must sit darker than the page field`,
        );
        // Mobile browsers paint the document canvas while their toolbars move.
        // It must be the panel field's deepest stop, never the landing blue.
        const canvas = await page.evaluate(() => {
            const probe = document.createElement("div");
            probe.style.background =
                "color-mix(in srgb, var(--paper-site-accent) 10%, var(--paper-marketing-ink))";
            document.querySelector(".learn-page").appendChild(probe);
            const field = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { field, html: getComputedStyle(document.documentElement).backgroundColor };
        });
        assert.equal(canvas.html, canvas.field, `The document canvas on ${slug} must match its page field`);
        // Blocks stands for every panel: its field blends their colours, one
        // pool each, while its buttons keep the landing blue.
        const field = await page.locator(".learn-page").evaluate((element) => {
            const style = getComputedStyle(element);
            return {
                blended: element.hasAttribute("data-blend"),
                pools: new Set(style.backgroundImage.match(/radial-gradient\([^()]*(?:\([^()]*\)[^()]*)*\)/g)?.map((pool) => pool.match(/(?:oklab|color)\([^)]*\)/)?.[0])).size,
                accent: style.getPropertyValue("--paper-site-accent").trim(),
                primary: style.getPropertyValue("--paper-primary").trim(),
            };
        });
        assert.equal(field.blended, slug === "blocks", `Only Blocks blends several panel colours (${slug})`);
        if (slug === "blocks") {
            assert.equal(field.pools, 5, "The Blocks field must show a distinct pool for each of its five panel colours");
            assert.equal(field.accent, field.primary, "Blocks keeps the landing blue for its buttons");
        }
        assert.equal(await page.locator(".learn-feature").count(), FEATURES[slug]);
        // Reveals are scroll-driven CSS: the hero is shown on arrival, a
        // section below the fold waits for the reader to scroll to it.
        assert.equal(await page.locator(".learn-hero").evaluate(element => getComputedStyle(element).opacity), "1");
        if (FINALES.includes(slug)) await page.locator(".learn-supported").scrollIntoViewIfNeeded();
        else {
            assert.notEqual(await page.locator(".learn-outro").evaluate(element => getComputedStyle(element).opacity), "1");
            await page.locator(".learn-feature").first().scrollIntoViewIfNeeded();
            await page.waitForFunction(
                () => getComputedStyle(document.querySelector(".learn-feature")).opacity === "1",
            );
            await page.locator(".learn-outro").scrollIntoViewIfNeeded();
        }
        // Wait for every image the next check reads, including the outro's
        // lazy related-panel icons, which can still be in flight here, and
        // lazy ones the scroll above skipped past (a page's chapters). A
        // hidden lazy image never loads (a live world's stills), and needn't.
        await page.locator("main img").evaluateAll((images) =>
            Promise.all(
                images
                    .filter((image) => image.checkVisibility())
                    .map((image) => {
                        image.loading = "eager";
                        return image.decode();
                    }),
            ),
        );
        assert.deepEqual(
            await page
                .locator("main img")
                .evaluateAll((images) =>
                    images
                        .filter((image) => image.checkVisibility() && (!image.complete || !image.naturalWidth))
                        .map((image) => image.src),
                ),
            [],
        );
        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
        );
        assert.equal(await page.locator('script[src="/js/card-scroll.js"]').count(), 0);
        console.log(
            `verified desktop ${slug}: static content, loaded images, scrolling, and reveals`,
        );
    }
    assert.equal(
        logoColors.size,
        1,
        "The Paperboard wordmark must render the same texture color on every panel page",
    );
    assert.equal(
        [...logoColors][0],
        "rgb(255, 255, 255)",
        "The wordmark must use the white header glyph texture, not a recolored fill",
    );
    assert.equal(buttonShadows.size, Object.keys(FEATURES).length, "Download button shadows must follow each panel accent");
    await page.goto(`${origin}/`);
    await page.waitForFunction(() =>
        document
            .querySelector(".site-topbar__name marketing-text")?.shadowRoot?.querySelector("text.face"),
    );
    assert.equal(
        await page
            .locator(".site-topbar__name marketing-text")
            .evaluate((element) =>
                getComputedStyle(
                    element.shadowRoot.querySelector("text.face"),
                ).fill,
            ),
        [...logoColors][0],
        "The landing wordmark must use the same blue as every panel page",
    );
    assert.equal(await page.locator('.chart-section, script[src="/js/bar-chart.js"]').count(), 0);
    // The landing is static: its city and computers are pre-rendered,
    // no WebGL, so every browser and screen gets the same page.
    assert.equal(await page.locator("h1").count(), 1);
    assert.equal(await page.locator("canvas").count(), 0, "The landing must not draw with WebGL");
    assert.deepEqual(
        await page.locator(".landing h2 .marketing-heading-label").allTextContents(),
        ["A panel for every job.", "Connect your computers together", "All this and more."],
        "After the cover, the landing shows its panels, connects your computers, and closes on its icons",
    );
    // The panels' cards: one for each panel with a page, Agent left out,
    // each leading to its page.
    assert.deepEqual(
        await page.locator(".panel-card a").evaluateAll(links => links.map(link => new URL(link.href).pathname)),
        ["/game-server/", "/bot-creator/", "/blocks/"],
        "The landing's panel cards lead to Game Server, Bot Creator and Blocks",
    );
    assert.ok(!(await page.locator("main").innerText()).toLowerCase().includes("all-in-one"), "The landing must not call Paperboard an all-in-one toolkit");
    // Scroll the whole page so every lazy image loads, then prove each one
    // decoded, and that nothing fetched a model or the 3D engine.
    // An image picks its source (currentSrc) once it starts loading, so
    // each stop waits until every image on screen has started.
    for (let y = 0; y < await page.evaluate(() => document.documentElement.scrollHeight); y += 600) {
        await page.evaluate(top => scrollTo(0, top), y);
        await page.waitForFunction(() => [...document.querySelectorAll("main img")].every(image => {
            const box = image.getBoundingClientRect();
            return box.bottom < 0 || box.top > innerHeight || image.currentSrc !== "";
        }));
    }
    await page.locator("main img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
    assert.deepEqual(
        await page.locator("main img").evaluateAll(images => images.filter(image => !image.complete || !image.naturalWidth).map(image => image.src)),
        [],
    );
    assert.deepEqual(
        await page.evaluate(() => performance.getEntriesByType("resource").map(entry => entry.name).filter(name => /\/models\/|\/js\/vendor\/|three|\.glb/.test(name))),
        [],
        "The landing must not download models or Three.js",
    );
    // The user owns the scroll: a wheel tick moves the page by its own delta.
    await page.evaluate(() => scrollTo(0, 0));
    await page.mouse.move(720, 450);
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(() => scrollY === 100);
    console.log("verified the static landing: its sections, loaded art, no 3D engine, and native scrolling");

    // Every screen shape: nothing runs off the side, the cover heading keeps
    // one type size, the city stands under the copy with its towers above
    // the fold, and the computers' table fits the screen under its copy.
    for (const [width, height] of [[2560, 1080], [1440, 900], [1280, 720], [1024, 768], [820, 1180], [844, 390], [390, 844], [360, 640], [320, 568]]) {
        const shapePage = await browser.newPage({ viewport: { width, height } });
        try {
            await shapePage.goto(`${origin}/`);
            await shapePage.evaluate(() => document.fonts.ready);
            assert.equal(await shapePage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `No horizontal scroll at ${width} × ${height}`);
            const lineSizes = await shapePage.locator(".cover marketing-text").evaluateAll(elements => elements.map(element => Math.round(element.shadowRoot.querySelector("svg").getBoundingClientRect().height)));
            assert.equal(new Set(lineSizes).size, 1, `Cover heading lines share one size at ${width} × ${height}: ${lineSizes}`);
            // The city stands under the cover's copy, centred, its towers
            // rising above the fold; a screen narrower than the city cuts it
            // at both sides evenly.
            await shapePage.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
            const copy = await shapePage.locator(".cover-copy").boundingBox();
            const city = await shapePage.locator(".cover-city img").boundingBox();
            assert.ok(city.y >= copy.y + copy.height, `The city stays under the cover's copy at ${width} × ${height}`);
            assert.ok(Math.abs(city.x + city.width / 2 - width / 2) <= 1, `The city is centred at ${width} × ${height}`);
            if (height >= 720) assert.ok(city.y + city.height * 0.2 <= height, `The city's towers rise above the fold at ${width} × ${height}`);
            const intro = await shapePage.locator(".connect .section-intro").boundingBox();
            const desk = await shapePage.locator(".connect-desk img").boundingBox();
            assert.ok(desk.y >= intro.y + intro.height, `The computers stand under their copy at ${width} × ${height}`);
            assert.ok(Math.abs(desk.x + desk.width / 2 - width / 2) <= 1 && desk.width >= width - 1, `The computers' surface spans the screen, centred, at ${width} × ${height}`);
        } finally { await shapePage.close(); }
    }
    console.log("verified the landing cover and computers across nine screen shapes");

    // The city's towers: hovering one puts a dot on its icon and its card
    // above it, a tap opens and closes it, a tap elsewhere or Escape closes
    // it, and every card but Terminal's leads on. The card stays on screen
    // at phone width.
    const missions = { drive: true, terminal: false, "game-server": true, "bot-creator": true, blocks: true };
    const towerPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await towerPage.goto(`${origin}/`);
        await towerPage.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
        for (const [icon, leads] of Object.entries(missions)) {
            const card = towerPage.locator(`#mission-${icon} [data-city-card]`);
            assert.equal(await card.isVisible(), false, `${icon}'s card waits for its tower`);
            // the icon itself, where a reader points, not the middle of the
            // tower's box: towers overlap, so this is where stacking shows
            const mark = await towerPage.locator(`#mission-${icon} .city-mission-dot`).boundingBox();
            await towerPage.mouse.move(mark.x + mark.width / 2, mark.y + mark.height / 2);
            await card.waitFor({ state: "visible" });
            assert.equal(await towerPage.locator(".city-spot[data-open], .city-spot:hover").count(), 1, `${icon}'s icon opens only its own tower`);
            assert.equal(await card.locator("a").count(), leads ? 1 : 0, `${icon}'s card ${leads ? "has" : "has no"} Learn more`);
            const dot = await towerPage.locator(`#mission-${icon} .city-mission-dot`).boundingBox();
            const box = await card.boundingBox();
            assert.ok(box.y + box.height < dot.y, `${icon}'s card stands above its icon`);
            await towerPage.mouse.move(4, 890);
            await card.waitFor({ state: "hidden" });
        }
        await towerPage.locator('[aria-controls="mission-blocks"]').focus();
        await towerPage.locator("#mission-blocks [data-city-card]").waitFor({ state: "visible" });
        await towerPage.keyboard.press("Escape");
        await towerPage.locator("#mission-blocks [data-city-card]").waitFor({ state: "hidden" });
    } finally { await towerPage.close(); }
    const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
        const tapPage = await touch.newPage();
        await tapPage.goto(`${origin}/`);
        await tapPage.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)));
        assert.equal(await tapPage.locator(".cover-hint").innerText(), "Tap a building to see its mission.");
        for (const icon of Object.keys(missions)) {
            const target = tapPage.locator(`[aria-controls="mission-${icon}"]`);
            const card = tapPage.locator(`#mission-${icon} [data-city-card]`);
            const dot = await tapPage.locator(`#mission-${icon} .city-mission-dot`).boundingBox();
            await tapPage.touchscreen.tap(dot.x + dot.width / 2, dot.y + dot.height / 2);
            await card.waitFor({ state: "visible" });
            assert.equal(await target.getAttribute("aria-expanded"), "true");
            const box = await card.boundingBox();
            const bar = await tapPage.locator(".site-topbar__bar").boundingBox();
            assert.ok(box.x >= 0 && box.x + box.width <= 390, `${icon}'s card stays inside a phone's width`);
            assert.ok(box.y >= bar.y + bar.height, `${icon}'s card stays clear of the topbar`);
            await tapPage.touchscreen.tap(20, 830);
            await card.waitFor({ state: "hidden" });
        }
        const drive = tapPage.locator('[aria-controls="mission-drive"]');
        await drive.tap();
        await drive.tap();
        await tapPage.locator("#mission-drive [data-city-card]").waitFor({ state: "hidden" });
    } finally { await touch.close(); }
    console.log("verified the city's towers open their missions on hover, focus and tap");

    // The outro's icons: a toy around the copy on wide screens, a still row
    // under it on phones and without the script, never over the copy, and
    // never outside their section.
    const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    for (const [width, height] of [[2560, 1080], [1440, 900], [1024, 768], [844, 390], [390, 844], [320, 568]]) {
        const outroPage = await browser.newPage({ viewport: { width, height } });
        try {
            await outroPage.goto(`${origin}/`);
            await outroPage.locator("[data-play-field]").scrollIntoViewIfNeeded();
            const still = width <= 600;
            if (still) await outroPage.locator('[data-play-field][data-play-state="still"]').waitFor({ state: "attached" });
            else await outroPage.waitForFunction(() => [...document.querySelectorAll(".play-icon")].every(icon => icon.style.transform.includes("translate3d")));
            const outro = await outroPage.evaluate(() => ({
                copy: [...document.querySelectorAll(".outro-copy .marketing-heading-line, .outro-copy .download-cta")].map(element => element.getBoundingClientRect().toJSON()),
                icons: [...document.querySelectorAll(".play-icon")].map(element => ({ box: element.getBoundingClientRect().toJSON(), transform: element.style.transform })),
                field: document.querySelector("[data-play-field]").getBoundingClientRect().toJSON(),
            }));
            assert.equal(outro.icons.length, 8);
            if (still) assert.ok(outro.icons.every(icon => icon.transform === ""), `Phones show the icons as a still row at ${width} × ${height}`);
            assert.ok(outro.icons.every(icon => icon.box.width > 0 && outro.copy.every(copy => !overlaps(icon.box, copy))), `Outro icons show and clear the heading and download at ${width} × ${height}`);
            assert.ok(outro.icons.every(icon => icon.box.top >= outro.field.top - 1 && icon.box.bottom <= outro.field.bottom + 1), `Outro icons stay inside their section at ${width} × ${height}`);
        } finally { await outroPage.close(); }
    }
    const scriptless = await browser.newPage({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
    try {
        await scriptless.goto(`${origin}/`);
        const row = await scriptless.locator(".play-icon").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
        assert.ok(row.length === 8 && row.every(box => box.width === 56) && new Set(row.map(box => Math.round(box.top))).size === 2, "Without the script the outro icons stand in two still rows");
    } finally { await scriptless.close(); }
    console.log("verified the outro icons across six screen shapes and without the script");

    // Fallbacks (public/js/fallbacks.js): a picture that fails keeps its box
    // and hides its broken mark; a machine whose first scroll paints under
    // 25 fps drops the grain and blur for the rest of the visit, and a fast
    // one keeps them.
    const broken = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await broken.route(/\.(png|webp)(\?.*)?$/, route => route.abort());
        await broken.goto(`${origin}/`);
        await broken.waitForFunction(() => document.querySelector(".city-map img")?.hasAttribute("data-failed"));
        const city = await broken.locator(".city-map").boundingBox();
        assert.ok(Math.abs(city.width / city.height - 3591 / 2239) < 0.02, "A failed city keeps its box, so its towers' targets keep their places");
        assert.equal(await broken.locator(".city-map img").evaluate(image => getComputedStyle(image).opacity), "0", "A failed picture hides its broken mark");
    } finally { await broken.close(); }
    const slow = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        // every frame takes 80 ms, as on a machine that can't keep up
        await slow.addInitScript(() => { window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 80); });
        await slow.goto(`${origin}/`);
        assert.equal(await slow.evaluate(() => document.documentElement.hasAttribute("data-lite")), false);
        await slow.mouse.move(700, 450);
        for (let step = 0; step < 40 && !(await slow.evaluate(() => document.documentElement.hasAttribute("data-lite"))); step += 1) {
            await slow.mouse.wheel(0, 120);
            await slow.waitForTimeout(100); // quiet: wheel steps a human would scroll at
        }
        assert.equal(await slow.evaluate(() => document.documentElement.hasAttribute("data-lite")), true, "A slow first scroll turns the page lite");
        assert.equal(await slow.locator(".bg-overlay-host").evaluate(element => getComputedStyle(element).display), "none", "Lite drops the film grain");
        assert.equal(await slow.locator(".site-topbar__bar").evaluate(element => getComputedStyle(element, "::before").backdropFilter ?? "none"), "none", "Lite drops the glass blur");
        await slow.goto(`${origin}/game-server/`);
        assert.equal(await slow.evaluate(() => document.documentElement.hasAttribute("data-lite")), true, "Lite holds for the rest of the visit");
    } finally { await slow.close(); }
    const fast = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await fast.goto(`${origin}/`);
        await fast.mouse.move(700, 450);
        for (let step = 0; step < 20; step += 1) {
            await fast.mouse.wheel(0, 120);
            await fast.waitForTimeout(60); // quiet: wheel steps a human would scroll at
        }
        assert.equal(await fast.evaluate(() => document.documentElement.hasAttribute("data-lite")), false, "A fast machine keeps the grain and blur");
    } finally { await fast.close(); }
    console.log("verified failed pictures keep their boxes, and slow machines go lite");

    // The icons are solid against the copy: one thrown or dragged onto the
    // heading ends up beside it, and pushing one into another moves it.
    await page.setViewportSize({ width: 1440, height: 1080 });
    await page.goto(`${origin}/`);
    await page.locator("[data-play-field]").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll(".play-icon")].every(icon => icon.style.transform.includes("translate3d")));
    assert.equal(await page.locator('[data-play-state="unavailable"]').count(), 0);
    // Watch every frame from the first push until the icons come to rest:
    // none may cover the copy on any frame, not only where it lands.
    await page.evaluate(() => {
        window.__overCopy = [];
        const sample = () => {
            const copy = [...document.querySelectorAll(".outro-copy .marketing-heading-line, .outro-copy .download-cta")].map(element => element.getBoundingClientRect());
            for (const [index, icon] of [...document.querySelectorAll(".play-icon")].entries()) {
                const box = icon.getBoundingClientRect();
                if (copy.some(part => box.left < part.right - 1 && part.left < box.right - 1 && box.top < part.bottom - 1 && part.top < box.bottom - 1))
                    window.__overCopy.push(`icon ${index}: ${icon.style.transform}`);
            }
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    const icons = page.locator(".play-icon");
    const a = await icons.nth(0).boundingBox(), b = await icons.nth(1).boundingBox();
    assert.ok(a && b);
    const before = await icons.nth(1).getAttribute("style");
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    await page.waitForFunction(previous => document.querySelectorAll(".play-icon")[1].getAttribute("style") !== previous, before);
    await page.mouse.up();
    const heading = await page.locator(".outro-copy .marketing-heading-lines").boundingBox();
    const thrown = await icons.nth(2).boundingBox();
    await page.mouse.move(thrown.x + thrown.width / 2, thrown.y + thrown.height / 2);
    await page.mouse.down();
    await page.mouse.move(heading.x + heading.width / 2, heading.y + heading.height / 2, { steps: 16 });
    await page.mouse.up();
    // Friction acts per second, so a glide lasts about half a minute at 30 fps
    // and up; below that the step is capped and the glide stretches, which is
    // the slow runner the deadline leaves room for.
    await page.locator('[data-play-field][data-play-state="resting"]').waitFor({ state: "attached", timeout: 90_000 });
    assert.deepEqual(await page.evaluate(() => [...new Set(window.__overCopy)]), [], "No frame may show an icon over the copy");
    const outroCopy = await page.evaluate(() => [...document.querySelectorAll(".outro-copy .marketing-heading-line, .outro-copy .download-cta")].map(element => element.getBoundingClientRect().toJSON()));
    const landed = await icons.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
    assert.ok(landed.every(icon => outroCopy.every(copy => !overlaps(icon, copy))), "An icon dragged onto the heading must end up beside it, not over it");
    console.log("verified dragging pushes icons apart and never leaves one over the copy");

    // A throw glides the same on every display: the same flick, stepped by
    // hand at three refresh rates, rests as soon.
    const glides = [];
    for (const hz of [30, 60, 120]) {
        const glidePage = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
        try {
            // The icons scatter with Math.random, and the flick's rest time
            // depends on the neighbours it hits: seed it so every rate starts
            // from the same scatter.
            await glidePage.addInitScript(() => {
                let seed = 0x9e3779b9;
                Math.random = () => {
                    seed = (seed + 0x6d2b79f5) | 0;
                    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
                };
            });
            await glidePage.goto(`${origin}/`);
            await glidePage.locator("[data-play-field]").scrollIntoViewIfNeeded();
            await glidePage.waitForFunction(() => [...document.querySelectorAll(".play-icon")].every(icon => icon.style.transform.includes("translate3d")));
            await glidePage.locator('[data-play-field][data-play-state="resting"]').waitFor({ state: "attached" });
            // Take the frame clock over so the test, not the machine, picks the refresh rate.
            await glidePage.evaluate(() => {
                const queue = [];
                window.requestAnimationFrame = callback => queue.push(callback);
                window.__clock = performance.now();
                window.__pump = (hz, seconds) => {
                    const field = document.querySelector("[data-play-field]");
                    for (let frame = 0; frame < seconds * hz && field.dataset.playState !== "resting"; frame += 1) {
                        window.__clock += 1000 / hz;
                        for (const callback of queue.splice(0)) callback(window.__clock);
                    }
                    return field.dataset.playState === "resting";
                };
            });
            const flick = await glidePage.locator(".play-icon").first().boundingBox();
            assert.ok(flick);
            await glidePage.mouse.move(flick.x + flick.width / 2, flick.y + flick.height / 2);
            await glidePage.mouse.down();
            await glidePage.mouse.move(flick.x + flick.width / 2 - 1200, flick.y + flick.height / 2);
            await glidePage.mouse.up();
            const seconds = await glidePage.evaluate(([rate]) => {
                let elapsed = 0;
                while (!window.__pump(rate, 0.25) && elapsed < 120) elapsed += 0.25;
                return elapsed;
            }, [hz]);
            glides.push({ hz, seconds });
        } finally { await glidePage.close(); }
    }
    console.log("icon glide by refresh rate", JSON.stringify(glides));
    for (const glide of glides) {
        assert.ok(Math.abs(glide.seconds / glides[1].seconds - 1) < 0.15, `A throw rests as soon at ${glide.hz} Hz as at 60 Hz (${JSON.stringify(glides)})`);
    }
    console.log("verified an icon's glide does not depend on the refresh rate");

    // Reduced motion: no toy, the icons sit in their still row.
    const calm = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
        await calm.goto(`${origin}/`);
        await calm.locator("[data-play-field]").scrollIntoViewIfNeeded();
        await calm.locator('[data-play-field][data-play-state="still"]').waitFor({ state: "attached" });
        assert.ok(await calm.locator(".play-icon").evaluateAll(elements => elements.every(element => element.style.transform === "" && getComputedStyle(element).position === "static")), "Reduced motion leaves the icons still");
    } finally { await calm.close(); }
    console.log("verified reduced motion keeps the outro icons still");

    await page.setViewportSize({ width: 390, height: 844 });
    for (const slug of ["blocks", "game-server", "bot-creator", "agents", "drive"]) {
        await page.goto(`${origin}/${slug}/`);
        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
        );
        await page.getByRole("button", { name: "Open navigation" }).click();
        assert.equal(await page.locator("#site-mobile-menu").getAttribute("hidden"), null);
        assert.ok(await page.locator(".site-topbar__mobile-link").evaluateAll(elements => elements.every(element => {
            const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d"); ctx.fillStyle = getComputedStyle(element).color; ctx.fillRect(0, 0, 1, 1);
            const rgb = ctx.getImageData(0, 0, 1, 1).data;
            return Math.min(rgb[0], rgb[1], rgb[2]) > 180;
        })), "Mobile menu links need light ink on the smoked glass panel");
        await page.keyboard.press("Escape");
        assert.notEqual(await page.locator("#site-mobile-menu").getAttribute("hidden"), null);
        // The footer's 14px social marks carry padded touch targets.
        assert.ok(
            await page.locator(".site-footer__social, .site-footer__milenium-link").evaluateAll(links => links.every(link => {
                const box = link.getBoundingClientRect();
                return box.width >= 24 && box.height >= 24;
            })),
            "Footer icon links need at least a 24px touch target",
        );
        console.log(`verified mobile ${slug}: layout and navigation dismissal`);
    }
    for (const path of ["/", "/game-server/"]) {
        for (const width of [320, 390, 460, 500, 700, 900]) {
            await page.setViewportSize({ width, height: 800 });
            await page.goto(`${origin}${path}`);
            await page.waitForFunction(() => document.querySelector(".site-topbar__download a[data-download-button]"));
            const bar = await page.evaluate(() => {
                const box = (selector) => document.querySelector(selector).getBoundingClientRect();
                return { bar: box(".site-topbar__bar"), toggle: box(".site-topbar__mobile-toggle"), download: box(".site-topbar__download a[data-download-button]") };
            });
            assert.ok(bar.toggle.width > 0 && bar.download.width > 0, `Menu toggle and Download both show at ${width}px on ${path}`);
            assert.ok(bar.download.left - bar.toggle.right >= 8, `Download needs space from the menu toggle at ${width}px on ${path} (${bar.download.left - bar.toggle.right}px)`);
            assert.ok(bar.download.right <= bar.bar.right && bar.bar.right <= width, `Download must stay inside the bar at ${width}px on ${path}`);
            await page.locator(".site-topbar__download").getByRole("link", { name: "Download" }).waitFor();
        }
    }
    console.log("verified the topbar keeps Download spaced from the menu toggle and inside the bar from 320px to 900px");
    // An intro: the panel's glyph, printed like the lettering, between the
    // two words of its name, all on the first screen. Side by
    // side where the screen is wider than tall, stacked where it is taller.
    for (const [width, height, row] of [[1440, 900, true], [1920, 640, true], [844, 390, true], [768, 1024, false], [390, 844, false], [320, 568, false]]) {
        await page.setViewportSize({ width, height });
        await page.goto(`${origin}/game-server/`);
        await page.evaluate(() => document.fonts.ready);
        assert.equal(await page.getByRole("heading", { level: 1, name: "Game Server", exact: true }).count(), 1, "The intro reads as one heading, the panel's name");
        const lockup = await page.locator(".learn-lockup-art").evaluate((art) => {
            const [first, glyph, second] = [...art.children].map((child) => child.getBoundingClientRect());
            // where a word tucks under the glyph, the glyph is on top
            const overlap = (word) => {
                const x = Math.max(word.left, glyph.left) + Math.min(word.right, glyph.right);
                const y = Math.max(word.top, glyph.top) + Math.min(word.bottom, glyph.bottom);
                return document.elementFromPoint(x / 2, y / 2)?.closest(".learn-lockup-glyph") !== null;
            };
            const filters = [...art.querySelectorAll(".learn-lockup-glyph filter")].map((filter) => filter.id.split("-").at(-1));
            const face = art.querySelector(".learn-lockup-glyph .face path");
            const cta = document.querySelector(".learn-cover [data-download-button]").getBoundingClientRect();
            return { first, glyph, second, filters, onTop: overlap(first) && overlap(second), cta: cta.bottom, face: face && getComputedStyle(face).fill, words: [...art.querySelectorAll("marketing-text")].map((text) => text.getAttribute("text")) };
        });
        assert.deepEqual(lockup.words, ["Game", "Server"]);
        assert.deepEqual(lockup.filters, ["drop", "inner", "grain"], "The glyph is printed with the lettering's relief");
        assert.equal(lockup.face, "rgb(255, 255, 255)", "The glyph alone, with the lettering's white face and no tiles");
        assert.ok(lockup.glyph.height > lockup.first.height * 0.8, `The glyph is enlarged at ${width} × ${height} (${lockup.glyph.height}px)`);
        if (row) {
            const tucks = [lockup.first.right - lockup.glyph.left, lockup.glyph.right - lockup.second.left];
            assert.ok(tucks.every((tuck) => tuck > 0 && tuck < lockup.glyph.width * 0.12), `The words flank the glyph, slightly behind it, at ${width} × ${height} (${tucks})`);
        } else {
            const tucks = [lockup.first.bottom - lockup.glyph.top, lockup.glyph.bottom - lockup.second.top];
            assert.ok(tucks.every((tuck) => tuck > 0 && tuck < lockup.glyph.height * 0.15), `The words sit above and below the glyph, slightly behind it, at ${width} × ${height} (${tucks})`);
        }
        assert.ok(lockup.onTop, `The glyph sits in front of the words at ${width} × ${height}`);
        for (const box of [lockup.first, lockup.glyph, lockup.second]) {
            assert.ok(box.left >= 0 && box.right <= width, `The intro fits a ${width}px wide screen`);
        }
        assert.ok(Math.max(lockup.first.bottom, lockup.glyph.bottom, lockup.second.bottom) <= height, `The intro fits the first screen at ${width} × ${height}`);
        // a landscape or small phone keeps the download one scroll away
        if (height >= 640) assert.ok(lockup.cta <= height, `The intro and its download fit the first screen at ${width} × ${height}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `No sideways scroll at ${width}px`);
    }
    console.log("verified the Game Server intro: its glyph between its words, side by side or stacked, on the first screen");
    // The chapters share one world, drawn live with WebGL: it holds still
    // beside them (at the foot of a phone's screen) while their copy scrolls
    // past, builds once it comes on screen, turns as the page scrolls, and
    // gains each chapter's pieces as the reader reaches it, losing them again
    // on the way back up. It draws only while something moves.
    // Each canvas's frames, and how much of its world stands (the sum of
    // every vertex's scale in the last frame), counted at WebGL's boundary.
    const COUNT_FRAMES = () => {
        window.worldFrames = new Map();
        const clear = WebGLRenderingContext.prototype.clear;
        WebGLRenderingContext.prototype.clear = function (mask) {
            const known = window.worldFrames.get(this.canvas) ?? { frames: 0, standing: 0 };
            window.worldFrames.set(this.canvas, { ...known, frames: known.frames + 1 });
            return clear.call(this, mask);
        };
        const upload = WebGLRenderingContext.prototype.bufferSubData;
        WebGLRenderingContext.prototype.bufferSubData = function (target, offset, data) {
            let standing = 0;
            for (let i = 0; i < data.length; i += 3) standing += data[i];
            const known = window.worldFrames.get(this.canvas) ?? { frames: 0, standing: 0 };
            window.worldFrames.set(this.canvas, { ...known, standing: Math.round(standing) });
            return upload.call(this, target, offset, data);
        };
    };
    const frames = (target, selector) => target.evaluate((selector) => window.worldFrames.get(document.querySelector(selector)) ?? { frames: 0, standing: 0 }, selector);
    const CHAPTERS_CANVAS = ".learn-chapters-stage canvas";
    // a world at rest draws nothing more
    const settles = async (target, selector) => {
        let last = (await frames(target, selector)).frames;
        for (let tries = 0; tries < 40; tries++) {
            await target.waitForTimeout(250);
            const now = (await frames(target, selector)).frames;
            if (now === last) return;
            last = now;
        }
        assert.fail(`${selector} never stops drawing`);
    };
    for (const [width, height] of [[1440, 900], [390, 844]]) {
        const chapterPage = await browser.newPage({ viewport: { width, height } });
        try {
            const errors = [];
            chapterPage.on("pageerror", (error) => errors.push(error.message));
            await chapterPage.addInitScript(COUNT_FRAMES);
            await chapterPage.goto(`${origin}/game-server/`);
            await chapterPage.evaluate(() => document.fonts.ready);
            assert.equal(await chapterPage.locator(".learn-chapter h2 .marketing-heading-label").first().innerText(), "Start playing in seconds");
            assert.equal(await chapterPage.locator(".learn-chapters[data-live]").count(), 1, "The chapters draw their world live");
            assert.equal(await chapterPage.locator(CHAPTERS_CANVAS).count(), 1, "The chapters share one world");
            assert.ok(await chapterPage.locator(".learn-chapter .learn-world-still").first().isHidden(), "A live world hides the chapters' stills");
            assert.equal((await frames(chapterPage, CHAPTERS_CANVAS)).frames, 0, "A world below the fold draws nothing");
            const world = chapterPage.locator(".learn-chapters-stage .learn-world");
            const chapterTop = (index) => chapterPage.evaluate((index) => document.querySelectorAll(".learn-chapter")[index].getBoundingClientRect().top + scrollY, index);
            const standing = {};
            const reach = async (index) => {
                await chapterPage.evaluate((y) => scrollTo(0, y), await chapterTop(index));
                await settles(chapterPage, CHAPTERS_CANVAS);
                return (await frames(chapterPage, CHAPTERS_CANVAS)).standing;
            };
            standing[1] = await reach(0);
            assert.ok((await frames(chapterPage, CHAPTERS_CANVAS)).frames > 10, `The world builds as it comes on screen at ${width}px`);
            if (width > 900) {
                const copy = await chapterPage.locator(".learn-chapter-copy").first().boundingBox();
                assert.ok(copy.x + copy.width <= (await world.boundingBox()).x, "On a wide screen the copy sits left of the world");
                // centred in the room under the topbar, not in the whole window
                const room = await chapterPage.evaluate(() => {
                    const copy = document.querySelector(".learn-chapter-copy");
                    const [top, bottom] = [copy.firstElementChild.getBoundingClientRect().top, copy.lastElementChild.getBoundingClientRect().bottom];
                    return { middle: (top + bottom) / 2, under: document.querySelector(".site-topbar__bar").getBoundingClientRect().bottom };
                });
                assert.ok(Math.abs(room.middle - (room.under + height) / 2) < 12, `The copy is centred under the topbar (${room.middle} vs ${(room.under + height) / 2})`);
            } else {
                const stage = await chapterPage.locator(".learn-chapters-stage").boundingBox();
                assert.ok(Math.abs(stage.y + stage.height - height) < 1, `On a phone the world holds at the foot of the screen (${stage.y + stage.height})`);
                assert.equal(
                    await chapterPage.locator(".learn-chapter-copy").first().evaluate((element) => getComputedStyle(element).zIndex),
                    "2",
                    "On a phone the copy passes over the world",
                );
            }
            // the world holds still and turns while the copy scrolls past
            const before = { world: await world.boundingBox(), copy: await chapterPage.locator(".learn-chapter-copy").first().boundingBox(), frames: (await frames(chapterPage, CHAPTERS_CANVAS)).frames };
            await chapterPage.evaluate(() => scrollBy(0, innerHeight * 0.25));
            await settles(chapterPage, CHAPTERS_CANVAS);
            const after = { world: await world.boundingBox(), copy: await chapterPage.locator(".learn-chapter-copy").first().boundingBox(), frames: (await frames(chapterPage, CHAPTERS_CANVAS)).frames };
            assert.ok(after.frames > before.frames, `The world turns as the page scrolls at ${width}px`);
            assert.ok(Math.abs(after.world.y - before.world.y) < 1, `The world holds still at ${width}px (${before.world.y} -> ${after.world.y})`);
            assert.ok(after.copy.y < before.copy.y - height * 0.2, `The copy scrolls past the world at ${width}px`);
            // each chapter adds its pieces
            for (const index of [1, 2, 3]) {
                standing[index + 1] = await reach(index);
                assert.ok(standing[index + 1] > standing[index], `Chapter ${index + 1} adds to the world at ${width}px (${standing[index]} -> ${standing[index + 1]})`);
            }
            // back up a chapter, and what the later ones added goes
            assert.equal(await reach(1), standing[2], `Scrolling back takes the later pieces away at ${width}px`);
            assert.deepEqual(errors, [], `The world draws without errors at ${width}px`);
        } finally { await chapterPage.close(); }
    }
    // Under reduced motion the world is drawn finished and holds still.
    {
        const stillPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
        try {
            await stillPage.addInitScript(COUNT_FRAMES);
            await stillPage.goto(`${origin}/game-server/`);
            await stillPage.evaluate(() => scrollTo(0, document.querySelector(".learn-chapter").getBoundingClientRect().top + scrollY));
            await settles(stillPage, CHAPTERS_CANVAS);
            const first = await frames(stillPage, CHAPTERS_CANVAS);
            assert.ok(first.frames >= 1 && first.frames <= 2, `Under reduced motion the world draws once (${first.frames})`);
            await stillPage.evaluate(() => scrollBy(0, innerHeight));
            await settles(stillPage, CHAPTERS_CANVAS);
            assert.equal((await frames(stillPage, CHAPTERS_CANVAS)).frames, first.frames, "Under reduced motion the world doesn't turn");
        } finally { await stillPage.close(); }
    }
    // Without scripts, or without WebGL, each chapter shows its still beside
    // its copy, and the finale its wide one.
    const NO_WEBGL = () => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
            return kind === "webgl" ? null : getContext.call(this, kind, ...rest);
        };
    };
    for (const [label, options, init] of [["without scripts", { javaScriptEnabled: false }], ["without WebGL", {}, NO_WEBGL]]) {
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            const stillPage = await browser.newPage({ viewport: { width, height }, ...options });
            try {
                const errors = [];
                stillPage.on("pageerror", (error) => errors.push(error.message));
                if (init) await stillPage.addInitScript(init);
                await stillPage.goto(`${origin}/game-server/`);
                assert.equal(await stillPage.locator("[data-live]").count(), 0, `${label}: nothing is drawn live`);
                assert.ok(await stillPage.locator(".learn-chapters-stage").isHidden(), `${label}: the live stage is hidden`);
                const stills = stillPage.locator(".learn-chapter .learn-world-still img");
                assert.equal(await stills.count(), 4, `${label}: a still for each chapter`);
                for (let index = 0; index < 4; index++) {
                    const still = stills.nth(index);
                    await still.scrollIntoViewIfNeeded();
                    await stillPage.waitForFunction((element) => element.complete && element.naturalWidth > 0, await still.elementHandle());
                    assert.match(await still.evaluate((element) => element.currentSrc), new RegExp(`world-growing-${index + 1}`), `${label}: chapter ${index + 1} shows its own stage`);
                    if (width > 900) {
                        const [copy, box] = [await stillPage.locator(".learn-chapter-copy").nth(index).boundingBox(), await still.boundingBox()];
                        assert.ok(copy.x + copy.width <= box.x + box.width / 14, `${label}: the still sits right of its copy`);
                    }
                }
                const finale = stillPage.locator(".learn-finale .learn-world-still img");
                await finale.scrollIntoViewIfNeeded();
                assert.ok(await finale.isVisible(), `${label}: the finale shows its still`);
                assert.equal(await stillPage.evaluate(() => document.documentElement.scrollWidth), width, `${label}: no sideways scroll at ${width}px`);
                assert.deepEqual(errors, [], `${label}: no errors`);
            } finally { await stillPage.close(); }
        }
    }
    console.log("verified the Game Server chapters: one world that holds still, builds once, turns, grows and shrinks with the chapter in view, rests between, and has stills without WebGL");
    // The close: the whole world, wide and still, under a sunset with the
    // download, then every game the panel runs, checked off; no features or
    // outro after it.
    for (const [width, height] of [[1440, 900], [390, 844]]) {
        const finalePage = await browser.newPage({ viewport: { width, height } });
        try {
            await finalePage.addInitScript(COUNT_FRAMES);
            await finalePage.goto(`${origin}/game-server/`);
            const finale = finalePage.locator(".learn-finale");
            assert.equal(await finale.locator("h2 .marketing-heading-label").innerText(), "Make your server look like this one");
            assert.equal(await finale.locator(".learn-finale-sky .download-cta").count(), 1, "The sky holds the download");
            assert.deepEqual(
                await finale.locator(".learn-supported li").allInnerTexts(),
                ["Minecraft", "Terraria", "Palworld", "Team Fortress 2", "Counter-Strike 2", "Garry's Mod", "Rust", "Valheim", "Factorio"],
                "Every game is listed",
            );
            assert.equal(await finale.locator(".learn-supported .icon-check").count(), 9, "Each game is checked off");
            assert.equal(await finalePage.locator(".learn-features, .learn-outro").count(), 0, "The finale replaces the features and outro");
            await finale.locator(".learn-world").scrollIntoViewIfNeeded();
            const canvas = ".learn-finale canvas";
            await settles(finalePage, canvas);
            assert.equal(await finale.locator(".learn-world[data-live]").count(), 1, "The wide world is drawn live");
            assert.ok(await finale.locator(".learn-world-still").isHidden(), "Its still steps aside");
            const drawn = await frames(finalePage, canvas);
            assert.ok(drawn.frames >= 1 && drawn.frames <= 2, `The wide world draws once and holds still (${drawn.frames})`);
            const box = await finalePage.locator(canvas).boundingBox();
            assert.ok(Math.abs(box.x) < 1 && Math.abs(box.width - width) < 1, `The world spans the page at ${width}px`);
            assert.equal(await finalePage.evaluate(() => document.documentElement.scrollWidth), width, `No sideways scroll at ${width}px`);
        } finally { await finalePage.close(); }
    }
    console.log("verified the Game Server closes wide under its sunset, with every game checked off");
    await page.setViewportSize({ width: 1440, height: 1080 });
    await page.goto(`${origin}/agents/`);
    const shot = page.locator(".learn-feature-shot").first();
    await shot.scrollIntoViewIfNeeded();
    const restingTilt = await shot.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).m13);
    assert.ok(Math.abs(restingTilt) > 0.05, `The screenshot rests tilted (${restingTilt})`);
    await shot.hover();
    // Hover turns the screenshot to face the camera once its transition ends.
    await page.waitForFunction(element => Math.abs(new DOMMatrix(getComputedStyle(element).transform).m13) < 0.01, await shot.elementHandle(), { polling: "raf" });
    const shotLink = shot.locator(".learn-shot-link");
    const shotAlt = await shotLink.locator("img").getAttribute("alt");
    await shotLink.click();
    const lightbox = page.getByRole("dialog", { name: shotAlt });
    await lightbox.waitFor();
    assert.equal(page.url(), `${origin}/agents/`, "Clicking a screenshot opens it in place instead of navigating");
    await page.waitForFunction(() => document.querySelector(".learn-lightbox-image").complete);
    const opened = await page.locator(".learn-lightbox-image").evaluate(element => {
        const box = element.getBoundingClientRect();
        return {
            src: element.getAttribute("src"),
            fills: box.width > innerWidth * 0.85 || box.height > innerHeight * 0.85,
            fits: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        };
    });
    assert.equal(opened.src, `${origin}${await shotLink.getAttribute("href")}`);
    assert.ok(opened.fills, "The opened screenshot must fill the viewport");
    assert.ok(opened.fits, "The opened screenshot must fit inside the viewport, never larger than it");
    assert.equal(await page.evaluate(() => document.activeElement?.className), "learn-lightbox-close");
    await page.keyboard.press("Escape");
    await lightbox.waitFor({ state: "hidden" });
    assert.ok(await shotLink.evaluate(element => element === document.activeElement), "Closing returns focus to the screenshot");
    await shotLink.click();
    await lightbox.waitFor();
    await page.mouse.click(8, 540);
    await lightbox.waitFor({ state: "hidden" });
    for (const [width, height] of [[390, 844], [844, 390], [2560, 720], [800, 2000]]) {
        await page.setViewportSize({ width, height });
        await page.locator(".learn-hero-shot .learn-shot-link").click();
        await page.getByRole("dialog").waitFor();
        await page.waitForFunction(() => document.querySelector(".learn-lightbox-image").complete);
        const box = await page.locator(".learn-lightbox-image").evaluate(element => element.getBoundingClientRect().toJSON());
        assert.ok(
            box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height && box.width > 0,
            `The opened screenshot must fit a ${width} × ${height} viewport (${JSON.stringify(box)})`,
        );
        await page.keyboard.press("Escape");
        await page.locator(".learn-lightbox").waitFor({ state: "hidden" });
    }
    await page.setViewportSize({ width: 1440, height: 1080 });
    console.log("verified learn screenshots: vertical tilt, hover facing the camera, and full-screen open/dismiss");
    // The decorative headings and buttons render as the parser creates them.
    // When they waited on fetched templates, every heading sat blank (its
    // label already hidden) for a round trip on a slow connection, then
    // popped in and pushed the page down. Slow every subresource down and
    // watch each frame from the first paint.
    const slowPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        await slowPage.route("**/*", async (route) => {
            if (route.request().resourceType() !== "document") await new Promise((resolve) => setTimeout(resolve, 250));
            await route.continue();
        });
        await slowPage.addInitScript(() => {
            window.__blankHeadings = [];
            // The heading the parser is still inside has no lines yet; that is
            // the page streaming in, not a blank effect, so it waits its turn.
            const parsing = () => {
                if (document.readyState !== "loading") return null;
                let node = document.documentElement;
                while (node.lastElementChild) node = node.lastElementChild;
                return node;
            };
            const sample = () => {
                const main = document.querySelector("main");
                if (main && main.getBoundingClientRect().height > 0) {
                    const open = parsing();
                    for (const heading of document.querySelectorAll(".marketing-heading")) {
                        if (open && heading.contains(open)) continue;
                        if (heading.getBoundingClientRect().height < 1) window.__blankHeadings.push(heading.textContent.trim());
                    }
                }
                requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        });
        for (const path of ["/", "/game-server/"]) {
            const templateFetches = [];
            const onRequest = (request) => { if (/\/html\/|\/css\/bg-overlay\.css/.test(request.url())) templateFetches.push(request.url()); };
            slowPage.on("request", onRequest);
            await slowPage.goto(`${origin}${path}`, { waitUntil: "load" });
            // Sample until every heading has drawn, so the frames cover first
            // paint through the finished page.
            await slowPage.waitForFunction(() => [...document.querySelectorAll(".marketing-heading")].every(heading => heading.getBoundingClientRect().height >= 1));
            slowPage.off("request", onRequest);
            assert.deepEqual(await slowPage.evaluate(() => [...new Set(window.__blankHeadings)]), [], `No heading on ${path} may paint blank before its effect renders`);
            assert.deepEqual(templateFetches, [], `Decorative elements on ${path} must not fetch their templates`);
        }
    } finally { await slowPage.close(); }
    console.log("verified headings and buttons never paint blank on a slow connection");
    // PaperUI's site.css owns the font faces. The marketing stylesheet used to
    // declare the same families again from /fonts/, so the page downloaded
    // Nunito twice under two URLs.
    for (const path of ["/", "/game-server/"]) {
        const fontPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
        try {
            const fonts = [];
            fontPage.on("request", (request) => { if (request.resourceType() === "font") fonts.push(new URL(request.url()).pathname); });
            await fontPage.goto(`${origin}${path}`, { waitUntil: "load" });
            await fontPage.evaluate(() => document.fonts.ready);
            const nunito = fonts.filter((font) => /\/Nunito[-.]/.test(font));
            assert.equal(nunito.length, 1, `${path} must download Nunito once (${fonts.join(", ")})`);
            assert.ok(fonts.every((font) => font.startsWith("/assets/")), `${path} fonts come from PaperUI's build (${fonts.join(", ")})`);
        } finally { await fontPage.close(); }
    }
    console.log("verified marketing pages download each font face once");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${origin}/blocks/`);
    assert.ok(
        await page.locator("[data-reveal]").evaluateAll(elements => elements.every(element => getComputedStyle(element).animationName === "none" && getComputedStyle(element).opacity === "1")),
        "Reduced motion shows every section without a reveal",
    );
    await page.locator(".learn-hero-shot .learn-shot-link").click();
    await page.locator(".learn-lightbox").waitFor();
    await page.getByRole("button", { name: "Close" }).click();
    await page.locator(".learn-lightbox").waitFor({ state: "hidden" });
    assert.equal(
        await page
            .locator(".learn-feature-shot")
            .first()
            .evaluate((element) => getComputedStyle(element).transform),
        "none",
    );
    const staticPage = await browser.newPage({ javaScriptEnabled: false });
    await staticPage.goto(`${origin}/agents/`);
    assert.equal(
        await staticPage.locator(".learn-hero-shot .learn-shot-link").getAttribute("href"),
        await staticPage.locator(".learn-hero-shot img").getAttribute("src"),
        "Without JavaScript a screenshot still links to its full-size image",
    );
    assert.equal(await staticPage.locator("h1").innerText(), "An agent you text");
    assert.equal(
        (await staticPage.locator(".site-topbar__name").innerText()).trim(),
        "Paperboard",
        "Without JavaScript the wordmark must fall back to a single plain label",
    );
    // The reveal is scroll-driven CSS, so without JavaScript a section still
    // appears once the reader scrolls to it.
    await staticPage.locator(".learn-feature").first().scrollIntoViewIfNeeded();
    // Page scripts are off here, so poll from outside until the next frame
    // applies the scroll position.
    const revealDeadline = Date.now() + 10_000;
    while (await staticPage.locator(".learn-feature").first().evaluate((element) => getComputedStyle(element).opacity) !== "1") {
        assert.ok(Date.now() < revealDeadline, "Without JavaScript a section must appear once it scrolls into view");
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await staticPage.close();
    assert.deepEqual(failures, []);
    await checkDownloads(browser, origin);
    await checkLinuxDownload(browser, origin);
    await checkBlog(browser, origin, dist);
    await checkTopbarWordmark(browser, origin);
    console.log(
        "verified reduced motion, no-JavaScript content, and no failed assets/browser errors",
    );
} finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
}
