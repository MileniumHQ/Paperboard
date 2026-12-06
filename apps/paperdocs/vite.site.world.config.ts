import { defineConfig } from "vite";

// A learn page's live worlds (dist/js/learn-world.js, src/site/learn/world/page.ts),
// as a classic script. It runs after the client build, which clears dist/.
export default defineConfig({
    base: "/",
    publicDir: false,
    build: {
        outDir: "dist/js",
        emptyOutDir: false,
        target: "es2020",
        lib: {
            entry: "src/site/learn/world/page.ts",
            formats: ["iife"],
            name: "PaperboardLearnWorld",
            fileName: () => "learn-world.js",
        },
    },
});
