import { render, screen, waitFor } from "@solidjs/testing-library";
import { expect, test } from "vitest";
import { PaperButton, PaperCheckbox, PaperInput, PaperModal } from "../index";

test("an opening dialog focuses its first field and selects the text in it, so typing replaces it", async () => {
    render(() => (
        <PaperModal open title="Rename" onClose={() => {}}>
            <PaperCheckbox label="Keep a copy" />
            <PaperInput aria-label="Name" value="Old name" />
            <PaperInput aria-label="Note" value="Other" />
        </PaperModal>
    ));
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, "Old name".length]);
});

test("what asks for focus gets it before the first field", async () => {
    render(() => (
        <PaperModal open title="Delete" onClose={() => {}}>
            <PaperInput aria-label="Reason" value="" />
            <PaperButton autofocus>Delete</PaperButton>
        </PaperModal>
    ));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete" })));
});

test("a dialog with no field focuses itself", async () => {
    render(() => (
        <PaperModal open title="About" onClose={() => {}}>
            Text
        </PaperModal>
    ));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
});
