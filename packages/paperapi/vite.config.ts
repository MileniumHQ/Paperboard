import { defineConfig } from "vite";
import dts from "vite-plugin-dts";
import path from "path";
import { paperStrings } from "./src/vite";

export default defineConfig({
  plugins: [
    // PaperAPI's own words (src/lang.ts)
    paperStrings(),
    dts({
      insertTypesEntry: true,
    }),
  ],
  build: {
    lib: {
      // net and fs are service-only (Node's network and file modules): their own entries keep them out of pages
      entry: {
        index: path.resolve(import.meta.dirname, "src/index.ts"),
        net: path.resolve(import.meta.dirname, "src/net.ts"),
        // for programs that aren't panels
        client: path.resolve(import.meta.dirname, "src/client.ts"),
        fs: path.resolve(import.meta.dirname, "src/fs.ts"),
        // a panel's Vite config imports it, and Node loads that config: it
        // can't strip types from a package under node_modules
        vite: path.resolve(import.meta.dirname, "src/vite.ts"),
      },
      fileName: (format, entry) => `${entry === "index" ? "paperapi" : entry}.${format === "es" ? "es.js" : "cjs"}`,
      formats: ["es", "cjs"],
    },
    rollupOptions: {
      external: ["electron", /^node:/],
      output: {
        globals: {
          electron: "electron",
        },
      },
    },
  },
});
