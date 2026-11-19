import type { Rect } from "./capture";
import { arrowPath, ellipseFor, loopPath, onEllipse, rng } from "./guide";

/**
 * Recording a tutorial: the author does the task once; every action arrives from the shell with what was under
 * the mouse (accessibility: role, name, frame) and a screenshot. Here they become steps a person would write
 * ("点「存储」", "在「名称」里输入「最近的 PDF」，按回车"), each with the screenshot cropped and circled in the
 * same marker ink heycanvas draws on screens. No AI needed for a first draft; the author edits it.
 */

type Pt = { x: number; y: number };
export type RecEl = { role?: string; subrole?: string; label?: string; value?: string; secure?: boolean; frame?: Rect | null };
export type RecEvent = {
  kind: "click" | "rightclick" | "drag" | "typed" | "submit" | "keys";
  app?: string;
  window?: string;
  at?: Pt;
  to?: Pt;
  count?: number;
  keys?: string;
  element?: RecEl | null;
  toElement?: RecEl | null;
  shot?: string;
};
export type DraftStep = {
  id: string;
  text: string;
  /** The event whose screenshot illustrates the step, and what to circle on it. */
  shotOf?: RecEvent;
  target?: Rect | null;
  dropTarget?: Rect | null;
  keys?: string;
  /** Cropped, circled screenshot (data URL), filled in after drafting. */
  image?: string;
};

const FIELD = /TextField|TextArea|SearchField|ComboBox/;
const name = (el?: RecEl | null) => (el?.label ? `「${el.label.replace(/\s+/g, " ").slice(0, 40)}」` : "");

/** Where the step happened on screen: the control's frame if it's a sensible size, else a small spot at the click. */
function targetOf(el: RecEl | null | undefined, at?: Pt): Rect | null {
  const f = el?.frame;
  if (f && f.w > 4 && f.h > 4 && f.w < window.innerWidth * 0.6 && f.h < window.innerHeight * 0.5) return f;
  return at ? { x: at.x - 14, y: at.y - 14, w: 28, h: 28 } : null;
}

function clickText(e: RecEvent): string {
  const el = e.element;
  const n = name(el);
  const role = el?.role ?? "";
  if (e.kind === "rightclick") return n ? `在${n}上右键` : "在图里圈出来的地方右键";
  if ((e.count ?? 1) >= 2) return n ? `双击${n}` : "双击图里圈出来的地方";
  if (!n) return "点图里圈出来的地方";
  if (role === "AXMenuBarItem") return `在菜单栏点${n}`;
  if (role === "AXMenuItem") return `选${n}`;
  if (role === "AXDockItem") return `点程序坞里的${n}`;
  if (role === "AXPopUpButton" || role === "AXMenuButton") return `点${n}，打开下拉菜单`;
  if (role === "AXTab") return `切到${n}`;
  if (role === "AXCheckBox" || role === "AXSwitch" || role === "AXToggle") return `点${n}的开关`;
  if (role === "AXLink") return `点${n}链接`;
  if (FIELD.test(role)) return `点${n}输入框`;
  if (role === "AXCell" || role === "AXRow") return `选中${n}`;
  return `点${n}`;
}

function typedText(e: RecEvent): string {
  const el = e.element;
  const where = name(el);
  if (el?.secure) return `${where ? `在${where}里` : ""}输入密码（录制时没有记下）`;
  const v = el?.value?.replace(/\s+/g, " ").trim();
  if (v) return `${where ? `在${where}里` : ""}输入「${v.length > 60 ? v.slice(0, 60) + "…" : v}」`;
  return where ? `在${where}里输入文字` : "输入文字";
}

const near = (a?: Pt, b?: Pt) => !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < 8;
const sameField = (a?: RecEl | null, b?: RecEl | null) => {
  if (!a?.frame || !b?.frame) return !!a?.label && a.label === b?.label;
  return Math.abs(a.frame.x - b.frame.x) < 4 && Math.abs(a.frame.y - b.frame.y) < 4;
};

/** Raw actions → steps a person would write. */
export function draftSteps(events: RecEvent[]): DraftStep[] {
  // 1. a double-click arrives as a click and then a click with count 2: keep one (with the first, cleaner screenshot)
  const evs: RecEvent[] = [];
  for (const e of events) {
    const prev = evs[evs.length - 1];
    if (e.kind === "click" && (e.count ?? 1) >= 2 && prev?.kind === "click" && near(prev.at, e.at)) {
      evs[evs.length - 1] = { ...e, shot: prev.shot ?? e.shot };
      continue;
    }
    evs.push(e);
  }

  const steps: DraftStep[] = [];
  let lastApp = "";
  let id = 0;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    let step: DraftStep | null = null;
    if (e.kind === "typed") {
      // clicking into the field and typing is one step
      const prev = steps[steps.length - 1];
      const merged = prev?.shotOf?.kind === "click" && FIELD.test(prev.shotOf.element?.role ?? "") && sameField(prev.shotOf.element, e.element);
      if (merged) steps.pop();
      step = { id: `s${++id}`, text: typedText(e), shotOf: e, target: targetOf(e.element) ?? (merged ? prev!.target : null) };
      if (evs[i + 1]?.kind === "submit") {
        step.text += "，按回车";
        i++;
      }
    } else if (e.kind === "submit") {
      step = { id: `s${++id}`, text: "按回车", shotOf: undefined };
    } else if (e.kind === "keys") {
      step = { id: `s${++id}`, text: `按 ${e.keys}`, shotOf: e, keys: e.keys };
    } else if (e.kind === "drag") {
      const a = name(e.element), b = name(e.toElement);
      step = {
        id: `s${++id}`,
        text: a && b ? `把${a}拖到${b}` : a ? `把${a}拖到箭头指的地方` : "按图里的箭头拖过去",
        shotOf: e,
        target: targetOf(e.element, e.at),
        dropTarget: targetOf(e.toElement, e.to),
      };
    } else {
      step = { id: `s${++id}`, text: clickText(e), shotOf: e, target: targetOf(e.element, e.at) };
    }
    // say so when the step happens in another app
    if (e.app && e.app !== lastApp && steps.length) step.text = `切到「${e.app}」，${step.text}`;
    if (e.app) lastApp = e.app;
    steps.push(step);
  }
  return steps;
}

/** The apps the recording went through, for a default title. */
export function appsOf(events: RecEvent[]): string[] {
  return [...new Set(events.map((e) => e.app).filter((a): a is string => !!a))];
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("image"));
    img.src = src;
  });

/**
 * The step's screenshot, cropped to where it happens and circled in marker ink (a drag: both ends and the arrow;
 * a shortcut: the keys written on it). JPEG data URL, at most 1600px wide.
 */
export async function illustrate(step: DraftStep, seed: number): Promise<string | undefined> {
  const shot = step.shotOf?.shot;
  if (!shot) return undefined;
  const img = await loadImage(shot);
  const W = window.innerWidth, H = window.innerHeight;
  const k = img.naturalWidth / W; // CSS px → image px
  // crop: around the target(s), at least ~820×490 CSS px (or the whole screen when there's no target)
  let crop = { x: 0, y: 0, w: W, h: H };
  const t = step.target, d = step.dropTarget;
  if (t) {
    const xs = [t.x, t.x + t.w, ...(d ? [d.x, d.x + d.w] : [])], ys = [t.y, t.y + t.h, ...(d ? [d.y, d.y + d.h] : [])];
    const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
    // close enough that the circled control reads at a glance, wide enough to see where on screen it is
    const cw = Math.min(W, Math.max(820, bx1 - bx0 + 320)), ch = Math.min(H, Math.max(cw * 0.6, by1 - by0 + 220));
    const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
    crop = { x: Math.min(Math.max(cx - cw / 2, 0), W - cw), y: Math.min(Math.max(cy - ch / 2, 0), H - ch), w: cw, h: ch };
  }
  const outW = Math.min(1600, crop.w * k), s = outW / crop.w; // CSS px → output px
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(outW);
  canvas.height = Math.round(crop.h * s);
  const g = canvas.getContext("2d")!;
  g.drawImage(img, crop.x * k, crop.y * k, crop.w * k, crop.h * k, 0, 0, canvas.width, canvas.height);
  g.setTransform(s, 0, 0, s, -crop.x * s, -crop.y * s);

  const ink = (d: string, width: number) => {
    const p = new Path2D(d);
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = "rgba(255,255,255,0.92)";
    g.lineWidth = width + 4.5;
    g.stroke(p);
    g.strokeStyle = "#1971c2";
    g.lineWidth = width;
    g.stroke(p);
  };
  const rnd = rng(seed * 7919 + 1);
  if (t) {
    const e = ellipseFor(t);
    ink(loopPath(e, rnd), 3);
    if (d) {
      const e2 = ellipseFor(d);
      ink(loopPath(e2, rnd), 3);
      ink(arrowPath(onEllipse(e, { x: e2.cx, y: e2.cy }, 6), onEllipse(e2, { x: e.cx, y: e.cy }, 6), 1), 2.6);
    }
  }
  if (step.keys) {
    // the shortcut, written on a paper tag at the bottom
    g.setTransform(1, 0, 0, 1, 0, 0);
    await document.fonts.load(`40px "Canvas Hand"`, step.keys).catch(() => undefined);
    const fs = Math.round(canvas.width / 22);
    g.font = `${fs}px "Canvas Hand", "PingFang SC", sans-serif`;
    const tw = g.measureText(step.keys).width;
    const pw = tw + fs * 1.2, ph = fs * 1.7, px = (canvas.width - pw) / 2, py = canvas.height - ph - fs;
    g.fillStyle = "#fffdf8";
    g.strokeStyle = "#1e1e1e";
    g.lineWidth = Math.max(2, fs / 16);
    g.beginPath();
    g.roundRect(px, py, pw, ph, fs / 3);
    g.fill();
    g.stroke();
    g.fillStyle = "#1971c2";
    g.textBaseline = "middle";
    g.fillText(step.keys, px + (pw - tw) / 2, py + ph / 2 + fs * 0.05);
  }
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** The tutorial file: front matter, an optional goal, numbered steps each with its picture. */
export function toMarkdown(title: string, goal: string, steps: DraftStep[]): string {
  const lines = ["---", `title: ${title.replace(/\n/g, " ").trim() || "新教程"}`, "---"];
  if (goal.trim()) lines.push(`目标：${goal.trim()}`, "");
  steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.text.replace(/\n+/g, " ").trim()}`);
    if (s.image) lines.push(`   ![第 ${i + 1} 步](step-${i + 1}.jpg)`);
  });
  return lines.join("\n") + "\n";
}
