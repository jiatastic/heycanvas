import { describe, expect, test } from "bun:test";
import { lessonPrompt, parseLesson } from "../src/lesson";

const sample = `---
title: 在 Finder 里新建文件夹
author: Henry
start: https://example.com/start
---
目标：在桌面上建一个叫「项目资料」的文件夹。

1. 点一下桌面空白处，让 Finder 在前面
2. 在菜单栏点 **「文件」→「新建文件夹」**
3) 输入「项目资料」，按回车
`;

describe("parseLesson", () => {
  test("front matter, steps, body", () => {
    const l = parseLesson(sample, "example.com");
    expect(l.title).toBe("在 Finder 里新建文件夹");
    expect(l.author).toBe("Henry");
    expect(l.start).toBe("https://example.com/start");
    expect(l.steps).toEqual(["点一下桌面空白处，让 Finder 在前面", "在菜单栏点 「文件」→「新建文件夹」", "输入「项目资料」，按回车"]);
    expect(l.body.startsWith("目标：")).toBe(true);
    expect(l.trusted).toBe(false);
  });

  test("title falls back to the first heading, then a default", () => {
    expect(parseLesson("# 整理下载文件夹\n\n1. 打开 Finder", "x").title).toBe("整理下载文件夹");
    expect(parseLesson("随便做点什么", "x").title).toBe("未命名教程");
  });

  test("only http(s) start pages", () => {
    expect(parseLesson("---\nstart: javascript:alert(1)\n---\n", "x").start).toBeUndefined();
    expect(parseLesson("---\nstart: file:///etc/passwd\n---\n", "x").start).toBeUndefined();
  });

  test("Windows line endings and quoted values", () => {
    const l = parseLesson('---\r\ntitle: "Hi"\r\n---\r\n1. one\r\n2. two\r\n', "x");
    expect(l.title).toBe("Hi");
    expect(l.steps).toEqual(["one", "two"]);
  });

  test("caps: 30 steps, 80-char titles", () => {
    const many = Array.from({ length: 40 }, (_, i) => `${i + 1}. step ${i + 1}`).join("\n");
    expect(parseLesson(many, "x").steps).toHaveLength(30);
    expect(parseLesson(`---\ntitle: ${"长".repeat(200)}\n---\n`, "x").title).toHaveLength(80);
  });
});

describe("lessonPrompt", () => {
  test("wraps the tutorial as data and says where it came from", () => {
    const p = lessonPrompt(parseLesson(sample, "example.com"), true);
    expect(p).toContain("from example.com (written by Henry)");
    expect(p).toContain("was just opened in their browser");
    expect(p).toContain("step numbers 1-3");
    expect(p).toMatch(/<tutorial>\n# 在 Finder 里新建文件夹\n目标：[\s\S]*<\/tutorial>$/);
  });

  test("no steps: the tutor works them out", () => {
    expect(lessonPrompt(parseLesson("目标：清空废纸篓", "x"), false)).toContain("work out the steps yourself");
  });
});
