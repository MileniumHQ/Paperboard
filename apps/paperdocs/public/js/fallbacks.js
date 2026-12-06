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
// <html>. style.css then drops the film-grain overlay and makes the glass
// solid, and data-paperui-blur="off" (PaperUI's effects.css) drops every blur:
// the two costliest layers to repaint while scrolling. It holds for the rest
// of the visit.
(() => {
    const KEY = "paperdocs-lite";
    // a frame slower than this at the 75th percentile is under 25 fps
    const SLOW_MS = 40;
    const SAMPLES = 30;
    const root = document.documentElement;
    const lite = () => {
        root.setAttribute("data-lite", "");
        root.setAttribute("data-paperui-blur", "off");
    };
    const goLite = () => {
        lite();
        try {
            sessionStorage.setItem(KEY, "1");
        } catch {
            // quiet: without storage the next page times its own first scroll
        }
    };
    try {
        if (sessionStorage.getItem(KEY) === "1") {
            lite();
            return;
        }
    } catch {
        // quiet: without storage this page times its own first scroll
    }

    const frames = [];
    // whether the page scrolled since the last frame, and when it last did
    let moved = false;
    let scrolled = 0;
    let last = 0;
    let running = false;
    // frames only while the page is scrolling, since a still page draws
    // nothing. A scroll starts the loop, and its first callback, which runs
    // in the same frame as the scroll event, only marks the time; each frame
    // after that counts. The loop stops at the first frame with no scroll
    // during it or in the 150 ms before, and the next scroll starts it again
    // until it has its samples.
    const sample = (now) => {
        if (last) frames.push(now - last);
        if (frames.length >= SAMPLES) {
            removeEventListener("scroll", onScroll);
            const sorted = frames.sort((a, b) => a - b);
            if (sorted[Math.floor(sorted.length * 0.75)] > SLOW_MS) goLite();
            return;
        }
        if (!moved && now - scrolled >= 150) {
            running = false;
            last = 0;
            return;
        }
        moved = false;
        last = now;
        requestAnimationFrame(sample);
    };
    const onScroll = () => {
        moved = true;
        scrolled = performance.now();
        if (running) return;
        running = true;
        requestAnimationFrame(sample);
    };
    addEventListener("scroll", onScroll, { passive: true });
})();
