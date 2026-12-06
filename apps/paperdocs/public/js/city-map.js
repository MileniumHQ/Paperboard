// The cover city's towers (Landing.tsx CityMap): a tap or keyboard focus
// opens a tower's mission (data-open) and closes the others; a second tap,
// a tap elsewhere or Escape closes it. Hover opens them in CSS alone. Each
// card is kept on screen when it opens: the dot stays on the icon, the card
// slides along, and it hangs below the icon when the topbar is in the way.
(() => {
    const MARGIN = 16;
    const spots = [...document.querySelectorAll("[data-city-map] [data-city-spot]")];
    if (!spots.length) return;

    // slide the card back inside the window if it would cross a side, and
    // hang it below the icon if above it would run under the topbar
    const keepOnScreen = (spot) => {
        const card = spot.querySelector("[data-city-card]");
        card.style.setProperty("--shift", "0px");
        spot.removeAttribute("data-below");
        const topbar = document.querySelector(".site-topbar__bar")?.getBoundingClientRect().bottom ?? 0;
        if (card.getBoundingClientRect().top < topbar + MARGIN) spot.setAttribute("data-below", "");
        const rect = card.getBoundingClientRect();
        const width = document.documentElement.clientWidth;
        const shift = rect.left < MARGIN ? MARGIN - rect.left : rect.right > width - MARGIN ? width - MARGIN - rect.right : 0;
        card.style.setProperty("--shift", `${Math.round(shift)}px`);
    };

    const setOpen = (spot, open) => {
        spot.toggleAttribute("data-open", open);
        spot.querySelector(".city-spot-target").setAttribute("aria-expanded", String(open));
        if (open) keepOnScreen(spot);
    };
    const open = (spot) => {
        for (const other of spots) if (other !== spot) setOpen(other, false);
        setOpen(spot, true);
    };
    const closeAll = () => {
        for (const spot of spots) setOpen(spot, false);
    };

    for (const spot of spots) {
        const target = spot.querySelector(".city-spot-target");
        // whether this tap began on an open tower, so the tap closes it;
        // focus from the same tap opens it first
        let wasOpen = false;
        target.addEventListener("pointerdown", () => {
            wasOpen = spot.hasAttribute("data-open");
        });
        target.addEventListener("click", (event) => {
            const tapped = event.detail > 0;
            if (spot.hasAttribute("data-open") && (!tapped || wasOpen)) setOpen(spot, false);
            else open(spot);
            wasOpen = false;
        });
        spot.addEventListener("focusin", () => open(spot));
        spot.addEventListener("focusout", (event) => {
            if (!spot.contains(event.relatedTarget)) setOpen(spot, false);
        });
        // a pointer on another tower takes over from a tapped one
        spot.addEventListener("pointerenter", (event) => {
            if (event.pointerType !== "mouse") return;
            for (const other of spots) if (other !== spot) setOpen(other, false);
            keepOnScreen(spot);
        });
    }

    document.addEventListener("pointerdown", (event) => {
        if (!(event.target instanceof Element) || !event.target.closest("[data-city-spot]")) closeAll();
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeAll();
    });
})();
