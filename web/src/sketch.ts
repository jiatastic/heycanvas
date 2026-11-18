import { getStroke, type StrokeOptions } from "perfect-freehand";
import type { Rect } from "./capture";

/**
 * Claude's own marks: it answers by sketching on the screen (DESIGN.md "Claude's ink").
 * The model embeds <draw .../> tags in its reply; we parse them while streaming,
 * strip them from the text, and draw each one stroke by stroke with a moving pen tip.
 */

export type DrawKind = "underline" | "circle" | "box" | "point";
export type Mark = { n: string; kind: DrawKind; x: number; y: number; w: number; h: number; label: string };

const TAG = /<draw\b([^>]*?)\/?>/g;
const ATTR = /(\w+)="([^"]*)"/g;
const KINDS = new Set(["underline", "circle", "box", "point"]);

/** Split streamed text into what to show and the marks found so far. Hides a half-written tag at the end. */
export function parseDraws(raw: string): { text: string; marks: Mark[] } {
  const marks: Mark[] = [];
  let text = raw.replace(TAG, (_, attrs: string) => {
    const a = Object.fromEntries([...attrs.matchAll(ATTR)].map((m) => [m[1], m[2]]));
    const num = (k: string) => Number.parseFloat(a[k] ?? "0") || 0;
    if (KINDS.has(a.kind)) {
      marks.push({ n: a.n ?? String(marks.length + 1), kind: a.kind as DrawKind, x: num("x"), y: num("y"), w: num("w"), h: num("h"), label: a.label ?? "" });
    }
    return "";
  });
  const open = text.lastIndexOf("<");
  if (open >= 0 && !text.slice(open).includes(">") && "<draw".startsWith(text.slice(open, open + 5))) text = text.slice(0, open);
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), marks };
}

const CIRCLED = ["⓪", "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"];
const badge = (n: string) => CIRCLED[Number(n)] ?? n;

// ---------- geometry ----------

type Pt = [number, number, number];
type Stroke = { pts: Pt[]; opts: StrokeOptions };

const PEN: StrokeOptions = { size: 4.4, thinning: 0.5, smoothing: 0.6, streamline: 0.4, simulatePressure: true, last: true };
const DASH: StrokeOptions = { ...PEN, size: 3.8 };

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function curve(a: [number, number], b: [number, number], bend: number, seed: number, n = 36): Pt[] {
  const r = rng(seed);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const c = [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / len) * bend, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / len) * bend];
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0] + (r() - 0.5) * 0.7, u * u * a[1] + 2 * u * t * c[1] + t * t * b[1] + (r() - 0.5) * 0.7, 0.5]);
  }
  return pts;
}

function markStrokes(m: Rect & { kind: DrawKind }, seed: number): Stroke[] {
  const r = rng(seed);
  const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
  switch (m.kind) {
    case "underline": {
      const pts: Pt[] = [];
      for (let x = m.x; x <= m.x + Math.max(m.w, 8); x += 3) pts.push([x, m.y + Math.sin((x - m.x) / 5) * 2, 0.5]);
      return [{ pts, opts: PEN }];
    }
    case "box": {
      const o = 4;
      const c: [number, number][] = [[m.x - o, m.y - o], [m.x + m.w + o, m.y - o], [m.x + m.w + o, m.y + m.h + o], [m.x - o, m.y + m.h + o]];
      // Two hand strokes, each overshooting its corner a little.
      return [
        { pts: [...curve(c[0], c[1], 2, seed, 18), ...curve(c[1], [c[2][0] + 3, c[2][1] + 4], -2, seed + 1, 18)], opts: PEN },
        { pts: [...curve([c[2][0] + 2, c[2][1]], c[3], 2, seed + 2, 18), ...curve(c[3], [c[0][0] - 2, c[0][1] - 5], -2, seed + 3, 18)], opts: PEN },
      ];
    }
    case "circle":
    case "point": {
      // Claude's loops are dashed, so they never read as the user's solid marker.
      const rx = m.kind === "point" ? 15 : m.w / 2 + 12;
      const ry = m.kind === "point" ? 15 : m.h / 2 + 9;
      const a0 = r() * Math.PI * 2;
      const dashes: Stroke[] = [];
      const count = Math.max(10, Math.min(22, Math.round((rx + ry) / 9)));
      for (let k = 0; k < count; k++) {
        const pts: Pt[] = [];
        for (let i = 0; i <= 6; i++) {
          const a = a0 + ((k + (i / 6) * 0.58) / count) * Math.PI * 2;
          pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, 0.5]);
        }
        dashes.push({ pts, opts: DASH });
      }
      if (m.kind === "point") dashes.push({ pts: [[cx - 1, cy, 0.5], [cx + 1, cy, 0.5], [cx, cy + 1, 0.5], [cx, cy - 1, 0.5]], opts: { ...PEN, size: 7 } });
      return dashes;
    }
  }
}

function arrowStrokes(from: [number, number], to: [number, number], seed: number): Stroke[] {
  const bend = (to[1] < from[1] ? -1 : 1) * Math.min(40, Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.18);
  const body = curve(from, to, bend, seed);
  const [x2, y2] = body[body.length - 1];
  const [x1, y1] = body[body.length - 6];
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const heads = [-1, 1].map((s) => ({
    pts: curve([x2, y2], [x2 - Math.cos(ang + s * 0.5) * 17, y2 - Math.sin(ang + s * 0.5) * 17], s * 1.2, seed + s + 7, 8),
    opts: PEN,
  }));
  return [{ pts: body, opts: PEN }, ...heads];
}

function outline(points: Pt[], opts: StrokeOptions): Path2D | null {
  const p = getStroke(points, opts);
  if (p.length < 4) return null;
  const avg = (a: number, b: number) => (a + b) / 2;
  let d = `M${p[0][0]},${p[0][1]} Q${p[1][0]},${p[1][1]} ${avg(p[1][0], p[2][0])},${avg(p[1][1], p[2][1])} T`;
  for (let i = 2; i < p.length - 1; i++) d += `${avg(p[i][0], p[i + 1][0])},${avg(p[i][1], p[i + 1][1])} `;
  return new Path2D(d + "Z");
}

const strokeLength = (pts: Pt[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

// ---------- layout ----------

const intersects = (a: Rect, b: Rect, pad = 8) =>
  a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;

// ---------- renderer ----------

type Ink = { fill: string; halo: string };
const CHALK: Ink = { fill: "rgba(250, 249, 244, 0.96)", halo: "rgba(0, 0, 0, 0.45)" };
const PENCIL: Ink = { fill: "rgba(36, 36, 40, 0.93)", halo: "rgba(255, 255, 255, 0.85)" };

type Job = { strokes: Stroke[]; ink: Ink; tag?: HTMLElement; done: number; t0: number };

export type SketchContext = {
  /** Image-1 size the model's coordinates refer to. */
  imageW: number;
  imageH: number;
  /** Luminance 0..1 of the screen around a CSS-px point (picks chalk vs pencil). */
  lumAt: (x: number, y: number) => number;
  /** Areas tags must stay clear of (the note, the user's marks, system UI). */
  avoid: () => Rect[];
  safe: Rect;
};

export class Sketch {
  /** Called whenever marks or tags are added/cleared, so the note can get out of their way. */
  onLayout?: () => void;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private finished: { path: Path2D; ink: Ink }[] = [];
  private queue: Job[] = [];
  private active: Job | null = null;
  private placed: Rect[] = [];
  private marks: Rect[] = [];
  private raf = 0;
  private seed = 11;

  constructor(
    private canvas: HTMLCanvasElement,
    private tags: HTMLElement,
    private nib: HTMLElement,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  clear() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.finished = [];
    this.queue = [];
    this.active = null;
    this.placed = [];
    this.marks = [];
    this.tags.replaceChildren();
    this.nib.classList.remove("on");
    this.paint();
    this.onLayout?.();
  }

  /** The mark Claude drew last: where the conversation is now. */
  lastMark(): Rect | null {
    return this.marks.length ? this.marks[this.marks.length - 1] : null;
  }

  /** Every mark and tag Claude has put on screen (CSS px). */
  obstacles(): Rect[] {
    return [...this.placed];
  }

  add(mark: Mark, c: SketchContext) {
    const sx = window.innerWidth / c.imageW;
    const sy = window.innerHeight / c.imageH;
    const geo = { kind: mark.kind, x: mark.x * sx, y: mark.y * sy, w: mark.w * sx, h: mark.h * sy };
    if (mark.kind === "circle" || mark.kind === "point") {
      // model gives the centre for these
      geo.x -= geo.w / 2;
      geo.y -= geo.h / 2;
    }
    const box: Rect = { x: geo.x - 12, y: geo.y - 12, w: geo.w + 24, h: Math.max(geo.h, 6) + 24 };
    const ink = c.lumAt(box.x + box.w / 2, box.y + box.h / 2) < 0.5 ? CHALK : PENCIL;
    const strokes = markStrokes(geo, this.seed++);

    let tag: HTMLElement | undefined;
    if (mark.label) {
      tag = document.createElement("div");
      tag.className = "ai-tag";
      tag.textContent = `${badge(mark.n)} ${mark.label}`;
      tag.style.setProperty("--tilt", `${(this.seed % 2 ? -1 : 1) * (1.2 + (this.seed % 3) * 0.6)}deg`);
      this.tags.append(tag); // measure before placing
      const tw = tag.offsetWidth, th = tag.offsetHeight;
      const spot = this.placeTag(box, tw, th, c);
      tag.style.left = `${spot.x}px`;
      tag.style.top = `${spot.y}px`;
      this.placed.push({ x: spot.x, y: spot.y, w: tw, h: th });
      const from: [number, number] = spot.side === "right" ? [spot.x - 6, spot.y + th / 2] : spot.side === "left" ? [spot.x + tw + 6, spot.y + th / 2] : spot.side === "below" ? [spot.x + tw / 2, spot.y - 6] : [spot.x + tw / 2, spot.y + th + 6];
      const to = this.edgePoint(box, from);
      strokes.push(...arrowStrokes(from, to, this.seed++));
    }
    this.placed.push(box);
    this.marks.push(box);
    this.queue.push({ strokes, ink, tag, done: 0, t0: 0 });
    this.onLayout?.();
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  /** Free spot for a tag near the mark: right, left, below, above; never on a mark, the note or another tag. */
  private placeTag(box: Rect, w: number, h: number, c: SketchContext) {
    const gap = 64;
    const cy = box.y + box.h / 2 - h / 2;
    const cands = [
      { side: "right", x: box.x + box.w + gap, y: cy },
      { side: "left", x: box.x - gap - w, y: cy },
      { side: "below", x: box.x + box.w / 2 - w / 2 + 40, y: box.y + box.h + gap * 0.7 },
      { side: "above", x: box.x + box.w / 2 - w / 2 + 40, y: box.y - gap * 0.7 - h },
    ];
    const avoid = [...c.avoid(), ...this.placed];
    const fits = (r: Rect) =>
      r.x >= c.safe.x && r.y >= c.safe.y && r.x + r.w <= c.safe.x + c.safe.w && r.y + r.h <= c.safe.y + c.safe.h && !avoid.some((a) => intersects(r, a));
    for (const step of [0, 1, -1, 2, -2, 3]) {
      for (const cand of cands) {
        const vertical = cand.side === "right" || cand.side === "left";
        const r = { x: cand.x + (vertical ? 0 : step * (w + 12)), y: cand.y + (vertical ? step * (h + 14) : 0), w, h };
        if (fits(r)) return { side: cand.side, x: r.x, y: r.y };
      }
    }
    const x = Math.min(Math.max(box.x + box.w + gap, c.safe.x), c.safe.x + c.safe.w - w);
    return { side: "right", x, y: Math.min(Math.max(cy, c.safe.y), c.safe.y + c.safe.h - h) };
  }

  private edgePoint(box: Rect, from: [number, number]): [number, number] {
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const dx = from[0] - cx, dy = from[1] - cy;
    const s = 1 / Math.max(Math.abs(dx) / (box.w / 2 || 1), Math.abs(dy) / (box.h / 2 || 1));
    return [cx + dx * s, cy + dy * s];
  }

  // ---------- animation: each stroke is drawn in, in order; the nib follows the tip ----------

  private tick(now: number) {
    if (!this.active) {
      this.active = this.queue.shift() ?? null;
      if (!this.active) {
        this.raf = 0;
        this.nib.classList.remove("on");
        return;
      }
      this.active.t0 = now;
      this.nib.classList.add("on");
    }
    const job = this.active;
    const s = job.strokes[job.done];
    const dur = Math.min(420, Math.max(90, strokeLength(s.pts) / 1.7));
    const raw = Math.min(1, (now - job.t0) / dur);
    const t = raw < 0.5 ? 2 * raw * raw : 1 - (-2 * raw + 2) ** 2 / 2; // ease-in-out
    const upto = Math.max(2, Math.ceil(s.pts.length * t));
    const partial = outline(s.pts.slice(0, upto), s.opts);
    const tip = s.pts[upto - 1];
    this.nib.style.transform = `translate(${tip[0]}px, ${tip[1]}px)`;
    this.paint(partial ? { path: partial, ink: job.ink } : undefined);

    if (raw >= 1) {
      const full = outline(s.pts, s.opts);
      if (full) this.finished.push({ path: full, ink: job.ink });
      job.done++;
      job.t0 = now;
      if (job.done >= job.strokes.length) {
        job.tag?.classList.add("in");
        this.active = null;
        this.paint();
      }
    }
    this.raf = requestAnimationFrame((t2) => this.tick(t2));
  }

  private paint(extra?: { path: Path2D; ink: Ink }) {
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    for (const s of extra ? [...this.finished, extra] : this.finished) {
      ctx.strokeStyle = s.ink.halo;
      ctx.stroke(s.path);
      ctx.fillStyle = s.ink.fill;
      ctx.fill(s.path);
    }
  }

  private resize() {
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * this.dpr);
    this.canvas.height = Math.round(window.innerHeight * this.dpr);
    this.paint();
  }
}
