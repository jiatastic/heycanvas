import { parseLesson, type Lesson } from "@heycanvas/shared/lesson";
import type { Board } from "./board";
import { samplers, type Shot } from "./capture";
import type { Guide, GuideContext } from "./guide";
import type { StepState } from "./Panel";
import type { RecEvent } from "./recording";

/**
 * Demo scenes, to judge the visuals in a browser without the app: `bun run dev`, then
 *   /?demo            a running lesson on a screenshot (pointer, note, Claude's drawing)
 *   /?demo=consent    the start card
 *   /?demo&ask        the approval bubble          /?demo&tick   the check mark after a hit
 *   /?demo&drag       a drag step                  /?demo&noboard  without Claude's drawing
 *   /?demo=record     the recording review sheet (&only=<kind> keeps one kind of action)
 * More scenes: drop a screenshot in public/demo and add it here (don't ship third-party screenshots).
 */
export type DemoHost = {
  guide: Guide;
  board: Board;
  guideCtx: (shot: Shot) => GuideContext;
  showLesson: (l: Lesson, phase: "consent" | "running", steps: StepState[]) => void;
  showRecording: (events: RecEvent[]) => void;
  setSay: (s: string) => void;
  setWaiting: (w: boolean) => void;
  setTrustAll: (v: boolean) => void;
  ask: (x: number, y: number, label: string) => void;
};

const scenes = {
  code: { src: "./demo/dark.png", lesson: "new-folder.md", done: 1, target: { x: 224, y: 404, w: 110, h: 26 }, label: "点这里", say: "在屏幕最上面的菜单栏里点 **文件**，然后选 **新建文件夹**。", board: true },
};

export async function runDemo(host: DemoHost) {
  const q = new URLSearchParams(location.search);
  const sc = scenes[(q.get("bg") ?? "code") as keyof typeof scenes] ?? scenes.code;
  document.body.style.background = `url(${sc.src}) center / 100% 100% no-repeat`;

  if (location.search.includes("record")) {
    // the review sheet after a made-up recording on the demo screenshot
    const shot = sc.src;
    host.showRecording(
      [
        { kind: "click", app: "Code", at: { x: 213, y: 396 }, count: 1, element: { role: "AXStaticText", label: "normalize", frame: { x: 171, y: 386, w: 84, h: 20 } }, shot },
        { kind: "click", app: "Code", at: { x: 213, y: 396 }, count: 2, element: { role: "AXStaticText", label: "normalize", frame: { x: 171, y: 386, w: 84, h: 20 } }, shot },
        { kind: "click", app: "Code", at: { x: 120, y: 18 }, element: { role: "AXTextField", label: "搜索", frame: { x: 12, y: 6, w: 220, h: 24 } }, shot },
        { kind: "typed", app: "Code", element: { role: "AXTextField", label: "搜索", value: "fetchUser", frame: { x: 12, y: 6, w: 220, h: 24 } }, shot },
        { kind: "submit", app: "Code" },
        { kind: "drag", app: "Finder", at: { x: 240, y: 420 }, to: { x: 640, y: 640 }, element: { role: "AXImage", label: "报告.pdf" }, toElement: { role: "AXImage", label: "归档", frame: { x: 600, y: 610, w: 90, h: 70 } }, shot },
        { kind: "keys", app: "Finder", keys: "⇧⌘N", shot },
      ].filter((e) => !q.has("only") || e.kind === q.get("only")) as RecEvent[],
    );
    return;
  }

  const W = window.innerWidth, H = window.innerHeight;
  const img = new Image();
  await new Promise<void>((ok, fail) => {
    img.onload = () => ok();
    img.onerror = () => fail(new Error("demo image"));
    img.src = sc.src;
  });
  const { lumAt, busyIn } = samplers(img);
  const l = parseLesson(await (await fetch(`./lessons/${sc.lesson}`)).text(), "example.com");
  if (location.search.includes("consent")) return host.showLesson(l, "consent", l.steps.map((title) => ({ title, status: "todo" })));

  host.showLesson(l, "running", l.steps.map((title, i) => ({ title, status: i < sc.done ? "done" : i === sc.done ? "doing" : "todo" })));
  host.setSay(sc.say);
  host.setWaiting(true);
  const shot = { images: [], imageW: W, imageH: H, lumAt, busyIn };
  host.guide.setOrigin(W * 0.5, H * 0.8);
  const target = sc.target;
  const drop = q.has("drag") ? { x: 760, y: 620, w: 160, h: 40 } : undefined;
  host.guide.add({ n: "2", kind: "circle", x: target.x + target.w / 2, y: target.y + target.h / 2, w: target.w, h: target.h, label: drop ? "拖到这里" : sc.label, to: drop }, host.guideCtx(shot));
  if (sc.board && !location.search.includes("noboard"))
    host.board.add(
      [
        { type: "text", x: 600, y: 452, text: "新文件夹会出现在这里", color: "claude" },
        { type: "arrow", points: [[594, 466], [346, 424]], bend: -0.15 },
      ],
      { imageW: W, imageH: H, lumAt },
    );
  if (q.has("tick")) {
    await new Promise((r) => setTimeout(r, 3200));
    host.guide.tick();
  }
  if (location.search.includes("ask")) {
    await new Promise((r) => setTimeout(r, 1500));
    host.setTrustAll(true);
    host.ask(target.x + target.w / 2, target.y + target.h / 2, `点「${sc.label.replace(/^点/, "")}」`);
  }
}
