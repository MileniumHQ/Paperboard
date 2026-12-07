import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, test } from "vitest";
import { PaperModal } from "../index";

const systemBack = () => {
    const event = new Event("paperboard:back", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
};

test("the system's Back leaves a dialog's inner page first, then the dialog; Escape closes it from either", () => {
    const [inner, setInner] = createSignal(true);
    let closed = 0;
    render(() => (
        <PaperModal open title="Library" onClose={() => closed++} onBack={inner() ? () => setInner(false) : undefined}>
            Text
        </PaperModal>
    ));
    expect(systemBack()).toBe(true);
    expect([inner(), closed]).toEqual([false, 0]);
    expect(systemBack()).toBe(true);
    expect(closed).toBe(1);
    setInner(true);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect([inner(), closed]).toEqual([true, 2]);
});

test("Escape a control in the dialog already used leaves the dialog open", () => {
    let closed = 0;
    render(() => (
        <PaperModal open title="Files" onClose={() => closed++}>
            <div role="listbox" tabIndex={0} onKeyDown={(e) => e.key === "Escape" && e.preventDefault()} />
        </PaperModal>
    ));
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(closed).toBe(0);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(closed).toBe(1);
});

test("the second click of a double-click that opened a dialog does nothing in it; a click of its own does", () => {
    let picked = 0;
    let closed = 0;
    render(() => (
        <PaperModal open title="New server" onClose={() => closed++}>
            <button type="button" onClick={() => picked++}>Counter-Strike 2</button>
        </PaperModal>
    ));
    const item = screen.getByText("Counter-Strike 2");
    // the rest of the double-click that opened it, landing on what's now under the pointer
    fireEvent.click(item, { detail: 2 });
    fireEvent.click(screen.getByRole("dialog").parentElement!, { detail: 2 });
    expect([picked, closed]).toEqual([0, 0]);
    fireEvent.click(item, { detail: 1 });
    expect(picked).toBe(1);
});
