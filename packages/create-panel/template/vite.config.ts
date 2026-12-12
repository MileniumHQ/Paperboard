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
    // @if widget
    build: {
        rollupOptions: {
            // the panel page and the Home widget page, built side by side
            input: { index: "index.html", widget: "widget.html" },
        },
    },
    // @endif
});
