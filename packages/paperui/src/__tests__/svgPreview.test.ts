import { afterEach, expect, test, vi } from "vitest";
import { readPicture } from "../components/PaperPreview/viewers/picture";

afterEach(() => vi.unstubAllGlobals());

const serve = (type: string) => vi.stubGlobal("fetch", async () => ({ blob: async () => new Blob(["<svg/>"], { type }) }));
const signal = () => new AbortController().signal;

test("an SVG's untyped bytes are drawn from a data: address, never a page's blob: one", async () => {
    serve("application/octet-stream");
    expect(await readPicture("blob:x", "Logo.SVG", signal())).toEqual({ src: `data:image/svg+xml;base64,${btoa("<svg/>")}`, svg: true });
});

test("anything else is drawn from where it is", async () => {
    serve("image/svg+xml");
    expect(await readPicture("blob:x", "logo.svg", signal())).toEqual({ src: "blob:x", svg: true });
    serve("image/png");
    expect(await readPicture("blob:x", "logo.svg", signal())).toEqual({ src: "blob:x", svg: false });
    expect(await readPicture("blob:x", "photo.png", signal())).toEqual({ src: "blob:x", svg: false });
    expect(await readPicture("https://example.com/logo.svg", "logo.svg", signal())).toEqual({ src: "https://example.com/logo.svg", svg: true });
});
