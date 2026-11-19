import { beforeAll, describe, expect, test } from "bun:test";
import type { RecEvent } from "../src/recording";

// recording.ts sizes targets against the overlay
beforeAll(() => {
  (globalThis as any).window = { innerWidth: 1470, innerHeight: 956 };
});
const { draftSteps, toMarkdown, appsOf } = await import("../src/recording");

const field = { role: "AXTextField", label: "搜索", frame: { x: 12, y: 6, w: 220, h: 24 } };

describe("draftSteps", () => {
  test("a double-click arrives as two clicks: one step", () => {
    const el = { role: "AXStaticText", label: "报告.pdf", frame: { x: 10, y: 10, w: 80, h: 20 } };
    const steps = draftSteps([
      { kind: "click", at: { x: 40, y: 20 }, count: 1, element: el, shot: "first" },
      { kind: "click", at: { x: 41, y: 20 }, count: 2, element: el, shot: "second" },
    ]);
    expect(steps.map((s) => s.text)).toEqual(["双击「报告.pdf」"]);
    expect(steps[0].shotOf?.shot).toBe("first");
  });

  test("click a field, type, Return: one step with what was typed", () => {
    const steps = draftSteps([
      { kind: "click", at: { x: 100, y: 18 }, element: field },
      { kind: "typed", element: { ...field, value: "fetchUser" } },
      { kind: "submit" },
    ]);
    expect(steps.map((s) => s.text)).toEqual(["在「搜索」里输入「fetchUser」，按回车"]);
  });

  test("never a password", () => {
    const [s] = draftSteps([{ kind: "typed", element: { role: "AXTextField", label: "密码", secure: true, value: "hunter2" } }]);
    expect(s.text).toBe("在「密码」里输入密码（录制时没有记下）");
    expect(s.text).not.toContain("hunter2");
  });

  test("role-specific verbs, shortcuts, drags", () => {
    const steps = draftSteps([
      { kind: "click", app: "Finder", at: { x: 5, y: 5 }, element: { role: "AXMenuBarItem", label: "文件" } },
      { kind: "click", app: "Finder", at: { x: 5, y: 30 }, element: { role: "AXMenuItem", label: "新建文件夹" } },
      { kind: "keys", app: "Finder", keys: "⇧⌘N" },
      { kind: "drag", app: "Finder", at: { x: 10, y: 10 }, to: { x: 300, y: 300 }, element: { role: "AXImage", label: "a.pdf" }, toElement: { role: "AXImage", label: "归档" } },
    ]);
    expect(steps.map((s) => s.text)).toEqual(["在菜单栏点「文件」", "选「新建文件夹」", "按 ⇧⌘N", "把「a.pdf」拖到「归档」"]);
  });

  test("says when the next step is in another app", () => {
    const evs: RecEvent[] = [
      { kind: "click", app: "Finder", at: { x: 5, y: 5 }, element: { role: "AXButton", label: "共享" } },
      { kind: "click", app: "Mail", at: { x: 5, y: 5 }, element: { role: "AXButton", label: "发送" } },
    ];
    expect(draftSteps(evs).map((s) => s.text)).toEqual(["点「共享」", "切到「Mail」，点「发送」"]);
    expect(appsOf(evs)).toEqual(["Finder", "Mail"]);
  });
});

describe("toMarkdown", () => {
  test("front matter, goal, numbered steps with pictures", () => {
    const md = toMarkdown("整理桌面", "桌面上只剩文件夹", [
      { id: "a", text: "点「访达」", image: "data:x" },
      { id: "b", text: "按\n⇧⌘N" },
    ]);
    expect(md).toBe("---\ntitle: 整理桌面\n---\n目标：桌面上只剩文件夹\n\n1. 点「访达」\n   ![第 1 步](step-1.jpg)\n2. 按 ⇧⌘N\n");
  });
});
