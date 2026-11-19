// The handwriting fonts (shared/hand: Excalifont + Xiaolai, ~200 subset files) served at /hand by the dev server and
// copied into the build. Pages link /hand/hand.css at runtime, so Vite never bundles the font files.
import { cpSync, createReadStream, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("./hand/", import.meta.url));

/** @returns {import("vite").Plugin} */
export function handFonts() {
  let outDir = "dist";
  return {
    name: "heycanvas-hand-fonts",
    configResolved(c) {
      outDir = join(c.root, c.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use("/hand", (req, res, next) => {
        const file = normalize(join(dir, decodeURIComponent((req.url ?? "/").split("?")[0])));
        let ok = false;
        try {
          ok = file.startsWith(dir.endsWith(sep) ? dir : dir + sep) && statSync(file).isFile();
        } catch {}
        if (!ok) return next();
        res.setHeader("Content-Type", file.endsWith(".css") ? "text/css" : "font/woff2");
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(dir, join(outDir, "hand"), { recursive: true });
    },
  };
}
