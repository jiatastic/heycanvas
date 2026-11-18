import { getStroke, type StrokeOptions } from "perfect-freehand";
import type { Rect } from "./capture";

type Point = [x: number, y: number, pressure: number];

const INK = "#d61fb4"; // fuchsia: see DESIGN.md "Ink colour" for why not red
const HALO = "rgba(255, 255, 255, 0.7)";

// Same feel as Excalidraw's freedraw tool (which is also perfect-freehand).
const STROKE: StrokeOptions = {
  size: 6,
  thinning: 0.6,
  smoothing: 0.5,
  streamline: 0.5,
  simulatePressure: true,
  easing: (t) => Math.sin((t * Math.PI) / 2),
  last: true,
};

const avg = (a: number, b: number) => (a + b) / 2;

function outlinePath(points: number[][]): Path2D | null {
  const len = points.length;
  if (len < 4) return null;
  let a = points[0];
  let b = points[1];
  const c = points[2];
  let d = `M${a[0]},${a[1]} Q${b[0]},${b[1]} ${avg(b[0], c[0])},${avg(b[1], c[1])} T`;
  for (let i = 2; i < len - 1; i++) {
    a = points[i];
    b = points[i + 1];
    d += `${avg(a[0], b[0])},${avg(a[1], b[1])} `;
  }
  return new Path2D(d + "Z");
}

/** The user's marks: a full-screen canvas in CSS px, drawn at devicePixelRatio. */
export class Ink {
  private strokes: Point[][] = [];
  private current: Point[] | null = null;
  private holdStart = 0;
  private dpr = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  get empty() {
    return this.strokes.length === 0;
  }

  /** Strokes drawn during the current hold of ⌃⌥ (so a cancelled hold can drop just those). */
  get drawnThisHold() {
    return this.strokes.length > this.holdStart;
  }

  markHold() {
    this.holdStart = this.strokes.length;
  }

  discardHold() {
    this.current = null;
    this.strokes.length = this.holdStart;
    this.render();
  }

  begin(x: number, y: number) {
    this.current = [[x, y, 0.5]];
    this.strokes.push(this.current);
    this.render();
  }

  add(x: number, y: number) {
    if (!this.current) return;
    this.current.push([x, y, 0.5]);
    this.render();
  }

  end() {
    this.current = null;
  }

  clear() {
    this.strokes = [];
    this.current = null;
    this.holdStart = 0;
    this.render();
  }

  /** Bounds of all marks in CSS px (what the model's crop covers). */
  bounds(): Rect | null {
    return this.boundsOf(this.strokes);
  }

  /** One box per stroke (the note avoids each, not their union). */
  strokeBounds(): Rect[] {
    return this.strokes.map((s) => this.boundsOf([s])!).filter(Boolean);
  }

  /** Bounds of the latest stroke: where the user's attention is, so the card goes there. */
  lastBounds(): Rect | null {
    return this.boundsOf(this.strokes.slice(-1));
  }

  private boundsOf(strokes: Point[][]): Rect | null {
    if (!strokes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of strokes)
      for (const [x, y] of s) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    const pad = STROKE.size!;
    return { x: minX - pad, y: minY - pad, w: maxX - minX + 2 * pad, h: maxY - minY + 2 * pad };
  }

  private resize() {
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * this.dpr);
    this.canvas.height = Math.round(window.innerHeight * this.dpr);
    this.render();
  }

  private render() {
    const ctx = this.canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (const s of this.strokes) {
      const path = outlinePath(getStroke(s, STROKE));
      if (path) {
        // White halo keeps red ink readable on dark UIs (and for the model).
        ctx.lineJoin = "round";
        ctx.lineWidth = 3;
        ctx.strokeStyle = HALO;
        ctx.stroke(path);
        ctx.fillStyle = INK;
        ctx.fill(path);
      } else {
        const [x, y] = s[0];
        ctx.beginPath();
        ctx.arc(x, y, STROKE.size! / 2, 0, Math.PI * 2);
        ctx.fillStyle = INK;
        ctx.fill();
      }
    }
  }
}
