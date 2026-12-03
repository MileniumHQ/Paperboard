import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { render, screen } from "@solidjs/testing-library";
import { PaperButton } from "../index";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("a busy button can't be pressed and holds its loader a moment; done then shows the check and goes back", () => {
    const [busy, setBusy] = createSignal(false);
    const [done, setDone] = createSignal(false);
    const onClick = vi.fn();
    render(() => (
        <PaperButton icon title="Save" busy={busy()} done={done()} onClick={onClick}>
            save
        </PaperButton>
    ));
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    const glyph = () => button.textContent;
    expect(glyph()).toBe("save");

    setBusy(true);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(glyph()).not.toContain("save");

    // a quick action: the work ends at once, the loader stays
    setDone(true);
    setBusy(false);
    expect(button.disabled).toBe(true);
    expect(glyph()).not.toContain("check");

    vi.advanceTimersByTime(600);
    expect(button.disabled).toBe(false);
    expect(glyph()).toBe("check");

    vi.advanceTimersByTime(1500);
    expect(glyph()).toBe("save");
});

test("a done that is already true when the button is made doesn't show", () => {
    render(() => (
        <PaperButton icon title="Save" done>
            save
        </PaperButton>
    ));
    expect(screen.getByRole("button", { name: "Save" }).textContent).toBe("save");
});
