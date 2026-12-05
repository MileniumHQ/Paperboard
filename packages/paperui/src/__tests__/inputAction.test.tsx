import { render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test } from "vitest";
import { PaperButton, PaperInput } from "../index";

test("an action that comes and goes keeps the field, its value and its error", () => {
    const [shown, setShown] = createSignal(false);
    render(() => (
        <PaperInput label="Folder" value="/data" error="Choose an empty folder." action={shown() ? <PaperButton>Choose</PaperButton> : undefined} />
    ));
    const field = screen.getByLabelText("Folder") as HTMLInputElement;
    for (const on of [true, false, true, false, true]) {
        setShown(on);
        expect(screen.queryByRole("button", { name: "Choose" }) !== null).toBe(on);
        // the same input, not one rebuilt
        expect(screen.getByLabelText("Folder")).toBe(field);
        expect(field.value).toBe("/data");
        expect(screen.getByText("Choose an empty folder.")).toBeTruthy();
    }
});
