// Encodes the sample tutorials (and a few edge cases) with the web's own encoder: node mac/Tests/encode-fixtures.mjs > fixtures.json
// Node (≥ 22) runs shared/src/link.ts directly and has the standard CompressionStream, like a browser.
import { readdirSync, readFileSync } from "node:fs";
import { encodeLesson } from "../../shared/src/link.ts";

const dir = new URL("../../web/public/lessons/", import.meta.url);
const texts = readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => readFileSync(new URL(f, dir), "utf8"));
texts.push("", "emoji 🗂️ and 「中文」 and \r\n line endings", "x".repeat(50_000));
console.log(JSON.stringify(await Promise.all(texts.map(async (text) => ({ text, code: await encodeLesson(text) })))));
