import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test, vi } from "vitest";
import { PaperInput } from "../components/PaperInput";
import { PaperModal } from "../components/PaperModal";
import { dismissToast, shownToasts } from "../utils/toasts";

const hex = (...channels: number[]) => "#" + channels.map((byte) => byte.toString(16).padStart(2, "0")).join("");

function clearAllToasts() {
    for (const toast of [...shownToasts()]) dismissToast(toast.id);
}

test("unlisted but valid emoji resolve to a generic name without showing an error toast", async () => {
    clearAllToasts();
    for (const value of ["emoji:🫠", "emoji:🇨🇦", "emoji:❤"]) {
        const { unmount } = render(() => <PaperInput type="symbol" label="Badge" value={value} />);
        const trigger = screen.getByRole("combobox", { name: "Badge" });
        await waitFor(() => expect(trigger.textContent).toContain("Emoji"));
        expect(trigger.getAttribute("aria-invalid")).toBeNull();
        expect(shownToasts()).toHaveLength(0);
        unmount();
    }
});

test("known icon names resolve to their friendly name and unknown icon names mark the field invalid", async () => {
    const valid = render(() => <PaperInput type="symbol" label="Known" value="laptop_mac" />);
    const knownTrigger = screen.getByRole("combobox", { name: "Known" });
    await waitFor(() => expect(knownTrigger.textContent).toContain("Laptop mac"));
    expect(knownTrigger.getAttribute("aria-invalid")).toBeNull();
    valid.unmount();

    const invalid = render(() => <PaperInput type="symbol" label="Unknown" value="nope_nope" />);
    const unknownTrigger = screen.getByRole("combobox", { name: "Unknown" });
    await waitFor(() => expect(unknownTrigger.getAttribute("aria-invalid")).toBe("true"));
    expect(invalid.container.querySelector('[data-invalid="true"]')).toBeTruthy();
    expect(unknownTrigger.textContent).toBe("nope_nope");
    expect(unknownTrigger.querySelector('[aria-hidden="true"]')).toBeNull();
    invalid.unmount();
});

test("a picker inside a PaperModal owns Escape and Tab without closing the modal or yanking focus", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
        const green = hex(5, 154, 70);
        const red = hex(230, 41, 63);
        const [modalOpen, setModalOpen] = createSignal(true);
        render(() => (
            <PaperModal open={modalOpen()} title="Settings" onClose={() => setModalOpen(false)}>
                <PaperInput type="color" label="Accent" defaultValue={green} presets={[green, red]} />
                <button type="button">Done</button>
            </PaperModal>
        ));
        const trigger = screen.getByRole("combobox", { name: "Accent" });
        fireEvent.click(trigger);

        const popover = document.querySelector<HTMLElement>("[data-paper-popover]")!;
        expect(popover).toBeTruthy();
        const sliders = screen.getAllByRole("slider");
        sliders[0]!.focus();
        expect(document.activeElement).toBe(sliders[0]);

        // Shift+Tab from the first focusable in the popover wraps to the last focusable in the popover
        fireEvent.keyDown(sliders[0]!, { key: "Tab", shiftKey: true });
        expect(popover.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(sliders[0]);

        // Tab from the last focusable in the popover wraps back to the first
        fireEvent.keyDown(document.activeElement!, { key: "Tab" });
        expect(document.activeElement).toBe(sliders[0]);

        // Escape closes only the picker, keeping the modal open and restoring focus to the trigger
        fireEvent.keyDown(sliders[0]!, { key: "Escape" });
        expect(document.querySelector("[data-paper-popover]")).toBeNull();
        expect(modalOpen()).toBe(true);
        expect(document.activeElement).toBe(trigger);

        // A second Escape now closes the modal
        fireEvent.keyDown(trigger, { key: "Escape" });
        expect(modalOpen()).toBe(false);
    } finally {
        vi.unstubAllGlobals();
    }
});
