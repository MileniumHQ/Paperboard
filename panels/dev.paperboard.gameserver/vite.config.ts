import { resolve } from "node:path";
import { defineConfig } from "vite";
import solidPlugin from "vite-plugin-solid";
import { paperStrings } from "@mileniumhq/paperapi/vite";

export default defineConfig({
    // relative asset URLs: a host may serve the panel from a folder
    base: "./",
    plugins: [solidPlugin(), paperStrings()],
    resolve: {
        dedupe: ["solid-js", "solid-js/web", "solid-js/store"],
    },
    build: {
        rollupOptions: {
            // the panel, and widget.html beside it for Home's widgets
            input: {
                index: resolve(import.meta.dirname, "index.html"),
                widget: resolve(import.meta.dirname, "widget.html"),
            },
        },
    },
});
