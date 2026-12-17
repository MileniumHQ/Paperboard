import { beforeEach, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { PaperImage } from "../components/PaperImage";

// the larger view sizes itself to the screen
beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

test("a press opens the image larger, and Escape puts it away", async () => {
    render(() => <PaperImage src={PIXEL} alt="Team photo" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Team photo/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    // it fades out before it leaves the page
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("an image that can't be drawn says so, and a new address tries again", () => {
    const [src, setSrc] = createSignal("broken.png");
    const errors: string[] = [];
    render(() => <PaperImage src={src()} alt="Team photo" onError={(m) => errors.push(m)} />);
    fireEvent.error(screen.getByRole("img", { name: "Team photo" }));
    expect(screen.getByRole("img", { name: /Team photo/ }).tagName).toBe("SPAN");
    expect(errors).toHaveLength(1);
    setSrc(PIXEL);
    expect(screen.getByRole("img", { name: "Team photo" }).tagName).toBe("IMG");
});
