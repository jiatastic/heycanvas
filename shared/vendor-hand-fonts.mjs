import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const prod = process.argv[2];
if (!prod) throw new Error("pass the path to @excalidraw/excalidraw/dist/prod");
const out = new URL("./hand/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const js = readdirSync(prod).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(prod, f), "utf8")).join("\n");
const vars = Object.fromEntries([...js.matchAll(/var (\w+)="\.\/fonts\/(Excalifont|Xiaolai)\/([^"]+\.woff2)"/g)].map((m) => [m[1], [m[2], m[3]]]));
const rules = [];
for (const m of js.matchAll(/\{uri:(\w+),descriptors:\{unicodeRange:"([^"]+)"\}\}/g)) {
  const hit = vars[m[1]];
  if (!hit) continue;
  const [family, file] = hit;
  rules.push(`@font-face{font-family:"Canvas Hand";src:url("./${family}/${file}") format("woff2");unicode-range:${m[2]};font-display:swap}`);
}
for (const fam of ["Excalifont", "Xiaolai"]) cpSync(join(prod, "fonts", fam), join(out, fam), { recursive: true });
writeFileSync(join(out, "hand.css"), `${rules.join("\n")}\n`);
console.log(`${rules.length} @font-face rules`);
