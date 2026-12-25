import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
    plugins: [solid()],
    resolve: { dedupe: ["solid-js", "solid-js/web", "solid-js/store"] },
    // Browsers that Paperboard's phone app runs on
    build: { target: "chrome111" },
});
