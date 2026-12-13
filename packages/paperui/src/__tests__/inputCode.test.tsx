import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test } from "vitest";
import { PaperInput } from "../index";

function codeField() {
    const [code, setCode] = createSignal("");
    render(() => <PaperInput label="Code" codeLength={6} value={code()} onInput={(e) => setCode(e.currentTarget.value)} />);
    return { field: screen.getByLabelText("Code") as HTMLInputElement, code };
}

test("a pasted code keeps its digits whatever separates them", () => {
    for (const pasted of ["123 456", "123-456", " 12 34 56 ", "1-2-3-4-5-6-7"]) {
        const { field, code } = codeField();
        field.focus();
        fireEvent.paste(field, { clipboardData: { getData: () => pasted } });
        expect(field.value).toBe("123456");
        expect(code()).toBe("123456");
        document.body.innerHTML = "";
    }
});

test("a code field is one numeric, autofillable input of its length", () => {
    const { field } = codeField();
    expect(field.getAttribute("inputmode")).toBe("numeric");
    expect(field.getAttribute("autocomplete")).toBe("one-time-code");
    expect(field.maxLength).toBe(6);
    // autofill can bring a dash: the field keeps the digits
    field.value = "987-654";
    fireEvent.input(field);
    expect(field.value).toBe("987654");
});

test("an ordinary field keeps the attributes it was given", () => {
    render(() => <PaperInput label="Name" maxLength={64} inputmode="text" autocomplete="name" />);
    const field = screen.getByLabelText("Name") as HTMLInputElement;
    expect(field.maxLength).toBe(64);
    expect(field.getAttribute("inputmode")).toBe("text");
    expect(field.getAttribute("autocomplete")).toBe("name");
    expect(field.hasAttribute("pattern")).toBe(false);
});
