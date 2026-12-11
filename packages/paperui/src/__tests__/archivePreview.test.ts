import { describe, expect, test, vi } from "vitest";
import { previewKind, previewKindLabel } from "../components/PaperPreview/kinds";
import { paperFileViewKind } from "../components/PaperFileView/files";
import { buildZip } from "./helpers/zipBuilder";

describe("archive files", () => {
    test("preview as archives, whatever the media type, and keep their symbol", () => {
        for (const name of ["backup.zip", "BACKUP.ZIP", "a.7z", "a.tar", "a.tar.gz", "a.tgz", "a.tar.xz", "a.txz", "a.tar.bz2", "a.tbz2", "a.tbz"]) expect(previewKind(name), name).toBe("archive");
        expect(previewKind("x", "application/x-zip-compressed")).toBe("archive");
        expect(previewKind("x", "application/x-tar")).toBe("archive");
        expect(previewKindLabel("archive")).toBe("Archive");
        expect(paperFileViewKind({ name: "a.tar.xz", kind: "file" })).toMatchObject({ icon: "folder_zip", label: "Archive" });
        // a compressed file that isn't a tar, and formats nothing here reads, are still only a card; and a model that is a zip stays a model
        for (const name of ["notes.txt.gz", "a.xz", "a.bz2", "a.rar"]) expect(previewKind(name), name).toBeNull();
        expect(previewKind("scene.usdz")).toBe("model");
    });
});

describe("a zip in PaperPreview", () => {
    test("shows its entries in a file view with its folders open, not a card", async () => {
        const { render } = await import("solid-js/web");
        const { PaperPreview } = await import("../components/PaperPreview");
        const archive = new Blob([buildZip([{ name: "docs/readme.txt", data: "hello from inside" }])]);
        vi.stubGlobal("fetch", async () => ({ ok: true, blob: async () => archive }));
        // jsdom has no layout: the view only needs to be able to ask for its width and what is on screen
        for (const observer of ["ResizeObserver", "IntersectionObserver"]) vi.stubGlobal(observer, class { observe() {} unobserve() {} disconnect() {} });
        const host = document.body.appendChild(document.createElement("div"));
        const dispose = render(() => PaperPreview({ src: "blob:zip", name: "backup.zip" }), host);
        try {
            await vi.waitFor(() => expect(host.querySelector('[aria-label="Contents of backup.zip"]')?.textContent ?? "").toContain("docs"));
            // its folders start open, so what is in them is already there
            await vi.waitFor(() => expect(host.textContent).toContain("readme.txt"));
            expect(host.querySelector('[aria-label="Close docs"]')).not.toBeNull();
            // and one closed stays closed
            host.querySelector<HTMLElement>('[aria-label="Close docs"]')!.click();
            await vi.waitFor(() => expect(host.textContent).not.toContain("readme.txt"));
            host.querySelector<HTMLElement>('[aria-label="Open docs here"]')!.click();
            await vi.waitFor(() => expect(host.textContent).toContain("readme.txt"));
        } finally {
            dispose();
            host.remove();
            vi.unstubAllGlobals();
        }
    });
});
