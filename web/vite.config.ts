import { handFonts } from "@heycanvas/shared/vite-hand";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [handFonts()],
  build: {
    outDir: "dist",
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 6000,
  },
});
