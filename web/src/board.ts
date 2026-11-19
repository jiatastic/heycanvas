import rough from "roughjs";
import type { Rect } from "./capture";

/**
 * Claude's whiteboard: the whole screen is the canvas. Claude draws Excalidraw-style shapes, arrows and
 * handwriting straight onto the screen (the `sketch` tool), stroke by stroke, with its pointer riding the pen.
 * One tool call = one group; the user drags a group away by its words. See DESIGN.md "Claude's whiteboard".
 */

export type El = {
  type: "rect" | "ellipse" | "diamond" | "triangle" | "line" | "arrow" | "text" | "highlight" | "path";
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  points?: [number, number][];
  /** arrow/line: sideways bend as a fraction of its length (0 straight, 0.2 a gentle curve; negative bends the other way) */
  bend?: number;
  /** arrow heads: "end" (default), "both", "none" */
  heads?: "end" | "both" | "none";
  text?: string;
  size?: number;
  align?: "left" | "center";
  color?: "claude" | "ink" | "red" | "blue" | "yellow" | "orange";
  fill?: "none" | "solid" | "hachure";
  dashed?: boolean;
  width?: number;
  d?: string;
  /** a find_ui element to wrap (rect/ellipse/highlight), already resolved to CSS px by the caller */
  target?: Rect;
};

export type BoardContext = {
  imageW: number;
  imageH: number;
  lumAt: (x: number, y: number) => number;
};

type Group = { g: SVGGElement; dx: number; dy: number; handles: SVGGraphicsElement[] };

const SVG = "http://www.w3.org/2000/svg";
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Light variant for dark screens, deep variant for light screens.
const PALETTE: Record<string, [string, string]> = {
  claude: ["#5b9bff", "#2563eb"], // the pointer's blue
  ink: ["#f8f7f2", "#1e1e22"],
  red: ["#ff6b6b", "#c92a2a"],
  blue: ["#93c5fd", "#1e40af"],
  yellow: ["#ffd43b", "#b08800"],
  orange: ["#ffa94d", "#d9480f"],
};
const HIGHLIGHT: Record<string, string> = {
  yellow: "rgb(255 222 70 / 0.38)",
  claude: "rgb(51 128 255 / 0.28)",
  red: "rgb(255 107 107 / 0.30)",
  blue: "rgb(116 192 252 / 0.32)",
  orange: "rgb(255 169 77 / 0.34)",
  ink: "rgb(255 222 70 / 0.38)",
};

export class Board {
  /** Fly Claude's pointer (shared with the Guide) to where the pen is. */
  fly?: (p: { x: number; y: number }) => Promise<void>;
  onDrag?: (active: boolean) => void;
  onLayout?: () => void;

  private svg: SVGSVGElement;
  private groups: Group[] = [];
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;
  private seed = 1;

  constructor(layer: HTMLElement) {
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.classList.add("board-svg");
    layer.append(this.svg);
  }

  clear() {
    this.generation++;
    this.queue = Promise.resolve();
    this.svg.replaceChildren();
    this.groups = [];
    this.onLayout?.();
  }

  get empty() {
    return this.groups.length === 0;
  }

  /** Where the drawings are (CSS px), so the note keeps off them. */
  obstacles(): Rect[] {
    return this.groups.map((gr) => box(gr.g)).filter((r): r is Rect => !!r);
  }

  /** The words are the handles: dragging one moves its whole group. Strokes stay click-through. */
  hitRects(): Rect[] {
    const out: Rect[] = [];
    for (const gr of this.groups) for (const h of gr.handles) {
      const r = box(h);
      if (r) out.push({ x: r.x - 4, y: r.y - 4, w: r.w + 8, h: r.h + 8 });
    }
    return out;
  }

  add(els: El[], c: BoardContext) {
    const sx = window.innerWidth / c.imageW, sy = window.innerHeight / c.imageH;
    const s = (sx + sy) / 2;
    const g = document.createElementNS(SVG, "g");
    g.classList.add("board-group");
    this.svg.append(g);
    const group: Group = { g, dx: 0, dy: 0, handles: [] };
    this.groups.push(group);
    this.makeDraggable(group);

    const steps: { node: SVGGElement; at: { x: number; y: number }; text: boolean }[] = [];
    for (const el of els) {
      try {
        const out = this.render(el, sx, sy, s, c);
        if (!out) continue;
        out.node.style.visibility = "hidden";
        g.append(out.node);
        if (el.type === "text") group.handles.push(out.node);
        steps.push({ node: out.node, at: out.at, text: el.type === "text" });
      } catch (e) {
        console.warn("[board]", e);
      }
    }
    this.onLayout?.();

    const gen = this.generation;
    this.queue = this.queue
      .then(async () => {
        for (const st of steps) {
          if (gen !== this.generation) return;
          await this.fly?.({ x: st.at.x + group.dx, y: st.at.y + group.dy });
          if (gen !== this.generation) return;
          await this.perform(st.node, st.text);
        }
      })
      .catch((e) => {
        console.warn("[board]", e);
        for (const st of steps) st.node.style.visibility = "";
      });
  }

  // ---------- drawing ----------

  private render(el: El, sx: number, sy: number, s: number, c: BoardContext): { node: SVGGElement; at: { x: number; y: number } } | null {
    const rc = rough.svg(this.svg);
    const t = el.target;
    let x = t ? t.x - 6 : (el.x ?? 0) * sx;
    let y = t ? t.y - 6 : (el.y ?? 0) * sy;
    let w = t ? t.w + 12 : (el.w ?? 0) * sx;
    let h = t ? t.h + 12 : (el.h ?? 0) * sy;
    const pts = (el.points ?? []).map(([px, py]) => [px * sx, py * sy] as [number, number]);
    const centre = el.type === "line" || el.type === "arrow" ? mid(pts) : { x: x + w / 2, y: y + h / 2 };
    const dark = c.lumAt(centre.x, centre.y) < 0.5;
    const colorName = el.color ?? (el.type === "text" ? "ink" : "claude");
    const stroke = (PALETTE[colorName] ?? PALETTE.claude)[dark ? 0 : 1];
    const o = {
      seed: this.seed++,
      stroke,
      strokeWidth: (el.width ?? 2.4) * Math.max(1, s),
      roughness: 1.2,
      bowing: 1,
      strokeLineDash: el.dashed ? [10, 8] : undefined,
      fill: el.fill && el.fill !== "none" ? fade(stroke, el.fill === "solid" ? 0.22 : 0.55) : undefined,
      fillStyle: el.fill === "hachure" ? "hachure" : "solid",
      hachureGap: 7,
    };
    let node: SVGGElement;
    let at = { x: x + w, y: y + h };
    switch (el.type) {
      case "rect":
        node = rc.rectangle(x, y, w, h, o);
        break;
      case "ellipse":
        if (t) ((x -= w * 0.08), (y -= h * 0.12), (w *= 1.16), (h *= 1.24));
        node = rc.ellipse(x + w / 2, y + h / 2, w, h, o);
        break;
      case "diamond":
        node = rc.polygon([[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]], o);
        break;
      case "triangle":
        node = pts.length === 3 ? rc.polygon(pts, o) : rc.polygon([[x + w / 2, y], [x + w, y + h], [x, y + h]], o);
        break;
      case "highlight":
        node = rc.rectangle(x, y, w, h, { ...o, stroke: "none", fill: HIGHLIGHT[colorName] ?? HIGHLIGHT.yellow, fillStyle: "solid", roughness: 2 });
        node.classList.add("board-highlight");
        break;
      case "path":
        if (!el.d) return null;
        node = document.createElementNS(SVG, "g");
        node.setAttribute("transform", `scale(${sx} ${sy})`);
        node.append(rc.path(el.d, { ...o, strokeWidth: o.strokeWidth / s }));
        at = { x: x + w, y: y + h };
        break;
      case "line":
      case "arrow": {
        if (pts.length < 2) return null;
        node = this.arrow(rc, pts, el, o);
        at = { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] };
        break;
      }
      case "text": {
        if (!el.text) return null;
        node = document.createElementNS(SVG, "g");
        const size = (el.size ?? 22) * Math.max(1, s * 0.92);
        const txt = document.createElementNS(SVG, "text");
        txt.setAttribute("class", `board-text ${dark ? "on-dark" : "on-light"}`);
        txt.setAttribute("fill", stroke);
        txt.setAttribute("font-size", String(size));
        const centred = el.align === "center";
        txt.setAttribute("text-anchor", centred ? "middle" : "start");
        const lines = el.text.split("\n");
        lines.forEach((line, i) => {
          const sp = document.createElementNS(SVG, "tspan");
          sp.setAttribute("x", String(centred ? x + w / 2 : x));
          sp.setAttribute("y", String(y + size * (0.9 + i * 1.22)));
          sp.textContent = line;
          txt.append(sp);
        });
        node.append(txt);
        at = { x: centred ? x + w / 2 : x, y: y + size };
        break;
      }
      default:
        return null;
    }
    return { node, at };
  }

  /** Excalidraw-style arrow: a gently bowed stroke with an open two-line head. */
  private arrow(rc: ReturnType<typeof rough.svg>, pts: [number, number][], el: El, o: Record<string, unknown>) {
    const node = document.createElementNS(SVG, "g");
    let path = pts;
    if (pts.length === 2) {
      const [a, b] = pts;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const bend = el.bend ?? (el.type === "arrow" ? 0.12 : 0);
      const m: [number, number] = [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / len) * bend * len, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / len) * bend * len];
      path = bend ? [a, m, b] : pts;
    }
    node.append(path.length > 2 ? rc.curve(path, { ...o, fill: undefined }) : rc.line(path[0][0], path[0][1], path[1][0], path[1][1], o));
    if (el.type === "arrow") {
      const heads = el.heads ?? "end";
      const head = (tip: [number, number], from: [number, number]) => {
        const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
        const L = 16, spread = 0.5;
        for (const side of [-1, 1]) {
          const a = ang + Math.PI + side * spread;
          node.append(rc.line(tip[0], tip[1], tip[0] + Math.cos(a) * L, tip[1] + Math.sin(a) * L, { ...o, roughness: 0.6 }));
        }
      };
      // direction from a point a little way back along the curve, so the head follows the bend
      const back = (i: number, dir: 1 | -1) => {
        const p = path[i], q = path[i - dir];
        return [p[0] + (q[0] - p[0]) * 0.35, p[1] + (q[1] - p[1]) * 0.35] as [number, number];
      };
      if (heads !== "none") head(path[path.length - 1], back(path.length - 1, 1));
      if (heads === "both") head(path[0], back(0, -1));
    }
    return node;
  }

  /** Strokes trace themselves in; words fade in as written. */
  private async perform(node: SVGGElement, isText: boolean) {
    node.style.visibility = "";
    if (isText) {
      node.animate([{ opacity: 0, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "both" });
      await wait(200);
      return;
    }
    const paths = Array.from(node.querySelectorAll<SVGPathElement>("path"));
    let longest = 0;
    for (const p of paths) {
      if (p.getAttribute("stroke") === "none") {
        p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, fill: "both" });
        continue;
      }
      let len = 200;
      try {
        len = Math.max(1, p.getTotalLength());
      } catch {}
      longest = Math.max(longest, len);
      const dash = p.getAttribute("stroke-dasharray");
      if (dash) continue; // dashed strokes just appear (dash animation would fight the pattern)
      const dur = Math.min(520, Math.max(140, len * 0.9));
      p.style.strokeDasharray = `${len}`;
      p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: dur, easing: "cubic-bezier(0.77, 0, 0.175, 1)", fill: "both" });
    }
    await wait(Math.min(520, Math.max(140, longest * 0.9)) * 0.85);
  }

  private makeDraggable(gr: Group) {
    gr.g.addEventListener("pointerdown", (e) => {
      if (!gr.handles.some((h) => h.contains(e.target as Node))) return;
      e.preventDefault();
      e.stopPropagation();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      const start = { x: e.clientX, y: e.clientY, dx: gr.dx, dy: gr.dy };
      gr.g.classList.add("dragging");
      this.onDrag?.(true);
      const move = (ev: PointerEvent) => {
        gr.dx = start.dx + ev.clientX - start.x;
        gr.dy = start.dy + ev.clientY - start.y;
        gr.g.setAttribute("transform", `translate(${gr.dx} ${gr.dy})`);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        gr.g.classList.remove("dragging");
        this.onDrag?.(false);
        this.onLayout?.();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }
}

function mid(pts: [number, number][]) {
  if (!pts.length) return { x: 0, y: 0 };
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

function fade(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
}

function box(el: SVGGraphicsElement): Rect | null {
  const r = el.getBoundingClientRect();
  return r.width || r.height ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
}
