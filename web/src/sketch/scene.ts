/**
 * The drawing's data: shapes as plain JSON in world coordinates, a camera, undo history, and the geometry the tools
 * need (bounds, hit testing, moving, resizing). No DOM here, so it is all testable; render.ts draws it, index.ts
 * drives it. Shapes are immutable: every change makes a new object, so a snapshot of the array is an undo step and
 * the renderer can tell what changed by identity.
 */

export type Pt = [number, number];
export type Bounds = { x: number; y: number; w: number; h: number };
/** screen = world * z + (x, y) */
export type Camera = { x: number; y: number; z: number };

type Common = { id: string; x: number; y: number; color: string; seed: number; width?: number };
/** pen / highlighter / line / arrow: points relative to (x, y). rect / ellipse / image / text: (x, y) is the top-left. */
export type Shape =
  | (Common & { type: "pen" | "highlighter"; points: Pt[] })
  | (Common & { type: "line" | "arrow"; points: Pt[] })
  | (Common & { type: "rect" | "ellipse"; w: number; h: number; fill?: boolean })
  | (Common & { type: "text"; text: string; size: number; w: number; h: number })
  | (Common & { type: "image"; w: number; h: number; asset: string });

export type ShapeType = Shape["type"];
export const STROKE = 3.2;
export const HIGHLIGHT_STROKE = 18;
export const STROKE_WIDTHS = [2, 3.2, 5.6] as const;
export const HIGHLIGHT_WIDTHS = [12, 18, 28] as const;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function strokeWidth(s: Shape): number {
  return s.width ?? (s.type === "highlighter" ? HIGHLIGHT_STROKE : STROKE);
}

// ---------- geometry ----------

export function bounds(s: Shape): Bounds {
  if ("points" in s) {
    if (!s.points.length) return { x: s.x, y: s.y, w: 0, h: 0 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [px, py] of s.points) {
      if (px < x0) x0 = px;
      if (py < y0) y0 = py;
      if (px > x1) x1 = px;
      if (py > y1) y1 = py;
    }
    return { x: s.x + x0, y: s.y + y0, w: x1 - x0, h: y1 - y0 };
  }
  return { x: s.x, y: s.y, w: s.w, h: s.h };
}

export function union(bs: Bounds[]): Bounds | null {
  if (!bs.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of bs) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function intersects(a: Bounds, b: Bounds) {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export function contains(b: Bounds, [px, py]: Pt, pad = 0) {
  return px >= b.x - pad && px <= b.x + b.w + pad && py >= b.y - pad && py <= b.y + b.h + pad;
}

export function rectFrom(a: Pt, b: Pt): Bounds {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
}

function distToSegment([px, py]: Pt, [ax, ay]: Pt, [bx, by]: Pt) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Is world point p on the shape, within tol? Strokes and outlines count, not the empty inside of a rectangle or an
 * ellipse (so you can grab what's under it), unless `solid` (e.g. it's already selected). Text and pictures are solid.
 */
export function hitTest(s: Shape, p: Pt, tol: number, solid = false): boolean {
  const b = bounds(s);
  const reach = tol + strokeWidth(s) / 2;
  if (!contains(b, p, reach)) return false;
  switch (s.type) {
    case "text":
    case "image":
      return true;
    case "rect": {
      if (solid || s.fill || !contains(b, p, -reach)) return true;
      return false;
    }
    case "ellipse": {
      const rx = s.w / 2, ry = s.h / 2;
      if (rx < 1 || ry < 1) return true;
      const d = Math.hypot((p[0] - s.x - rx) / rx, (p[1] - s.y - ry) / ry);
      if ((solid || s.fill) && d <= 1) return true;
      return Math.abs(d - 1) * Math.min(rx, ry) <= reach;
    }
    default: {
      const pts = s.points;
      if (pts.length === 1) return Math.hypot(p[0] - s.x - pts[0][0], p[1] - s.y - pts[0][1]) <= reach;
      const local: Pt = [p[0] - s.x, p[1] - s.y];
      for (let i = 1; i < pts.length; i++) if (distToSegment(local, pts[i - 1], pts[i]) <= reach) return true;
      return false;
    }
  }
}

/** The topmost shape at p (selected shapes count as solid). */
export function topHit(shapes: readonly Shape[], p: Pt, tol: number, selected: ReadonlySet<string> = new Set()) {
  for (let i = shapes.length - 1; i >= 0; i--) if (hitTest(shapes[i], p, tol, selected.has(shapes[i].id))) return shapes[i];
  return undefined;
}

export function translate<S extends Shape>(s: S, dx: number, dy: number): S {
  return { ...s, x: s.x + dx, y: s.y + dy };
}

/** Map a shape from one box to another (resizing a selection). Text keeps its proportions and scales its size. */
export function transform(s: Shape, from: Bounds, to: Bounds): Shape {
  const sx = from.w ? to.w / from.w : 1, sy = from.h ? to.h / from.h : 1;
  const x = to.x + (s.x - from.x) * sx, y = to.y + (s.y - from.y) * sy;
  switch (s.type) {
    case "pen":
    case "highlighter":
    case "line":
    case "arrow":
      return { ...s, x, y, points: s.points.map(([px, py]) => [px * sx, py * sy] as Pt) };
    case "text": {
      const k = Math.sqrt(sx * sy);
      return { ...s, x, y, size: s.size * k, w: s.w * k, h: s.h * k };
    }
    default:
      return { ...s, x, y, w: s.w * sx, h: s.h * sy };
  }
}

/** A line or arrow's two ends in world coordinates. */
export function ends(s: Shape & { points: Pt[] }): [Pt, Pt] {
  const a = s.points[0], b = s.points[s.points.length - 1];
  return [[s.x + a[0], s.y + a[1]], [s.x + b[0], s.y + b[1]]];
}

export function withEnds<S extends Shape & { points: Pt[] }>(s: S, a: Pt, b: Pt): S {
  return { ...s, x: a[0], y: a[1], points: [[0, 0], [b[0] - a[0], b[1] - a[1]]] };
}

// ---------- resizing ----------

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const CORNERS: Handle[] = ["nw", "ne", "se", "sw"];
export const EDGES: Handle[] = ["n", "e", "s", "w"];

export function handlePoint(b: Bounds, h: Handle): Pt {
  const x = h.includes("w") ? b.x : h.includes("e") ? b.x + b.w : b.x + b.w / 2;
  const y = h.includes("n") ? b.y : h.includes("s") ? b.y + b.h : b.y + b.h / 2;
  return [x, y];
}

const MIN_SIZE = 2;

/** Drag handle h of box b to p. lock keeps the proportions (⇧, or text and pictures). */
export function resizeBounds(b: Bounds, h: Handle, [px, py]: Pt, lock: boolean): Bounds {
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
  if (h.includes("w")) x0 = Math.min(px, x1 - MIN_SIZE);
  if (h.includes("e")) x1 = Math.max(px, x0 + MIN_SIZE);
  if (h.includes("n")) y0 = Math.min(py, y1 - MIN_SIZE);
  if (h.includes("s")) y1 = Math.max(py, y0 + MIN_SIZE);
  if (!lock || b.w <= 0 || b.h <= 0) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };

  const sx = (x1 - x0) / b.w, sy = (y1 - y0) / b.h;
  const k = h === "n" || h === "s" ? sy : h === "e" || h === "w" ? sx : Math.max(sx, sy);
  const w = b.w * k, hh = b.h * k;
  // the opposite side (or corner) stays put; an edge handle grows the other axis from the middle
  const x = h.includes("w") ? b.x + b.w - w : h.includes("e") ? b.x : b.x + (b.w - w) / 2;
  const y = h.includes("n") ? b.y + b.h - hh : h.includes("s") ? b.y : b.y + (b.h - hh) / 2;
  return { x, y, w, h: hh };
}

/** ⇧ while drawing: lines and arrows snap to 15°, rectangles and ellipses become squares and circles. */
export function constrain(kind: "box" | "line", a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (kind === "box") {
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    return [a[0] + Math.sign(dx || 1) * s, a[1] + Math.sign(dy || 1) * s];
  }
  const len = Math.hypot(dx, dy);
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
  return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
}

// ---------- camera ----------

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
export const toWorld = (c: Camera, [x, y]: Pt): Pt => [(x - c.x) / c.z, (y - c.y) / c.z];
export const toScreen = (c: Camera, [x, y]: Pt): Pt => [x * c.z + c.x, y * c.z + c.y];

/** Zoom to z keeping the world point under screen point p where it is. */
export function zoomAt(c: Camera, p: Pt, z: number): Camera {
  const nz = clampZoom(z);
  return { z: nz, x: p[0] - ((p[0] - c.x) * nz) / c.z, y: p[1] - ((p[1] - c.y) * nz) / c.z };
}

/** A camera that centres box b in a vw×vh view, at most maxZ, leaving pad px around it. */
export function fitCamera(b: Bounds, vw: number, vh: number, pad: number, maxZ = 1): Camera {
  const z = clampZoom(Math.min(maxZ, (vw - pad * 2) / Math.max(1, b.w), (vh - pad * 2) / Math.max(1, b.h)));
  return { z, x: vw / 2 - (b.x + b.w / 2) * z, y: vh / 2 - (b.y + b.h / 2) * z };
}

// ---------- undo ----------

export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(private limit = 200) {}

  /** Remember the state before a change. */
  push(before: T) {
    this.past.push(before);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current: T): T | undefined {
    const p = this.past.pop();
    if (p !== undefined) this.future.push(current);
    return p;
  }
  redo(current: T): T | undefined {
    const n = this.future.pop();
    if (n !== undefined) this.past.push(current);
    return n;
  }
  clear() {
    this.past = [];
    this.future = [];
  }
}

// ---------- the clipboard (pasteboard text is untrusted: rebuild every shape field by field) ----------

export const CLIP_MARK = "heycanvas/shapes@1\n";

export function serialize(shapes: Shape[], assets: Map<string, string>): string {
  const used: Record<string, string> = {};
  for (const s of shapes) if (s.type === "image" && assets.has(s.asset)) used[s.asset] = assets.get(s.asset)!;
  return CLIP_MARK + JSON.stringify({ shapes, assets: used });
}

const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, max = 100_000) => (typeof v === "string" ? v.slice(0, max) : "");
const pts = (v: unknown): Pt[] =>
  Array.isArray(v) ? v.slice(0, 20_000).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [num(p[0]), num(p[1])] as Pt) : [];
const COLOR = /^#[0-9a-f]{3,8}$/i;

export function sanitize(raw: unknown): Shape | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const width = typeof r.width === "number" && Number.isFinite(r.width) ? Math.min(64, Math.max(1, r.width)) : undefined;
  const base = {
    id: str(r.id, 64) || "s",
    x: num(r.x),
    y: num(r.y),
    color: COLOR.test(str(r.color, 16)) ? str(r.color) : "#1e1e22",
    seed: num(r.seed, 1),
    ...(width !== undefined ? { width } : {}),
  };
  const w = Math.max(0, num(r.w)), h = Math.max(0, num(r.h));
  switch (r.type) {
    case "pen":
    case "highlighter":
    case "line":
    case "arrow": {
      const p = pts(r.points);
      if (!p.length || (r.type !== "pen" && r.type !== "highlighter" && p.length < 2)) return null;
      return { ...base, type: r.type, points: r.type === "pen" || r.type === "highlighter" ? p : [p[0], p[p.length - 1]] };
    }
    case "rect":
    case "ellipse":
      return { ...base, type: r.type, w, h, ...(r.fill === true ? { fill: true } : {}) };
    case "text": {
      const text = str(r.text, 10_000);
      return text ? { ...base, type: "text", text, size: Math.max(1, num(r.size, 30)), w, h } : null;
    }
    case "image": {
      const asset = str(r.asset, 64);
      return asset ? { ...base, type: "image", asset, w, h } : null;
    }
    default:
      return null;
  }
}

/** Shapes copied from heycanvas (ours or another board), or null if the text is something else. */
export function parseClip(text: string): { shapes: Shape[]; assets: Map<string, string> } | null {
  if (!text.startsWith(CLIP_MARK)) return null;
  try {
    const data = JSON.parse(text.slice(CLIP_MARK.length));
    const assets = new Map<string, string>();
    for (const [k, v] of Object.entries(data?.assets ?? {})) if (typeof v === "string" && /^data:image\/(png|jpeg|gif|webp);base64,/.test(v)) assets.set(k.slice(0, 64), v);
    const shapes = (Array.isArray(data?.shapes) ? data.shapes : [])
      .slice(0, 5_000)
      .map(sanitize)
      .filter((s: Shape | null): s is Shape => !!s && (s.type !== "image" || assets.has(s.asset)));
    return { shapes, assets };
  } catch {
    return null;
  }
}
