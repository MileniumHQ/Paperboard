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
        <PaperButton icon title="Save" busy={busy()} done={done()} doneLabel="Saved" onClick={onClick}>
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
    expect(glyph()).toContain("check");
    // the check sits in its own span, never a direct icon child the marked button hides
    expect(button.querySelector("[class*='PaperIcon']")).not.toBeNull();
    expect(button.querySelector(":scope > [class*='PaperIcon']")).toBeNull();
    // a screen reader hears it too
    expect(button.querySelector("[aria-live='polite']")?.textContent).toBe("Saved");

    vi.advanceTimersByTime(1500);
    expect(glyph()).toBe("save");
});

test("a run that went through inside the loader's minimum, then a run that failed, shows no check", () => {
    const [busy, setBusy] = createSignal(false);
    const [done, setDone] = createSignal(false);
    render(() => (
        <PaperButton icon title="Save" busy={busy()} done={done()}>
            save
        </PaperButton>
    ));
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    setBusy(true);
    setDone(true);
    setBusy(false);
    // the next run starts while the loader still holds, and fails
    vi.advanceTimersByTime(200);
    setDone(false);
    setBusy(true);
    setBusy(false);
    vi.advanceTimersByTime(600);
    expect(button.textContent).toBe("save");
});

test("a busy link can't be followed", () => {
    render(() => (
        <PaperButton href="https://example.com" busy>
            Open
        </PaperButton>
    ));
    const link = screen.getByText("Open").closest("a");
    expect(link?.getAttribute("href")).toBeNull();
    expect(link?.getAttribute("aria-disabled")).toBe("true");
});

test("a done that is already true when the button is made doesn't show", () => {
    render(() => (
        <PaperButton icon title="Save" done>
            save
        </PaperButton>
    ));
    expect(screen.getByRole("button", { name: "Save" }).textContent).toBe("save");
});
