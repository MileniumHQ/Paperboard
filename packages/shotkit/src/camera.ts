// The camera: a headless Chrome signed in to a stage, that takes a scene's
// screenshot in a language and theme. The language is the browser's own
// (navigator.language, Intl, Accept-Language), so the app shows whichever
// one it would for a person whose browser is set to it; the theme is the
// page's color scheme, which Paperboard follows. Its clock is the stage's.
//
// Panels in browser mode are served from the shell's origin, so a panel's
// document is reached from the shell's (iframe.contentDocument), and a
// click on it lands at its place in the window, as a mouse's would.
import * as os from "node:os";
import { launchChrome, type Chrome, type Page } from "testkit/chrome";
import { clockScript } from "./clock";
import type { Frame, FoundScene, SceneContext } from "./scenes";
import { STAGE_COMPUTER } from "./seed";
import type { Stage } from "./stage";

const WAIT_MS = 30_000;
const DEFAULT_SIZE = { width: 1440, height: 900 };
/** the name of the computer taking the pictures, which none of them may show (the stage's is STAGE_COMPUTER) */
const OWN_NAME = os.hostname().replace(/\.local$/i, "");

export interface Camera {
    /** takes the scene, as a PNG; when the scene fails, its error carries what the page showed (`screenshot`) */
    take(scene: FoundScene, theme: "light" | "dark", options?: { width?: number; height?: number; scale?: number }): Promise<Buffer>;
    close(): Promise<void>;
}

/** an expression that is the document a frame expression names */
function documentOf(frame: string | null): string {
    if (frame === null) return "document";
    return `(() => { const f = document.querySelector(${JSON.stringify(frame)}); if (!f?.contentDocument) throw new Error("The panel's page isn't open"); return f.contentDocument; })()`;
}

function makeFrame(page: Page, frame: string | null, what: string): Frame {
    const doc = documentOf(frame);
    const run = <T>(body: string) => page.evaluate<T>(`(async () => { const doc = ${doc}; ${body} })()`);
    // resolves once `check` (an expression over doc) is truthy, polled: a
    // MutationObserver on the shell doesn't see a panel's document change
    const until = (check: string, description: string) =>
        run<void>(`
            const deadline = Date.now() + ${WAIT_MS};
            for (;;) {
                const d = ${doc};
                if ((d => ${check})(d)) return;
                if (Date.now() > deadline) throw new Error(${JSON.stringify(`Timed out waiting in ${what} for `)} + ${JSON.stringify(description)} + "; it shows: " + d.body.innerText.slice(0, 1500));
                await new Promise((r) => setTimeout(r, 50));
            }`);
    const shown = `(el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }`;
    const byText = (text: string, within?: string) => `(() => {
        const want = ${JSON.stringify(text)};
        const within = ${JSON.stringify(within ?? null)};
        const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_ELEMENT);
        let found = null;
        for (let el = walker.nextNode(); el; el = walker.nextNode()) if (el.textContent.trim() === want && (!within || el.closest(within)) && (${shown})(el)) found = el;
        return found;
    })()`;
    const clickAt = async (locate: string, description: string, button: "left" | "right" = "left") => {
        await until(`(${shown})(${locate})`, description);
        // where it is once it holds still for a frame and nothing covers it:
        // a page still laying out moves it between finding and clicking. A
        // panel's frame must be at its own size too: one still flying in is
        // scaled, and a point inside it lands elsewhere on screen
        const box = await run<{ x: number; y: number }>(`
            await doc.fonts.ready;
            const d = doc;
            const deadline = Date.now() + ${WAIT_MS};
            const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const at = () => {
                const el = ${locate};
                if (!el) return null;
                el.scrollIntoView({ block: "nearest" });
                const r = el.getBoundingClientRect();
                const host = ${frame === null ? "null" : `document.querySelector(${JSON.stringify(frame)})`};
                const offset = host ? host.getBoundingClientRect() : { left: 0, top: 0 };
                const unscaled = !host || (Math.abs(offset.width - host.offsetWidth) < 0.5 && Math.abs(offset.height - host.offsetHeight) < 0.5);
                const inside = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                const hit = d.elementFromPoint(inside.x, inside.y);
                return { x: offset.left + inside.x, y: offset.top + inside.y, clear: unscaled && hit !== null && (el.contains(hit) || hit.contains(el)) };
            };
            for (let last = at(); ; ) {
                await frame();
                const now = at();
                if (now && last && now.clear && now.x === last.x && now.y === last.y) return now;
                if (Date.now() > deadline) throw new Error(${JSON.stringify(`${description} in ${what} never held still and uncovered`)});
                last = now;
            }`);
        await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
        for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button, clickCount: 1 });
    };
    return {
        click: (selector, options) => clickAt(`d.querySelector(${JSON.stringify(selector)})`, selector, options?.button),
        clickText: (text, options) => clickAt(byText(text, options?.within), options?.within ? `"${text}" in ${options.within}` : `"${text}"`),
        async type(selector, text, enter) {
            await until(`(${shown})(d.querySelector(${JSON.stringify(selector)}))`, selector);
            // the frame takes the focus too, or the keys go to the app around it
            await run(`doc.defaultView.focus(); doc.querySelector(${JSON.stringify(selector)}).focus();`);
            await page.send("Input.insertText", { text });
            const typed = await run<string>(`return doc.querySelector(${JSON.stringify(selector)}).value;`);
            if (!typed.endsWith(text)) throw new Error(`Typing into ${selector} left "${typed}"`);
            if (enter) await pressKey(page, "Enter");
        },
        async keys(text) {
            // the frame takes the focus, or the keys go to the app around it; what has the focus in it keeps it
            await run(`const el = doc.activeElement; doc.defaultView.focus(); el?.focus();`);
            const lines = text.split("\n");
            for (const [i, line] of lines.entries()) {
                if (line) await page.send("Input.insertText", { text: line });
                if (i < lines.length - 1) await pressKey(page, "Enter");
            }
        },
        async press(key) {
            await run(`const el = doc.activeElement; doc.defaultView.focus(); el?.focus();`);
            await pressKey(page, key);
        },
        waitFor: (selector) => until(`(${shown})(d.querySelector(${JSON.stringify(selector)}))`, selector),
        until: (check) => until(`((doc) => ${check})(d)`, check),
        waitForText: (text) => until(`${byText(text)} !== null`, `"${text}"`),
        async scroll(selector, to) {
            await until(`d.querySelector(${JSON.stringify(selector)}) !== null`, selector);
            const top = to === "top" ? "0" : to === "bottom" ? "el.scrollHeight" : String(to);
            await run(`const el = doc.querySelector(${JSON.stringify(selector)}); el.scrollTo({ top: ${top}, behavior: "instant" });`);
        },
        evaluate: <T>(expression: string) => run<T>(`return await (${expression});`),
    };
}

const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;

/** presses a key as a keyboard would: "Enter", "Escape", or a chord like "Control+Shift+F" */
async function pressKey(page: Page, chord: string): Promise<void> {
    const parts = chord.split("+");
    const key = parts.pop()!;
    let modifiers = 0;
    for (const part of parts) {
        if (!(part in MODIFIERS)) throw new Error(`"${part}" in "${chord}" isn't a modifier (${Object.keys(MODIFIERS).join(", ")})`);
        modifiers |= MODIFIERS[part as keyof typeof MODIFIERS];
    }
    const named: Record<string, { code: string; keyCode: number; text?: string }> = {
        Enter: { code: "Enter", keyCode: 13, text: "\r" },
        Escape: { code: "Escape", keyCode: 27 },
        Tab: { code: "Tab", keyCode: 9, text: "\t" },
        Backspace: { code: "Backspace", keyCode: 8 },
    };
    const letter = /^[a-z0-9]$/i.test(key) ? { code: /\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), text: key } : undefined;
    const found = named[key] ?? letter;
    if (!found) throw new Error(`"${key}" isn't a key shotkit can press (${Object.keys(named).join(", ")}, a letter or a digit)`);
    // a chord with Control, Alt or Meta types nothing
    const text = modifiers & ~MODIFIERS.Shift ? undefined : found.text && modifiers & MODIFIERS.Shift ? found.text.toUpperCase() : found.text;
    const event = { key, code: found.code, windowsVirtualKeyCode: found.keyCode, modifiers };
    await page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}) });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

const panelFrame = (panelId: string, computerId: string) => `iframe[data-panel-key="${computerId}::${panelId}"]`;

/**
 * resolves once every document on the page has come to rest: fonts, the
 * pictures in view (one below the fold that loads lazily never does), what
 * moves, two frames drawn
 */
async function settle(page: Page): Promise<void> {
    await page.evaluate(`(async () => {
        const docs = [document, ...[...document.querySelectorAll("iframe")].map((f) => { try { return f.contentDocument; } catch { return null; } }).filter(Boolean)];
        const inView = (img) => { const r = img.getBoundingClientRect(); const v = img.ownerDocument.defaultView; return r.bottom > 0 && r.right > 0 && r.top < v.innerHeight && r.left < v.innerWidth; };
        const rest = (async () => {
            for (const doc of docs) {
                await doc.fonts.ready;
                await Promise.all([...doc.images].filter((img) => !img.complete && inView(img)).map((img) => new Promise((r) => { img.addEventListener("load", r); img.addEventListener("error", r); })));
                await Promise.allSettled(doc.getAnimations().filter((a) => !a.effect?.target?.matches?.("[data-paper-toast-time]") && a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished));
            }
        })();
        const late = new Promise((_, reject) => setTimeout(() => reject(new Error("The page didn't come to rest within ${WAIT_MS / 1000} s: " + docs.flatMap((d) => [...d.images].filter((i) => !i.complete && inView(i)).map((i) => "loading " + i.src.slice(0, 120))).concat(docs.flatMap((d) => d.getAnimations().filter((a) => a.playState === "running").map((a) => "moving " + (a.animationName ?? a.constructor.name)))).join(", "))), ${WAIT_MS}));
        await Promise.race([rest, late]);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
}

export async function openCamera(stage: Stage, options: { locale: string; now: number; timeZone: string }): Promise<Camera> {
    const chrome: Chrome = await launchChrome({ args: [`--lang=${options.locale}`, "--hide-scrollbars", "--font-render-hinting=none"] });
    let page: Page;
    try {
        page = await chrome.open("about:blank", { init: clockScript(options.now) });
        await page.send("Network.setUserAgentOverride", { userAgent: await page.evaluate<string>("navigator.userAgent"), acceptLanguage: options.locale });
        await page.send("Emulation.setLocaleOverride", { locale: options.locale });
        await page.send("Emulation.setTimezoneOverride", { timezoneId: options.timeZone });
        // the stage's registry serves screenshots over http on 127.0.0.1,
        // which the app's image policy refuses (Origami's are https)
        await page.send("Page.setBypassCSP", { enabled: true });
        await page.navigate(stage.signInUrl);
    } catch (err) {
        await chrome.close();
        throw err;
    }
    const app = makeFrame(page, null, "the app");

    // polled from here, not in the page: the shell may load itself again
    // as it starts (signing in does), which ends any wait inside it
    const ready = async () => {
        const deadline = Date.now() + WAIT_MS;
        for (;;) {
            const state = await page.evaluate<boolean>("Boolean(window.paperboardDev?.state().ready)").catch((err: Error) => {
                if (/navigated|context/i.test(err.message)) return false;
                throw err;
            });
            if (state) return;
            if (Date.now() > deadline) throw new Error(`Paperboard didn't finish loading; it shows: ${await page.evaluate<string>("document.body?.innerText.slice(0, 1500) ?? ''")}`);
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    };

    // signing in finishes on its own page; leaving it sooner signs nothing in
    try {
        await ready();
    } catch (err) {
        await chrome.close();
        throw err;
    }

    return {
        async take(found, theme, size = {}) {
            const width = size.width ?? found.scene.size?.width ?? DEFAULT_SIZE.width;
            const height = size.height ?? found.scene.size?.height ?? DEFAULT_SIZE.height;
            const scale = size.scale ?? found.scene.scale ?? 1;
            await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
            await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
            // every scene starts from a fresh load of Home, not the panel the last one left open
            await page.navigate(stage.origin + "/");
            await ready();
            await app.evaluate(`(async () => {
                window.paperboardDev.home();
                while (window.paperboardDev.state().panel !== null) await new Promise((r) => setTimeout(r, 50));
            })()`);
            let openPanelKey: string | null = null;
            const context: SceneContext = {
                locale: options.locale,
                theme,
                app,
                page,
                async openPanel(panelId = found.shots.panel, computerId = "local") {
                    if (!panelId) throw new Error(`${found.name} opens a panel without saying which (the app's scenes name it)`);
                    await app.evaluate(`window.paperboardDev.openPanel(${JSON.stringify(panelId)}, ${JSON.stringify(computerId)})`);
                    openPanelKey = panelFrame(panelId, computerId);
                    await app.waitFor(`${openPanelKey}:not([data-loading])`);
                    const frame = makeFrame(page, openPanelKey, panelId);
                    await frame.waitFor("body > *");
                    return frame;
                },
                async openHome() {
                    await app.evaluate(`window.paperboardDev.home({ raised: true })`);
                    // every tile has its widget in its card, or says why it can't (a tile waiting for
                    // its panel has no frame yet); a widget a panel serves is its own page,
                    // shown once it has drawn itself; a built-in one is busy until its
                    // first reading is in
                    await app.until(`doc.defaultView.paperboardDev.state().homeRaised && doc.querySelector("[data-home-item]") && !doc.querySelector('[data-home-status="waiting"], [aria-busy="true"]') && [...doc.querySelectorAll('[data-home-status="ok"]')].every((t) => t.querySelector(":scope > * > *")) && [...doc.querySelectorAll("iframe:not([data-panel-key])")].every((f) => getComputedStyle(f).opacity === "1" && f.contentDocument?.body?.innerText.trim())`);
                },
                async openSettings(section, computerId) {
                    await app.evaluate(`window.paperboardDev.openSettings(${JSON.stringify(section ?? "general")}, ${JSON.stringify(computerId)})`);
                },
                async openLibrary(panelId) {
                    await app.evaluate(`window.paperboardDev.openLibrary(${JSON.stringify(panelId)})`);
                },
                pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            };
            await found.scene.go?.(context).catch(async (err: Error) => {
                // what the page showed when the scene got stuck, for the one reading the error
                const shot = await page.send<{ data: string }>("Page.captureScreenshot", { format: "png" }).catch(() => null); // quiet: the scene's own error is the one thrown
                throw Object.assign(err, { screenshot: shot ? Buffer.from(shot.data, "base64") : undefined });
            });
            if (found.scene.frame === "panel") {
                if (!openPanelKey) throw new Error(`${found.name} is a panel shot, but it opened no panel`);
                // the panel's page alone, filling the window, as the store shows it: the app
                // around it is hidden, since its bars sit above the frame's layer
                await app.evaluate(`(() => { const f = document.querySelector(${JSON.stringify(openPanelKey)}); f.style.cssText += ";position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;border:0;border-radius:0"; for (let a = f; a.parentElement; a = a.parentElement) for (const other of a.parentElement.children) if (other !== a) other.style.visibility = "hidden"; })()`);
            }
            // the pointer out of the way, so nothing shows hovered
            await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: width - 1, y: height - 1 });
            await settle(page);
            const thrown = page.exceptions.splice(0);
            if (thrown.length > 0) throw new Error(`${found.name} threw in the page:\n${thrown.join("\n")}`);
            if (OWN_NAME && OWN_NAME.toLowerCase() !== STAGE_COMPUTER.toLowerCase()) {
                // the text of the shell and every page in it
                const shown = await page.evaluate<string>(`(() => { const texts = []; const read = (d) => { texts.push(d.body?.innerText ?? ""); for (const f of d.querySelectorAll("iframe")) if (f.contentDocument) read(f.contentDocument); }; read(document); return texts.join("\\n"); })()`);
                if (shown.toLowerCase().includes(OWN_NAME.toLowerCase())) throw new Error(`${found.name} shows this computer's name, "${OWN_NAME}": the stage's computer is ${STAGE_COMPUTER}`);
            }
            // whole pixels: 907 at 1.5 would round up to a 1361-wide picture
            const clip = { x: 0, y: 0, width: Math.floor(width * scale) / scale, height: Math.floor(height * scale) / scale, scale: 1 };
            const shot = await page.send<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, clip });
            return Buffer.from(shot.data, "base64");
        },
        close: () => chrome.close(),
    };
}
