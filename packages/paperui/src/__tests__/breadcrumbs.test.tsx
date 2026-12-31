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

test("the places between, behind \"…\" on a phone, each go back to theirs unless they can't be left for", () => {
    const went: number[] = [];
    render(() => <PaperBreadcrumbs title="Drive" crumbs={["Docs", "Notes", "Today"]} onSelect={(index) => went.push(index)} canSelect={(index) => index !== 0} />);
    fireEvent.click(screen.getByRole("button", { name: "Places between" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Docs" }));
    expect(went).toEqual([]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Notes" }));
    expect(went).toEqual([1]);
    expect(screen.queryByRole("menuitem")).toBeNull();
});

test("a place that's left fades and is gone, and one that's named anew stays the same", () => {
    const [crumbs, setCrumbs] = createSignal(["My server", "Players"]);
    render(() => <PaperBreadcrumbs title="Game Server" crumbs={crumbs()} />);
    const players = screen.getByText("Players");
    setCrumbs(["My server", "Backups"]);
    expect(screen.getByText("Backups")).toBe(players);
    setCrumbs([]);
    const leaving = screen.getByText("My server").closest("[aria-hidden]")!;
    expect(leaving).not.toBeNull();
    fireEvent.animationEnd(leaving);
    expect(screen.queryByText("My server")).toBeNull();
    expect(screen.queryByText("Backups")).toBeNull();
});
