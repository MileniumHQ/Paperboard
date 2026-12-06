// The marketing pages' fallbacks, run from the head so they are in place
// before anything below them loads.
//
// A picture that fails to load (a blocked host, a dropped connection) keeps
// its box, which every image reserves from its size, and hides its browser's
// broken-image mark; its alt text still reads to a screen reader.
document.addEventListener(
    "error",
    (event) => {
        if (event.target instanceof HTMLImageElement) event.target.dataset.failed = "";
    },
    true,
);

// A machine too slow to paint them: the first scroll is timed, and if most
// frames take far longer than a screen's refresh, the page sets data-lite on
// <html>. style.css then drops the film-grain overlay and the glass blur, the
// two costliest layers to repaint while scrolling, and makes the glass solid
// instead. It holds for the rest of the visit.
(() => {
    const KEY = "paperdocs-lite";
    // a frame slower than this at the 75th percentile is under 25 fps
    const SLOW_MS = 40;
    const SAMPLES = 30;
    const root = document.documentElement;
    const goLite = () => {
        root.setAttribute("data-lite", "");
        try {
            sessionStorage.setItem(KEY, "1");
        } catch {
            // quiet: without storage the next page times its own first scroll
        }
    };
    try {
        if (sessionStorage.getItem(KEY) === "1") {
            root.setAttribute("data-lite", "");
            return;
        }
    } catch {
        // quiet: without storage this page times its own first scroll
    }

    const frames = [];
    let scrolled = 0;
    let last = 0;
    let running = false;
    const sample = (now) => {
        // only frames while the page is scrolling: a still page draws nothing
        if (last && now - scrolled < 150) frames.push(now - last);
        last = now;
        if (frames.length < SAMPLES) {
            requestAnimationFrame(sample);
            return;
        }
        removeEventListener("scroll", onScroll);
        const sorted = frames.sort((a, b) => a - b);
        if (sorted[Math.floor(sorted.length * 0.75)] > SLOW_MS) goLite();
    };
    const onScroll = () => {
        scrolled = performance.now();
        if (running) return;
        running = true;
        requestAnimationFrame(sample);
    };
    addEventListener("scroll", onScroll, { passive: true });
})();
