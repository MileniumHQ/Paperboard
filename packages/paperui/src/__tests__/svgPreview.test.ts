import { afterEach, expect, test, vi } from "vitest";
import { pictureAddress } from "../templates/PaperPreview/viewers/picture";

afterEach(() => vi.unstubAllGlobals());

const serve = (type: string) => vi.stubGlobal("fetch", async () => ({ blob: async () => new Blob(["<svg/>"], { type }) }));
const signal = () => new AbortController().signal;

test("an SVG's untyped bytes are drawn from a data: address, never a page's blob: one", async () => {
    serve("application/octet-stream");
    expect(await pictureAddress("blob:x", "Logo.SVG", signal())).toBe(`data:image/svg+xml;base64,${btoa("<svg/>")}`);
});

test("anything else is drawn from where it is", async () => {
    serve("image/png");
    expect(await pictureAddress("blob:x", "logo.svg", signal())).toBe("blob:x");
    expect(await pictureAddress("blob:x", "photo.png", signal())).toBe("blob:x");
    expect(await pictureAddress("https://example.com/logo.svg", "logo.svg", signal())).toBe("https://example.com/logo.svg");
});
