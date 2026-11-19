import { describe, expect, test } from "bun:test";
import "./compression";
import { appLink, decodeLesson, encodeLesson, MAX_CODE, webLink } from "../src/link";

const md = "---\ntitle: 整理「下载」文件夹 🗂️\n---\n1. 打开 Finder\n2. 按 ⇧⌘N\n<!-- tutor -->\nhidden notes";

describe("tutorial links", () => {
  test("round trip, url-safe, no padding", async () => {
    const code = await encodeLesson(md);
    expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await decodeLesson(code)).toBe(md);
  });

  test("compresses: a long tutorial still fits", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `${i + 1}. 在「设置」里点「第 ${i + 1} 项」，然后按回车`).join("\n");
    const code = await encodeLesson(long);
    expect(code.length).toBeLessThan(MAX_CODE);
    expect(code.length).toBeLessThan(long.length);
  });

  test("rejects junk", async () => {
    expect(decodeLesson("not base64!")).rejects.toThrow();
    expect(decodeLesson("A".repeat(MAX_CODE * 2 + 1))).rejects.toThrow();
  });

  test("link shapes", () => {
    expect(webLink("https://heycanvas.app", { code: "abc" })).toBe("https://heycanvas.app/t/#abc");
    expect(webLink("https://heycanvas.app", { src: "https://x.dev/a b.md" })).toBe("https://heycanvas.app/t/?src=https%3A%2F%2Fx.dev%2Fa%20b.md");
    expect(appLink({ code: "abc" })).toBe("heycanvas://lesson?md=abc");
    expect(appLink({ src: "https://x.dev/a.md" })).toBe("heycanvas://lesson?src=https%3A%2F%2Fx.dev%2Fa.md");
  });
});
