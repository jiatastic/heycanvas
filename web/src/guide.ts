import type { Rect } from "./capture";

export type DrawKind = "underline" | "circle" | "box" | "point";
/** One thing Claude points at, in screenshot pixels. */
export type Mark = {
  n: string;
  kind: DrawKind;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  /** A drag step: where to drop it (centre, and size if it's a control). */
  to?: { x: number; y: number; w?: number; h?: number };
};

/**
 * Claude's pointing layer (DESIGN.md "Claude's pointer"): a friend with a marker, drawing on your screen.
 * - the pointer (a small triangle, Claude's cursor) swoops to the target along an arc, then *is* the pen:
 *   its tip rides the stroke while it draws a loose loop around the target, a bit more than one turn,
 * - a handwritten note next to it, written in a character at a time,
 * - a hand-drawn arrow from the note to the loop when they're apart,
 * - for a drag step, a second small loop on the drop spot and a long arrow from the one to the other,
 * - a check mark over the target when the learner gets it right.
 * Ink is one marker blue (deep on light screens, light on dark ones) with a thin halo so it reads on anything.
 * Nothing else on the screen is dimmed or covered. Notes can be dragged; their arrows follow.
 */

export type GuideContext = {
  imageW: number;
  imageH: number;
  lumAt: (x: number, y: number) => number;
  avoid: () => Rect[];
  safe: Rect;
  /** How dense the screen is in a rect (0 blank … 1 text/images): notes go where they cover nothing. */
  busyIn?: (r: Rect) => number;
};

export type Ellipse = { cx: number; cy: number; rx: number; ry: number };
/** box: the target. zone: what must stay visible (the loop's bounds; for an underline, the text above it too). */
type Placed = {
  box: Rect;
  zone: Rect;
  loop?: Ellipse;
  onDark: boolean;
  note?: HTMLElement;
  label?: string;
  arrow?: SVGGElement;
  /** Drag steps: the drop spot, and the loop drawn round it (the note goes there: "拖到这里"). */
  to?: Rect;
  drop?: Ellipse;
};

const SVG = "http://www.w3.org/2000/svg";
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The pointer's resting angle: tip up and to the left, like a cursor. */
const REST = -35;
/** From the triangle's centre to its tip. The tip, not the centre, touches what it points at. */
const TIP = 10.7;
const tipOffset = (deg: number) => {
  const r = (deg * Math.PI) / 180;
  return { x: -Math.sin(r) * TIP, y: Math.cos(r) * TIP }; // centre = tip + this
};
const NOTE_FONT = `22px "Canvas Hand"`;

type P = { x: number; y: number };

/** Deterministic wobble per mark, so a redraw (drag) doesn't change the drawing. */
export function rng(seed: number) {
  let s = (seed % 2147483646) + 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** A smooth path through points (Catmull-Rom as cubic Béziers). */
export function smooth(pts: P[]): string {
  const f = (n: number) => n.toFixed(1);
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    d += `C${f(p1.x + (p2.x - p0.x) / 6)} ${f(p1.y + (p2.y - p0.y) / 6)} ${f(p2.x - (p3.x - p1.x) / 6)} ${f(p2.y - (p3.y - p1.y) / 6)} ${f(p2.x)} ${f(p2.y)}`;
  }
  return d;
}

/** The ellipse a hand would draw round a box: it clears the corners without swallowing the neighbours. */
export function ellipseFor(b: Rect): Ellipse {
  const a = b.w / 2, c = b.h / 2;
  return { cx: b.x + a, cy: b.y + c, rx: a * 1.15 + 9, ry: c * 1.15 + 9 };
}

/** A loose loop: starts up-left, goes round clockwise a little more than once, never quite closes on itself. */
export function loopPath(e: Ellipse, rnd: () => number): string {
  const start = Math.PI * (1.08 + rnd() * 0.08);
  const sweep = Math.PI * 2 + 0.45 + rnd() * 0.2;
  const tilt = (-2 - rnd() * 3) * (Math.PI / 180);
  const wob = rnd() * Math.PI * 2;
  const N = 44;
  const pts: P[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const a = start + sweep * t;
    // grows a little as it goes round, so the overshoot passes outside the start
    const grow = 0.96 + 0.09 * t + 0.025 * Math.sin(a * 2 + wob);
    const x = Math.cos(a) * e.rx * grow, y = Math.sin(a) * e.ry * grow;
    pts.push({ x: e.cx + x * Math.cos(tilt) - y * Math.sin(tilt), y: e.cy + x * Math.sin(tilt) + y * Math.cos(tilt) });
  }
  return smooth(pts);
}

/** A marker underline: slightly rising, slightly bowed. */
function underlinePath(b: Rect, rnd: () => number): string {
  const y = b.y + b.h / 2;
  const x0 = b.x - 3, x1 = b.x + b.w + 4;
  const pts: P[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    pts.push({ x: x0 + (x1 - x0) * t, y: y + 1.5 - 3 * t + Math.sin(t * Math.PI) * 1.6 + (rnd() - 0.5) * 0.8 });
  }
  return smooth(pts);
}

/** An arrow with a gentle bend and an open two-stroke head. */
export function arrowPath(a: P, b: P, bendSign: number): string {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
  const bend = Math.min(len * 0.22, 26) * bendSign;
  const c = { x: (a.x + b.x) / 2 + nx * bend, y: (a.y + b.y) / 2 + ny * bend };
  const ang = Math.atan2(b.y - c.y, b.x - c.x);
  const L = Math.min(11, len * 0.4), spread = 0.5;
  const h1 = { x: b.x + Math.cos(ang + Math.PI - spread) * L, y: b.y + Math.sin(ang + Math.PI - spread) * L };
  const h2 = { x: b.x + Math.cos(ang + Math.PI + spread) * L, y: b.y + Math.sin(ang + Math.PI + spread) * L };
  const f = (n: number) => n.toFixed(1);
  return `M${f(a.x)} ${f(a.y)}Q${f(c.x)} ${f(c.y)} ${f(b.x)} ${f(b.y)}M${f(h1.x)} ${f(h1.y)}L${f(b.x)} ${f(b.y)}L${f(h2.x)} ${f(h2.y)}`;
}

/** Where a ray from the ellipse's centre towards `to` leaves it, pushed out by `out`. */
export function onEllipse(e: Ellipse, to: P, out: number): P {
  const dx = to.x - e.cx, dy = to.y - e.cy;
  const s = 1 / Math.sqrt((dx / e.rx) ** 2 + (dy / e.ry) ** 2 || 1);
  const len = Math.hypot(dx, dy) || 1;
  return { x: e.cx + dx * s + (dx / len) * out, y: e.cy + dy * s + (dy / len) * out };
}

/** Nearest point on a rect's edge to `to`, pushed out by `out`. */
function onRect(r: Rect, to: P, out: number): P {
  const x = Math.min(Math.max(to.x, r.x - out), r.x + r.w + out);
  const y = Math.min(Math.max(to.y, r.y - out), r.y + r.h + out);
  return { x, y };
}

export class Guide {
  onLayout?: () => void;

  private svg: SVGSVGElement;
  private pointer: HTMLElement;
  private placed: Placed[] = [];
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;
  private pointerAt: { x: number; y: number } | null = null;
  private seed = 1;

  constructor(private layer: HTMLElement) {
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.classList.add("guide-svg");
    this.pointer = document.createElement("div");
    this.pointer.className = "guide-pointer";
    // centroid at (10,10), tip up
    this.pointer.innerHTML = `<svg width="20" height="20" viewBox="0 0 20 20" overflow="visible" aria-hidden="true"><path d="M10 -0.7 L16.6 15.3 L3.4 15.3 Z" /></svg>`;
    layer.append(this.svg, this.pointer);
  }

  // ---------- public API ----------

  clear() {
    this.generation++;
    this.queue = Promise.resolve();
    this.svg.replaceChildren();
    for (const p of this.placed) p.note?.remove();
    this.placed = [];
    this.pointer.classList.remove("on");
    this.pointerAt = null;
    this.onLayout?.();
  }

  /** Every mark and note on screen (CSS px). */
  obstacles(): Rect[] {
    const out: Rect[] = [];
    for (const p of this.placed) {
      out.push(p.zone);
      if (p.to) out.push({ x: p.to.x - 14, y: p.to.y - 14, w: p.to.w + 28, h: p.to.h + 28 });
      if (p.note) out.push(this.noteRect(p.note));
    }
    return out;
  }

  /** The last thing Claude pointed at: where the conversation is. */
  lastMark(): Rect | null {
    return this.placed.length ? this.placed[this.placed.length - 1].box : null;
  }

  /** Draggable notes, for the overlay's hit-testing. */
  hitRects(): Rect[] {
    return this.placed.filter((p) => p.note).map((p) => this.noteRect(p.note!));
  }

  /** Where the user's cursor is, so the pointer can take off from there the first time. */
  setOrigin(x: number, y: number) {
    if (!this.pointerAt) this.pointerAt = { x, y };
  }

  add(mark: Mark, c: GuideContext) {
    const sx = window.innerWidth / c.imageW;
    const sy = window.innerHeight / c.imageH;
    let box: Rect;
    if (mark.kind === "underline") {
      box = { x: mark.x * sx, y: mark.y * sy - 4, w: Math.max(mark.w * sx, 12), h: 6 };
    } else if (mark.kind === "point") {
      box = { x: mark.x * sx - 12, y: mark.y * sy - 12, w: 24, h: 24 };
    } else if (mark.kind === "circle") {
      const w = Math.max(mark.w * sx, 20), h = Math.max(mark.h * sy, 20);
      box = { x: mark.x * sx - w / 2, y: mark.y * sy - h / 2, w, h };
    } else {
      box = { x: mark.x * sx, y: mark.y * sy, w: Math.max(mark.w * sx, 20), h: Math.max(mark.h * sy, 20) };
    }
    const onDark = c.lumAt(box.x + box.w / 2, box.y + box.h / 2) < 0.5;
    let placed: Placed;
    if (mark.kind === "underline") {
      // An underline sits under text: notes must not cover that text either.
      placed = { box, zone: { x: box.x - 4, y: box.y - 22, w: box.w + 8, h: box.h + 26 }, onDark };
    } else {
      const loop = ellipseFor(box);
      const zone = { x: loop.cx - loop.rx * 1.06 - 3, y: loop.cy - loop.ry * 1.06 - 3, w: loop.rx * 2.12 + 6, h: loop.ry * 2.12 + 6 };
      placed = { box, zone, loop, onDark };
    }
    if (mark.to) {
      const w = Math.max((mark.to.w ?? 28) * sx, 20), h = Math.max((mark.to.h ?? 28) * sy, 20);
      placed.to = { x: mark.to.x * sx - w / 2, y: mark.to.y * sy - h / 2, w, h };
    }
    this.placed.push(placed);
    this.onLayout?.();

    const gen = this.generation;
    const seed = this.seed++ * 7919;
    // One failed animation must never stall the marks after it.
    this.queue = this.queue
      .then(() => (gen === this.generation ? this.perform(mark, placed, c, seed) : undefined))
      .catch((e) => {
        console.warn("[guide]", e);
        if (placed.note) {
          placed.note.textContent = placed.label ?? "";
          placed.note.classList.add("in");
        }
      });
  }

  /** The learner got it: a quick check mark over the last target. */
  tick() {
    const p = this.placed[this.placed.length - 1];
    if (!p) return;
    const b = p.box;
    const s = Math.max(14, Math.min(22, b.h * 0.7));
    const at = { x: b.x + b.w + 4, y: b.y + b.h * 0.15 };
    const rnd = rng(this.seed++ * 31);
    const d = smooth([
      { x: at.x - s * 0.55, y: at.y + s * 0.05 },
      { x: at.x - s * 0.2 + rnd(), y: at.y + s * 0.45 },
      { x: at.x + s * 0.15, y: at.y - s * 0.15 + rnd() },
      { x: at.x + s * 0.55, y: at.y - s * 0.75 },
    ]);
    this.strokes(d, `guide-tick ${p.onDark ? "on-dark" : "on-light"}`, 200);
  }

  // ---------- performance: fly, draw, write ----------

  private async perform(mark: Mark, placed: Placed, c: GuideContext, seed: number) {
    const gen = this.generation;
    const rnd = rng(seed);
    const tone = placed.onDark ? "on-dark" : "on-light";
    const d = placed.loop ? loopPath(placed.loop, rnd) : underlinePath(placed.box, rnd);

    // fly to where the pen goes down, then ride the stroke while it draws
    const probe = document.createElementNS(SVG, "path");
    probe.setAttribute("d", d);
    this.svg.append(probe);
    const len = probe.getTotalLength();
    const startPt = probe.getPointAtLength(0);
    const ride: P[] = [];
    for (let i = 0; i <= 40; i++) {
      const q = probe.getPointAtLength((len * i) / 40);
      ride.push({ x: q.x, y: q.y });
    }
    probe.remove();

    await this.fly(startPt);
    if (gen !== this.generation) return;
    const drawMs = reduced() ? 0 : Math.min(620, 260 + len * 0.9);
    this.strokes(d, `guide-mark ${tone}`, drawMs);
    await this.ride(ride, drawMs);
    if (gen !== this.generation) return;
    // pen up: park just outside the loop's lower right, like a cursor next to what it means, not on top of it
    if (placed.loop) {
      const e = placed.loop;
      await this.fly(onEllipse(e, { x: e.cx + e.rx, y: e.cy + e.ry }, 3));
      if (gen !== this.generation) return;
    }

    if (placed.to && placed.loop) {
      // drag: a smaller loop on the drop spot, then the path from one to the other
      const drop = ellipseFor(placed.to);
      placed.drop = drop;
      const dropTone = c.lumAt(drop.cx, drop.cy) < 0.5 ? "on-dark" : "on-light";
      this.strokes(loopPath(drop, rnd), `guide-mark ${dropTone}`, reduced() ? 0 : 380);
      await wait(reduced() ? 0 : 380);
      if (gen !== this.generation) return;
      const a = onEllipse(placed.loop, { x: drop.cx, y: drop.cy }, 6);
      const b = onEllipse(drop, { x: placed.loop.cx, y: placed.loop.cy }, 6);
      this.strokes(arrowPath(a, b, 1), `guide-arrow ${tone}`, reduced() ? 0 : 320);
      await this.fly(b);
      if (gen !== this.generation) return;
    }
    if (mark.label) {
      await this.write(placed, mark.label, c, gen);
    }
  }

  /** Draw a path (with its halo) stroke by stroke over `ms`. */
  private strokes(d: string, cls: string, ms: number): SVGGElement {
    const g = document.createElementNS(SVG, "g");
    g.setAttribute("class", cls);
    for (const role of ["halo", "ink"]) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      path.setAttribute("class", role);
      g.append(path);
    }
    this.svg.append(g);
    if (ms > 0) {
      for (const path of g.querySelectorAll("path")) {
        const len = Math.max(1, path.getTotalLength());
        path.style.strokeDasharray = `${len}`;
        path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: ms, easing: "cubic-bezier(0.45, 0, 0.25, 1)", fill: "forwards" });
      }
      // drop the dash once drawn, so later redraws (drags) aren't clipped
      setTimeout(() => {
        for (const path of g.querySelectorAll("path")) {
          path.getAnimations().forEach((a) => a.cancel());
          path.style.strokeDasharray = "";
        }
      }, ms + 30);
    }
    return g;
  }

  /** The pointer's tip follows the pen along `pts` over `ms`. */
  private async ride(pts: P[], ms: number) {
    const rest = tipOffset(REST);
    const place = (p: P) => `translate(${p.x + rest.x - 10}px, ${p.y + rest.y - 10}px) rotate(${REST}deg)`;
    const end = pts[pts.length - 1];
    if (ms > 0) {
      this.pointer.getAnimations().forEach((a) => a.cancel());
      this.pointer.animate(
        pts.map((p) => ({ transform: place(p) })),
        { duration: ms, easing: "cubic-bezier(0.45, 0, 0.25, 1)", fill: "forwards" },
      );
      this.pointer.classList.add("drawing");
      await wait(ms);
      this.pointer.classList.remove("drawing");
    }
    this.pointer.style.transform = place(end);
    this.pointerAt = { x: end.x + rest.x, y: end.y + rest.y };
  }

  /** The note: placed, written in a character at a time, then the arrow drawn from it to the mark. */
  private async write(placed: Placed, label: string, c: GuideContext, gen: number) {
    // Handwriting is a web font: measure only once it's loaded, or the note lands in the wrong place.
    await Promise.race([document.fonts.load(NOTE_FONT, label).catch(() => undefined), wait(900)]);
    if (gen !== this.generation) return;
    const note = document.createElement("div");
    note.className = `guide-note ${placed.onDark ? "on-dark" : "on-light"}`;
    note.textContent = label;
    this.layer.append(note);
    const w = note.offsetWidth, h = note.offsetHeight;
    const at = this.placeNote(placed, w, h, c);
    note.style.left = `${at.x}px`;
    note.style.top = `${at.y}px`;
    note.style.width = `${w}px`;
    note.textContent = "";
    placed.note = note;
    placed.label = label;
    this.makeDraggable(placed);
    this.onLayout?.();

    note.classList.add("in");
    await this.typeIn(note, label, gen);
    if (gen !== this.generation) return;
    this.drawArrow(placed, reduced() ? 0 : 240);
  }

  /** The words appear a character at a time, quick and a little uneven, like someone writing. */
  private async typeIn(el: HTMLElement, text: string, gen: number) {
    if (reduced()) {
      el.textContent = text;
      return;
    }
    const chars = [...text];
    for (let i = 1; i <= chars.length; i++) {
      if (gen !== this.generation) return;
      el.textContent = chars.slice(0, i).join("");
      await wait(22 + Math.random() * 30);
    }
  }

  /**
   * Claude's pointer swoops here (also used by the whiteboard while it draws): a parabolic arc that bows upward,
   * eased in and out, the triangle turning to face its direction of travel and swelling a little mid-flight,
   * then settling back to its resting angle with the tip on `to`.
   */
  async fly(to: { x: number; y: number }) {
    const rest = tipOffset(REST);
    const end = { x: to.x + rest.x, y: to.y + rest.y };
    const from = this.pointerAt ?? { x: end.x + 140, y: end.y + 180 };
    const place = (p: { x: number; y: number }, deg: number, scale = 1) => `translate(${p.x - 10}px, ${p.y - 10}px) rotate(${deg}deg) scale(${scale})`;
    this.pointer.classList.add("on");
    const dist = Math.hypot(end.x - from.x, end.y - from.y);
    if (dist < 2 || reduced()) {
      this.pointer.getAnimations().forEach((a) => a.cancel());
      this.pointer.style.transform = place(end, REST);
      this.pointerAt = end;
      return;
    }
    const lift = Math.min(dist * 0.22, 90);
    const ctl = { x: (from.x + end.x) / 2, y: (from.y + end.y) / 2 - lift };
    const N = 36;
    const frames: Keyframe[] = [];
    let prev = REST;
    for (let i = 0; i <= N; i++) {
      const p = i / N;
      const t = p * p * (3 - 2 * p); // smoothstep
      const u = 1 - t;
      const pt = { x: u * u * from.x + 2 * u * t * ctl.x + t * t * end.x, y: u * u * from.y + 2 * u * t * ctl.y + t * t * end.y };
      // face the tangent (tip points "up" at 0°), unwrapped so it never spins the long way round
      let deg = (Math.atan2(2 * u * (ctl.y - from.y) + 2 * t * (end.y - ctl.y), 2 * u * (ctl.x - from.x) + 2 * t * (end.x - ctl.x)) * 180) / Math.PI + 90;
      while (deg - prev > 180) deg -= 360;
      while (deg - prev < -180) deg += 360;
      // ease from rest into the heading, and back to rest for the landing
      const settle = Math.min(1, p / 0.15, (1 - p) / 0.2);
      const shown = REST + (deg - REST) * Math.max(0, settle);
      prev = deg;
      frames.push({ transform: place(pt, shown, 1 + Math.sin(p * Math.PI) * 0.3) });
    }
    const duration = Math.min(1000, Math.max(dist < 140 ? 240 : 440, dist * 1.0));
    this.pointer.getAnimations().forEach((a) => a.cancel());
    this.pointer.animate(frames, { duration, easing: "linear", fill: "forwards" });
    this.pointer.classList.add("flying");
    await wait(duration);
    this.pointer.classList.remove("flying");
    this.pointer.style.transform = place(end, REST);
    this.pointerAt = end;
  }

  // ---------- notes ----------

  private noteRect(n: HTMLElement): Rect {
    return { x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight };
  }

  /**
   * Notes sit a short hop from the mark (room for a little arrow), on a blank spot if there is one.
   * Never on a mark, another note, the panel or a diagram.
   */
  private placeNote(placed: Placed, w: number, h: number, c: GuideContext) {
    const d = placed.drop;
    const zone = d ? { x: d.cx - d.rx - 3, y: d.cy - d.ry - 3, w: d.rx * 2 + 6, h: d.ry * 2 + 6 } : placed.zone;
    const inLine = !placed.loop;
    const gap = inLine ? 10 : 22;
    const midY = zone.y + zone.h / 2 - h / 2;
    const midX = zone.x + zone.w / 2 - w / 2;
    const cands: { x: number; y: number; side?: boolean }[] = [];
    for (const out of [0, 22, 48, 84]) {
      for (const dy of [0, -h * 0.9, h * 0.9]) {
        cands.push({ x: zone.x + zone.w + gap + out, y: midY + dy, side: true });
        cands.push({ x: zone.x - gap - w - out, y: midY + dy, side: true });
      }
      for (const x of [zone.x + zone.w * 0.55, midX, zone.x + zone.w * 0.45 - w]) {
        cands.push({ x, y: zone.y + zone.h + gap * 0.6 + out });
        cands.push({ x, y: zone.y - gap * 0.6 - h - out });
      }
    }
    const avoid = [...c.avoid(), ...this.obstacles()].filter((r) => r !== placed.zone);
    const inside = (r: Rect) => r.x >= c.safe.x && r.y >= c.safe.y && r.x + r.w <= c.safe.x + c.safe.w && r.y + r.h <= c.safe.y + c.safe.h;
    const hits = (r: Rect) => avoid.some((a) => r.x < a.x + a.w && r.x + r.w > a.x && r.y < a.y + a.h && r.y + r.h > a.y);
    let best: { x: number; y: number } | null = null;
    let bestScore = Infinity;
    for (const p of cands) {
      const r = { x: p.x, y: p.y, w, h };
      if (!inside(r) || hits(r)) continue;
      const dx = Math.max(zone.x - (r.x + w), r.x - (zone.x + zone.w), 0);
      const dy = Math.max(zone.y - (r.y + h), r.y - (zone.y + zone.h), 0);
      const dist = Math.hypot(dx, dy);
      // Underlined words sit in a line of text, and the next mark is often the next word: go above/below instead.
      // Handwriting over text is hard to read: blank space matters more than for a solid label.
      const score = (inLine && p.side ? 160 : 0) + dist * 2 + Math.max(0, dist - 50) * 4 + (c.busyIn?.(r) ?? 0) * 260;
      if (score < bestScore) {
        bestScore = score;
        best = p;
      }
    }
    return (
      best ?? {
        x: Math.min(Math.max(zone.x + zone.w + gap, c.safe.x), c.safe.x + c.safe.w - w),
        y: Math.min(Math.max(midY, c.safe.y), c.safe.y + c.safe.h - h),
      }
    );
  }

  /** A small arrow from the note to the mark, only when they're apart. Redrawn (instantly) while the note is dragged. */
  private drawArrow(p: Placed, ms: number) {
    p.arrow?.remove();
    p.arrow = undefined;
    const r = this.noteRect(p.note!);
    const nc = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    const anchor = p.drop ?? p.loop;
    const target = anchor ? onEllipse(anchor, nc, 5) : onRect(p.box, nc, 4);
    const from = onRect({ x: r.x + 2, y: r.y + 3, w: r.w - 4, h: r.h - 6 }, target, 5);
    const len = Math.hypot(target.x - from.x, target.y - from.y);
    if (len < 18) return;
    // bend away from the note's middle, so the arrow curls round rather than cutting back across the words
    const bendSign = (target.x - from.x) * (nc.y - from.y) - (target.y - from.y) * (nc.x - from.x) > 0 ? 1 : -1;
    p.arrow = this.strokes(arrowPath(from, target, bendSign), `guide-arrow ${p.onDark ? "on-dark" : "on-light"}`, ms);
  }

  private makeDraggable(p: Placed) {
    const note = p.note!;
    note.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      note.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY, left: note.offsetLeft, top: note.offsetTop };
      note.classList.add("dragging");
      this.onDrag?.(true);
      const move = (ev: PointerEvent) => {
        note.style.left = `${start.left + ev.clientX - start.x}px`;
        note.style.top = `${start.top + ev.clientY - start.y}px`;
        this.drawArrow(p, 0);
      };
      const up = () => {
        note.removeEventListener("pointermove", move);
        note.removeEventListener("pointerup", up);
        note.removeEventListener("pointercancel", up);
        note.classList.remove("dragging");
        this.onDrag?.(false);
        this.onLayout?.();
      };
      note.addEventListener("pointermove", move);
      note.addEventListener("pointerup", up);
      note.addEventListener("pointercancel", up);
    });
  }

  /** Dragging needs the whole overlay to take the mouse. */
  onDrag?: (active: boolean) => void;
}
