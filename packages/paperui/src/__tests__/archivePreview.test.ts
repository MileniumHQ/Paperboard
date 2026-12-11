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

describe("openFolders", () => {
    test("opens the folders of the folder it moves to, not only the first", async () => {
        const { render } = await import("solid-js/web");
        const { createComponent, createSignal } = await import("solid-js");
        const { PaperFileView } = await import("../components/PaperFileView");
        for (const observer of ["ResizeObserver", "IntersectionObserver"]) vi.stubGlobal(observer, class { observe() {} unobserve() {} disconnect() {} });
        const entry = (name: string, kind: "file" | "folder", parent: string) => ({ name, kind, path: parent ? `${parent}/${name}` : name });
        const tree: Record<string, ReturnType<typeof entry>[]> = {
            "": [entry("one", "folder", ""), entry("two", "folder", "")],
            one: [entry("one-inside", "folder", "one")],
            "one/one-inside": [entry("one.txt", "file", "one/one-inside")],
            two: [entry("two-inside", "folder", "two")],
            "two/two-inside": [entry("two.txt", "file", "two/two-inside")],
        };
        const [folder, setFolder] = createSignal("one");
        // a listing that takes a moment, so the new folder lists while the old one is still on screen
        const list = async (path: string) => {
            // quiet: a listing that is slow on purpose, to move on while the last folder is still on screen
            await new Promise((resolve) => setTimeout(resolve, 20));
            return tree[path] ?? [];
        };
        const host = document.body.appendChild(document.createElement("div"));
        const dispose = render(() => createComponent(PaperFileView, { "aria-label": "Files", get folder() { return folder(); }, mode: "list", openFolders: true, list, selection: [], onSelectionChange: () => {}, onOpen: () => {} }), host);
        try {
            await vi.waitFor(() => expect(host.textContent).toContain("one-inside"));
            setFolder("");
            await vi.waitFor(() => expect(host.textContent).toContain("two-inside"));
            // moving on, what the new folder holds is open too, however deep
            await vi.waitFor(() => expect(host.textContent).toContain("one.txt"));
            await vi.waitFor(() => expect(host.textContent).toContain("two.txt"));
        } finally {
            dispose();
            host.remove();
            vi.unstubAllGlobals();
        }
    });

    test("stops opening the folders of one it has left", async () => {
        const { render } = await import("solid-js/web");
        const { createComponent, createSignal } = await import("solid-js");
        const { PaperFileView } = await import("../components/PaperFileView");
        for (const observer of ["ResizeObserver", "IntersectionObserver"]) vi.stubGlobal(observer, class { observe() {} unobserve() {} disconnect() {} });
        const entry = (name: string, kind: "file" | "folder", parent: string) => ({ name, kind, path: parent ? `${parent}/${name}` : name });
        const tree: Record<string, ReturnType<typeof entry>[]> = {
            one: [entry("inside", "folder", "one")],
            "one/inside": [entry("deep", "folder", "one/inside")],
            "one/inside/deep": [entry("one.txt", "file", "one/inside/deep")],
            two: [entry("two.txt", "file", "two")],
        };
        const asked: string[] = [];
        // the listing of one/inside is held back until the view has moved to two
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        const list = async (path: string) => {
            asked.push(path);
            if (path === "one/inside") await held;
            return tree[path] ?? [];
        };
        const [folder, setFolder] = createSignal("one");
        const host = document.body.appendChild(document.createElement("div"));
        const dispose = render(() => createComponent(PaperFileView, { "aria-label": "Files", get folder() { return folder(); }, mode: "list", openFolders: true, list, selection: [], onSelectionChange: () => {}, onOpen: () => {} }), host);
        try {
            await vi.waitFor(() => expect(asked).toContain("one/inside"));
            setFolder("two");
            await vi.waitFor(() => expect(host.textContent).toContain("two.txt"));
            release();
            // let the late listing land
            await vi.waitFor(() => expect(host.textContent).toContain("two.txt"));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 50)); // quiet: nothing is observable to wait for, since the point is that nothing more happens
            expect(asked).not.toContain("one/inside/deep");
        } finally {
            dispose();
            host.remove();
            vi.unstubAllGlobals();
        }
    });
});
