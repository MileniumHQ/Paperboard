import { createSignal } from "solid-js";
import { render } from "@solidjs/testing-library";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { PAGE_CRUMBS_EVENT, PaperModal, type PageCrumbsDetail } from "../index";

// its own file: no place has been made in this document yet
const parent = vi.spyOn(window, "parent", "get");
let back: boolean | undefined;
const hear = (event: Event) => (back = (event as CustomEvent<PageCrumbsDetail>).detail.back);
beforeAll(() => {
    parent.mockReturnValue({} as Window);
    window.addEventListener(PAGE_CRUMBS_EVENT, hear);
});
afterAll(() => {
    window.removeEventListener(PAGE_CRUMBS_EVENT, hear);
    parent.mockRestore();
});

test("a dialog in a panel without places tells the shell its Back closes it", async () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
        <PaperModal open={open()} title="Dialog" onClose={() => setOpen(false)}>
            Text
        </PaperModal>
    ));
    setOpen(true);
    await Promise.resolve();
    expect(back).toBe(true);
    window.dispatchEvent(new Event("paperboard:back", { cancelable: true }));
    await Promise.resolve();
    expect([open(), back]).toEqual([false, false]);
});
