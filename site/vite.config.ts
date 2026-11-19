import { handFonts } from "@heycanvas/shared/vite-hand";
import { resolve } from "node:path";
import { defineConfig } from "vite";

// Static site: / (what heycanvas is), /t (a tutorial anyone can read, and open in the app), /new (write one, get a link).
export default defineConfig({
  base: "/",
  plugins: [handFonts()],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        home: resolve(__dirname, "index.html"),
        t: resolve(__dirname, "t/index.html"),
        new: resolve(__dirname, "new/index.html"),
      },
    },
  },
});
