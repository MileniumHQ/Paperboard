import { createSignal, Show } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { PaperContextMenu, PaperContextMenuItem, PaperModal, PaperPopover } from "../index";

// jsdom has none, and a popover watches its size
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

const steps = () => Number(window.history.state?.paperuiPopup ?? 0);
// history moves some tasks after it's asked to, so each is waited for by what it leads to
const stepped = (count: number) => vi.waitFor(() => expect(steps()).toBe(count), { timeout: 3000 });
/** One Back, heard by the popups and followed by what they push. */
const browserBack = async () => {
    const heard = new Promise((done) => window.addEventListener("popstate", done, { once: true }));
    window.history.back();
    await heard;
};

afterEach(async () => {
    cleanup();
    await stepped(0);
});

/** Which page of this test's the document is on, under whatever popups. */
async function page(name: string) {
    window.history.pushState(null, "", `/${name}`);
}

test("the browser's Back closes a popup and stays on the page; closing it another way leaves no step behind", async () => {
    await page("before");
    await page("here");
    const [open, setOpen] = createSignal(false);
    render(() => (
        <PaperModal open={open()} title="Add widgets" onClose={() => setOpen(false)}>
            Text
        </PaperModal>
    ));
    setOpen(true);
    await stepped(1);
    await browserBack();
    expect([open(), steps(), location.pathname]).toEqual([false, 0, "/here"]);

    setOpen(true);
    await stepped(1);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await stepped(0);
    expect([open(), location.pathname]).toEqual([false, "/here"]);
    // nothing is in the way of the page before
    await browserBack();
    expect(location.pathname).toBe("/before");
});

test("Back closes one popup at a time, the top one first", async () => {
    await page("nested");
    const [dialog, setDialog] = createSignal(true);
    const [menu, setMenu] = createSignal(false);
    const [bubble, setBubble] = createSignal(false);
    render(() => (
        <>
            <PaperModal open={dialog()} title="Outer" onClose={() => setDialog(false)}>
                Text
            </PaperModal>
            <PaperPopover open={bubble()} anchor={document.body} onClose={() => setBubble(false)}>
                Text
            </PaperPopover>
            <PaperContextMenu open={menu()} onClose={() => setMenu(false)}>
                <PaperContextMenuItem>One</PaperContextMenuItem>
            </PaperContextMenu>
        </>
    ));
    await stepped(1);
    setBubble(true);
    await stepped(2);
    setMenu(true);
    await stepped(3);
    const open = () => [dialog(), bubble(), menu(), steps()];
    // nothing is added after a Back: every step is there from when its popup opened
    await browserBack();
    expect(open()).toEqual([true, true, false, 2]);
    await browserBack();
    expect(open()).toEqual([true, false, false, 1]);
    await browserBack();
    expect(open()).toEqual([false, false, false, 0]);
    expect(location.pathname).toBe("/nested");
});

test("a popup's inner page has a step of its own, so that two Backs close it without adding one", async () => {
    await page("inner");
    const [open, setOpen] = createSignal(true);
    const [inside, setInside] = createSignal(false);
    render(() => (
        <PaperModal open={open()} title="Add widgets" onBack={inside() ? () => setInside(false) : undefined} onClose={() => setOpen(false)}>
            Text
        </PaperModal>
    ));
    await stepped(1);
    setInside(true);
    await stepped(2);
    await browserBack();
    expect([inside(), open(), steps()]).toEqual([false, true, 1]);
    await browserBack();
    expect([open(), steps(), location.pathname]).toEqual([false, 0, "/inner"]);
});

test("a popup that stays open, or is only closed later, keeps a step", async () => {
    await page("stays");
    const [open, setOpen] = createSignal(true);
    let asked = 0;
    // as a panel's dialog, which its panel closes once it has heard
    render(() => (
        <PaperModal open={open()} title="Unsaved" onClose={() => asked++}>
            Text
        </PaperModal>
    ));
    await stepped(1);
    await browserBack();
    expect([asked, steps()]).toEqual([1, 0]);
    // it didn't close, so the step comes back
    await stepped(1);
    await browserBack();
    setOpen(false);
    // quiet: past the second after which a step would be put back, to see that none is
    await new Promise((done) => setTimeout(done, 1200));
    expect([asked, steps(), location.pathname]).toEqual([2, 0, "/stays"]);
});

test("going elsewhere from inside a popup stays there, and Back from it takes one press", async () => {
    await page("from");
    const [open, setOpen] = createSignal(true);
    render(() => (
        <Show when={open()}>
            <PaperModal
                open
                title="Menu"
                onClose={() => {
                    setOpen(false);
                    window.history.pushState(null, "", "/elsewhere");
                }}
            >
                Text
            </PaperModal>
        </Show>
    ));
    await stepped(1);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(location.pathname).toBe("/elsewhere");
    // over the step that was left behind, to the page it came from
    window.history.back();
    await vi.waitFor(() => expect([location.pathname, steps()]).toEqual(["/from", 0]));
});
