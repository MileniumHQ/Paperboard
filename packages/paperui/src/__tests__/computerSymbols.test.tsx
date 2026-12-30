import { render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test } from "vitest";
import { PaperAvatar } from "../components/PaperAvatar";
import { Glyph } from "../components/PaperFileView/Glyph";
import { PaperComputerSelect, type PaperComputerOption } from "../paperboard/PaperComputerSelect";

test("PaperComputerSelect renders Material icons, emoji and monograms and updates reactively", () => {
    const [computers, setComputers] = createSignal<PaperComputerOption[]>([
        { id: "a", name: "Studio", icon: "laptop_mac", status: "connected" },
        { id: "b", name: "Foxbox", icon: "emoji:🦊", status: "connected" },
        { id: "c", name: "Rack", icon: "monogram:PB", status: "connected" },
    ]);
    const { container } = render(() => (
        <PaperComputerSelect computers={computers()} value="b" onValueChange={() => {}} />
    ));

    // trigger shows the selected computer's emoji without the "emoji:" prefix
    const trigger = container.querySelector("button")!;
    expect(trigger.textContent).toContain("🦊");
    expect(trigger.textContent).not.toContain("emoji:");

    // menu options show all three symbol kinds properly decoded
    const options = Array.from(document.querySelectorAll('[role="option"]'));
    expect(options.map((el) => el.textContent)).toEqual([
        expect.stringContaining("laptop_mac"),
        expect.stringContaining("🦊"),
        expect.stringContaining("PB"),
    ]);
    for (const option of options) {
        expect(option.textContent).not.toContain("emoji:");
        expect(option.textContent).not.toContain("monogram:");
    }

    // reactive update: changing the selected computer's icon updates trigger and option
    setComputers((list) => list.map((c) => (c.id === "b" ? { ...c, icon: "monogram:FX" } : c)));
    expect(trigger.textContent).toContain("FX");
    expect(trigger.textContent).not.toContain("monogram:");
});

test("PaperFileView Glyph renders folder symbols for Material icons, emoji, monograms and default folder", () => {
    const near = () => () => {};
    const cases: { icon?: string; expected: string }[] = [
        { icon: undefined, expected: "folder" },
        { icon: "dns", expected: "dns" },
        { icon: "emoji:🦊", expected: "🦊" },
        { icon: "monogram:PB", expected: "PB" },
    ];
    for (const { icon, expected } of cases) {
        const { container, unmount } = render(() => (
            <Glyph entry={{ name: "Home", path: "", kind: "folder", icon }} size={32} near={near} />
        ));
        expect(container.textContent).toBe(expected);
        unmount();
    }
});

test("PaperAvatar draws what the symbol picker gives", () => {
    for (const [symbol, drawn] of [["dns", "dns"], ["emoji:🦊", "🦊"], ["monogram:PB", "PB"], [undefined, "person"]]) {
        const { container } = render(() => <PaperAvatar fallbackIcon={symbol} />);
        expect(container.textContent).toBe(drawn);
    }
});
