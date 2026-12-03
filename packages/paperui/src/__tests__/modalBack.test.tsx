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
