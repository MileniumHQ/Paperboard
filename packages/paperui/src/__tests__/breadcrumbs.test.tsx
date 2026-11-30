import { expect, test } from "vitest";
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { PaperBreadcrumbs } from "../index";

test("a crumb that moves along the trail goes back to where it is now", () => {
    const [crumbs, setCrumbs] = createSignal(["Docs", "Notes"]);
    const went: number[] = [];
    render(() => <PaperBreadcrumbs title="Drive" crumbs={crumbs()} onSelect={(index) => went.push(index)} />);
    expect(screen.queryByRole("button", { name: "Notes" })).toBeNull();
    setCrumbs(["Docs", "Notes", "Today"]);
    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    setCrumbs(["Notes", "Today"]);
    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    setCrumbs(["Notes"]);
    expect(screen.queryByRole("button", { name: "Notes" })).toBeNull();
    expect(went).toEqual([1, 0]);
});
