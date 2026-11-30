/** Whether motion is off for an element: by the system's setting, or by an ancestor's data-paperui-motion. */
export function prefersReducedMotion(el?: Element): boolean {
    if (el?.closest('[data-paperui-motion="reduced"]')) return true;
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}
