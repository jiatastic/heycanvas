import type { Rect } from "./capture";
import type { Mark } from "./sketch";

/**
 * Claude's pointing layer (DESIGN.md "Claude's pointer"): built to be understood at a glance.
 * - a pen-nib pointer that flies to each target along an arc,
 * - a glowing dashed frame that fits the target, drawn in, then gently marching,
 * - a solid label pill right next to it (with a short leader line when it can't sit flush),
 * - an optional spotlight that dims everything but the current step.
 * Labels can be dragged by the user; their leader lines follow.
 */

export type GuideContext = {
  imageW: number;
  imageH: number;
  lumAt: (x: number, y: number) => number;
  avoid: () => Rect[];
  safe: Rect;
  /** How dense the screen is in a rect (0 blank … 1 text/images): labels go where they cover nothing. */
  busyIn?: (r: Rect) => number;
};

/** box: the drawn frame. zone: what must stay visible (for an underline, the text above it too). */
type Placed = { box: Rect; zone: Rect; pill?: HTMLElement; line?: SVGLineElement; dot?: SVGCircleElement };

const SVG = "http://www.w3.org/2000/svg";
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const PAD = 6; // frame breathing room around the target

export class Guide {
  onLayout?: () => void;

  private svg: SVGSVGElement;
  private pointer: HTMLElement;
  private spot: HTMLElement;
  private placed: Placed[] = [];
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;
  private pointerAt: { x: number; y: number } | null = null;

  constructor(private layer: HTMLElement) {
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.classList.add("guide-svg");
    this.spot = document.createElement("div");
    this.spot.className = "guide-spot";
    this.pointer = document.createElement("div");
    this.pointer.className = "guide-pointer";
    this.pointer.innerHTML = `<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
      <path d="M3 3 L26 11.5 Q29 13 26 14.6 L17.5 18 L14 26.5 Q12.6 29.5 11 26.4 Z" />
    </svg>`;
    layer.append(this.spot, this.svg, this.pointer);
  }

  // ---------- public API (same shape as the old Sketch) ----------

  clear() {
    this.generation++;
    this.queue = Promise.resolve();
    this.svg.replaceChildren();
    for (const p of this.placed) p.pill?.remove();
    this.placed = [];
    this.pointer.classList.remove("on");
    this.pointerAt = null;
    this.spotlight(null);
    this.onLayout?.();
  }

  /** Every frame and label on screen (CSS px). */
  obstacles(): Rect[] {
    const out: Rect[] = [];
    for (const p of this.placed) {
      out.push(p.zone);
      if (p.pill) out.push(this.pillRect(p.pill));
    }
    return out;
  }

  /** The last thing Claude pointed at: where the conversation is. */
  lastMark(): Rect | null {
    return this.placed.length ? this.placed[this.placed.length - 1].box : null;
  }

  /** Draggable labels, for the overlay's hit-testing. */
  hitRects(): Rect[] {
    return this.placed.filter((p) => p.pill).map((p) => this.pillRect(p.pill!));
  }

  /** Dim everything except `r` (teaching steps). */
  spotlight(r: Rect | null) {
    if (!r) {
      this.spot.classList.remove("on");
      return;
    }
    const pad = 10;
    Object.assign(this.spot.style, {
      left: `${r.x - pad}px`,
      top: `${r.y - pad}px`,
      width: `${r.w + pad * 2}px`,
      height: `${r.h + pad * 2}px`,
    });
    this.spot.classList.add("on");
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
      box = { x: mark.x * sx - 16, y: mark.y * sy - 16, w: 32, h: 32 };
    } else if (mark.kind === "circle") {
      const w = Math.max(mark.w * sx, 24), h = Math.max(mark.h * sy, 24);
      box = { x: mark.x * sx - w / 2, y: mark.y * sy - h / 2, w, h };
    } else {
      box = { x: mark.x * sx, y: mark.y * sy, w: Math.max(mark.w * sx, 24), h: Math.max(mark.h * sy, 24) };
    }
    const frame = mark.kind === "underline" ? box : { x: box.x - PAD, y: box.y - PAD, w: box.w + PAD * 2, h: box.h + PAD * 2 };
    const onDark = c.lumAt(box.x + box.w / 2, box.y + box.h / 2) < 0.5;
    // An underline sits under text: labels must not cover that text either.
    const zone = mark.kind === "underline" ? { x: frame.x, y: frame.y - 22, w: frame.w, h: frame.h + 22 } : frame;
    const placed: Placed = { box: frame, zone };
    this.placed.push(placed);

    // Label: flush beside the target if there's room, else nearby with a short leader line.
    let pill: HTMLElement | undefined;
    if (mark.label) {
      pill = document.createElement("div");
      pill.className = `guide-pill ${onDark ? "on-dark" : "on-light"}`;
      pill.innerHTML = `<span class="n"></span><span class="t"></span>`;
      pill.querySelector(".n")!.textContent = mark.n;
      pill.querySelector(".t")!.textContent = mark.label;
      this.layer.append(pill);
      const at = this.placePill(zone, pill.offsetWidth, pill.offsetHeight, c, mark.kind === "underline");
      pill.style.left = `${at.x}px`;
      pill.style.top = `${at.y}px`;
      placed.pill = pill;
      this.makeDraggable(placed);
    }
    this.onLayout?.();

    const gen = this.generation;
    // One failed animation must never stall the marks after it.
    this.queue = this.queue
      .then(() => (gen === this.generation ? this.perform(mark, frame, placed, onDark) : undefined))
      .catch((e) => {
        console.warn("[guide]", e);
        placed.pill?.classList.add("in");
      });
  }

  // ---------- performance: fly, draw, label ----------

  private async perform(mark: Mark, frame: Rect, placed: Placed, onDark: boolean) {
    const gen = this.generation;
    const tip = mark.kind === "underline" ? { x: frame.x + frame.w, y: frame.y + frame.h } : { x: frame.x + frame.w - 4, y: frame.y + frame.h - 4 };
    await this.fly(tip);
    if (gen !== this.generation) return;

    const g = document.createElementNS(SVG, "g");
    g.setAttribute("class", `guide-mark ${onDark ? "on-dark" : "on-light"}`);
    let shape: SVGGeometryElement;
    if (mark.kind === "underline") {
      shape = document.createElementNS(SVG, "line");
      shape.setAttribute("x1", String(frame.x));
      shape.setAttribute("y1", String(frame.y + frame.h / 2));
      shape.setAttribute("x2", String(frame.x + frame.w));
      shape.setAttribute("y2", String(frame.y + frame.h / 2));
      shape.classList.add("stroke-solid");
    } else if (mark.kind === "point") {
      shape = document.createElementNS(SVG, "circle");
      shape.setAttribute("cx", String(frame.x + frame.w / 2));
      shape.setAttribute("cy", String(frame.y + frame.h / 2));
      shape.setAttribute("r", String(frame.w / 2));
    } else {
      shape = document.createElementNS(SVG, "rect");
      shape.setAttribute("x", String(frame.x));
      shape.setAttribute("y", String(frame.y));
      shape.setAttribute("width", String(frame.w));
      shape.setAttribute("height", String(frame.h));
      shape.setAttribute("rx", String(Math.min(12, frame.h / 2)));
    }
    g.append(shape);
    this.svg.append(g);

    // Draw in, then settle into a slow marching dash (frames) / stay solid (underlines).
    // Length computed by hand: getTotalLength() isn't supported on <rect>/<circle> everywhere.
    const len = Math.max(
      1,
      mark.kind === "underline" ? frame.w : mark.kind === "point" ? Math.PI * frame.w : 2 * (frame.w + frame.h) - (8 - 2 * Math.PI) * Math.min(12, frame.h / 2),
    );
    shape.style.strokeDasharray = `${len}`;
    shape.style.strokeDashoffset = `${len}`;
    const drawMs = Math.min(420, 160 + len * 0.6);
    shape.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], {
      duration: drawMs,
      easing: "cubic-bezier(0.77, 0, 0.175, 1)",
      fill: "forwards",
    });
    await wait(drawMs); // timers, not `.finished`: that promise doesn't always settle (seen in headless Chromium)
    if (gen !== this.generation) return;
    if (mark.kind !== "underline") {
      shape.getAnimations().forEach((a) => a.cancel());
      shape.style.strokeDasharray = "";
      shape.style.strokeDashoffset = "";
      g.classList.add("live");
    }

    if (placed.pill) {
      this.drawLeader(placed);
      placed.pill.classList.add("in");
    }
  }

  /** The nib glides along an arc from where it was (or the user's cursor) to the target. */
  /** Claude's pointer flies here (also used by the whiteboard while it draws). */
  async fly(to: { x: number; y: number }) {
    const from = this.pointerAt ?? { x: to.x + 120, y: to.y + 160 };
    this.pointer.classList.add("on");
    const dx = to.x - from.x, dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.pointer.style.transform = `translate(${to.x}px, ${to.y}px)`;
      this.pointerAt = to;
      return;
    }
    const bend = Math.min(140, dist * 0.25);
    const cx = (from.x + to.x) / 2 - (dy / (dist || 1)) * bend;
    const cy = (from.y + to.y) / 2 + (dx / (dist || 1)) * bend;
    const frames: Keyframe[] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, u = 1 - t;
      const x = u * u * from.x + 2 * u * t * cx + t * t * to.x;
      const y = u * u * from.y + 2 * u * t * cy + t * t * to.y;
      frames.push({ transform: `translate(${x}px, ${y}px)` });
    }
    const duration = Math.min(700, Math.max(260, dist * 0.9));
    this.pointer.animate(frames, { duration, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "forwards" });
    await wait(duration);
    this.pointer.style.transform = `translate(${to.x}px, ${to.y}px)`;
    this.pointerAt = to;
  }

  // ---------- labels ----------

  private pillRect(p: HTMLElement): Rect {
    return { x: p.offsetLeft, y: p.offsetTop, w: p.offsetWidth, h: p.offsetHeight };
  }

  /**
   * Labels stay close: flush beside the target, nudged along its edge, or a short hop out to a blank spot.
   * A solid pill covering a bit of text is fine (the user can drag it); a long leader line across text is not.
   * Never on a mark, another label, the note or a diagram.
   */
  private placePill(zone: Rect, w: number, h: number, c: GuideContext, inLine = false) {
    const gap = 8;
    const midY = zone.y + zone.h / 2 - h / 2;
    const midX = zone.x + zone.w / 2 - w / 2;
    const cands: { x: number; y: number; side?: boolean }[] = [];
    for (const out of [0, 28, 56, 96]) {
      cands.push({ x: zone.x + zone.w + gap + out, y: midY, side: true });
      cands.push({ x: zone.x - gap - w - out, y: midY, side: true });
      for (const x of [zone.x, midX, zone.x + zone.w - w]) {
        cands.push({ x, y: zone.y + zone.h + gap + out });
        cands.push({ x, y: zone.y - gap - h - out });
      }
    }
    const avoid = [...c.avoid(), ...this.obstacles()].filter((r) => r !== zone);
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
      let score = (inLine && p.side ? 160 : 0) + dist * 2.5 + Math.max(0, dist - 40) * 4 + (c.busyIn?.(r) ?? 0) * 140;
      if (dist > 14 && c.busyIn) {
        // the corridor the leader line would cross
        const x0 = Math.min(r.x + w, zone.x + zone.w), x1 = Math.max(r.x, zone.x);
        const y0 = Math.min(r.y + h, zone.y + zone.h), y1 = Math.max(r.y, zone.y);
        const corridor = { x: Math.min(x0, x1) - 3, y: Math.min(y0, y1) - 3, w: Math.abs(x1 - x0) + 6, h: Math.abs(y1 - y0) + 6 };
        score += c.busyIn(corridor) * dist * 1.5;
      }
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

  /** A short line from the label to the frame, only when they don't touch. */
  private drawLeader(p: Placed) {
    const pill = p.pill!;
    const r = this.pillRect(pill);
    const f = p.box;
    const pc = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    // nearest point on the frame to the pill centre, and on the pill to the frame centre
    const onFrame = { x: Math.min(Math.max(pc.x, f.x), f.x + f.w), y: Math.min(Math.max(pc.y, f.y), f.y + f.h) };
    const fc = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
    const onPill = { x: Math.min(Math.max(fc.x, r.x), r.x + r.w), y: Math.min(Math.max(fc.y, r.y), r.y + r.h) };
    const far = Math.hypot(onFrame.x - onPill.x, onFrame.y - onPill.y) > 14;
    if (!p.line) {
      p.line = document.createElementNS(SVG, "line");
      p.dot = document.createElementNS(SVG, "circle");
      p.dot.setAttribute("r", "3.5");
      const cls = pill.classList.contains("on-dark") ? "on-dark" : "on-light";
      p.line.setAttribute("class", `guide-leader ${cls}`);
      p.dot.setAttribute("class", `guide-leader-dot ${cls}`);
      this.svg.append(p.line, p.dot);
    }
    p.line.style.display = p.dot!.style.display = far ? "" : "none";
    p.line.setAttribute("x1", String(onPill.x));
    p.line.setAttribute("y1", String(onPill.y));
    p.line.setAttribute("x2", String(onFrame.x));
    p.line.setAttribute("y2", String(onFrame.y));
    p.dot!.setAttribute("cx", String(onFrame.x));
    p.dot!.setAttribute("cy", String(onFrame.y));
  }

  private makeDraggable(p: Placed) {
    const pill = p.pill!;
    pill.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      pill.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY, left: pill.offsetLeft, top: pill.offsetTop };
      pill.classList.add("dragging");
      this.onDrag?.(true);
      const move = (ev: PointerEvent) => {
        pill.style.left = `${start.left + ev.clientX - start.x}px`;
        pill.style.top = `${start.top + ev.clientY - start.y}px`;
        this.drawLeader(p);
      };
      const up = () => {
        pill.removeEventListener("pointermove", move);
        pill.removeEventListener("pointerup", up);
        pill.removeEventListener("pointercancel", up);
        pill.classList.remove("dragging");
        this.onDrag?.(false);
        this.onLayout?.();
      };
      pill.addEventListener("pointermove", move);
      pill.addEventListener("pointerup", up);
      pill.addEventListener("pointercancel", up);
    });
  }

  /** Dragging needs the whole overlay to take the mouse. */
  onDrag?: (active: boolean) => void;
}
