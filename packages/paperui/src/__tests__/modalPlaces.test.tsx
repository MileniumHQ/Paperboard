import { createSignal, Show } from "solid-js";
import { render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { PaperModal } from "../index";

test("going to another place in a dialog keeps focus in it when what had focus goes away", async () => {
    const [place, setPlace] = createSignal<string | undefined>();
    render(() => (
        <PaperModal open title="Library" crumbs={place() ? [place()!] : undefined}>
            <Show when={!place()} fallback={<input aria-label="Kept" />}>
                <button type="button" onClick={() => setPlace("Notes")}>Open Notes</button>
            </Show>
        </PaperModal>
    ));
    // the dialog takes focus as it opens, a frame later
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
    const button = screen.getByText("Open Notes");
    button.focus();
    button.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
    // focus that holds is left alone
    const field = screen.getByLabelText("Kept");
    field.focus();
    setPlace("Terminal");
    // the dialog looks a frame after the change
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(document.activeElement).toBe(field);
});
