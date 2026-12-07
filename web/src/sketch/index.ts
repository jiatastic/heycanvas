import { bridge, CaptureError, newId } from "../bridge";
import { renderPNG } from "./export";
import { baseline, Renderer, TEXT_LINE } from "./render";
import {
  bounds,
  type Bounds,
  type Camera,
  CORNERS,
  constrain,
  contains,
  EDGES,
  ends,
  fitCamera,
  type Handle,
  handlePoint,
  HIGHLIGHT_WIDTHS,
  History,
  hitTest,
  intersects,
  MAX_ZOOM,
  CLIP_MARK,
  parseClip,
  type Pt,
  rectFrom,
  resizeBounds,
  serialize,
  type Shape,
  STROKE,
  STROKE_WIDTHS,
  strokeWidth,
  toScreen,
  topHit,
  toWorld,
  transform,
  translate,
  union,
  withEnds,
  zoomAt,
} from "./scene";

/**
 * Draw on the screen yourself (presenting, explaining): a small tldraw over your Mac. Two layers:
 *   screen  transparent, fixed to the screen: point at the real apps underneath
 *   board   paper, an infinite canvas: pan (space-drag, two fingers) and zoom (pinch, ⌘±, ⇧1 fit)
 * F freezes the screen into a picture on the board, carrying what you drew on it, so the screen itself becomes a
 * canvas you can zoom out of and keep drawing around. B switches layers.
 *
 * Three modes, kept in step with the shell:
 *   draw  the overlay has the mouse and the keyboard (⌥D, or picking a tool)
 *   pass  "Use the screen" (Esc, or ⌥D while drawing): the screen drawings stay, clicks and keys go to your apps,
 *         only the toolbar still takes the mouse; hold ⌥ to draw over the apps without leaving (the shell tells us)
 *   off   the ✕ (or the menu): the screen drawings go; the board stays (saved, it survives a restart)
 * ⌘S / ⌘⇧E saves a PNG (the screen with your drawings, or the board / the selection) to ~/Pictures/heycanvas and
 * copies it; ⌘⇧C only copies it.
 * Shapes live in scene.ts (data, geometry, undo) and are drawn by render.ts. It sits above everything else.
 */

const SVG = "http://www.w3.org/2000/svg";
/** Four pens from a desk drawer: ballpoint blue, pencil black, correcting red, highlighter yellow. */
export const COLORS = [
  { c: "#1f3fd1", name: "Ballpoint blue" },
  { c: "#111111", name: "Pencil black" },
  { c: "#d92b1f", name: "Correcting red" },
  { c: "#eab308", name: "Highlighter yellow" },
];
const WEIGHT_NAMES = ["Fine", "Medium", "Bold"] as const;
const WEIGHT_TAGS = ["S", "M", "L"] as const;
const WEIGHT_LINE = [2, 3.5, 6] as const;
const LASER_TTL = 1400;
/** On-screen size of new text; on the board it is divided by the zoom, so it always starts readable. */
const TEXT_SIZE = 30;
/** Hit slop, in screen px. */
const SLOP = 6;
const HANDLE = 8;

type Tool = "select" | "hand" | "pen" | "highlighter" | "laser" | "arrow" | "line" | "rect" | "ellipse" | "text" | "eraser";
type Mode = "off" | "draw" | "pass";
type View = "screen" | "board";
type Layer = { shapes: Shape[]; history: History<Shape[]>; cam: Camera; renderer: Renderer; g: SVGGElement };
type ScreenSnapshot = { shapes: Shape[]; history: History<Shape[]>; cam: Camera };
type LaserTrail = { color: string; width: number; pts: { x: number; y: number; t: number }[] };

type Grip = { kind: "resize"; handle: Handle; p: Pt } | { kind: "end"; which: 0 | 1; id: string; p: Pt };
type Op =
  | { kind: "pan"; start: Pt; cam: Camera }
  | { kind: "create"; id: string; start: Pt; before: Shape[] }
  | { kind: "laser"; trail: LaserTrail }
  | { kind: "move"; start: Pt; before: Shape[]; moved: boolean; clicked?: string; wasSelected: boolean; shift: boolean }
  | { kind: "resize"; handle: Handle; from: Bounds; ids: Set<string>; before: Shape[] }
  | { kind: "end"; id: string; which: 0 | 1; before: Shape[] }
  | { kind: "marquee"; start: Pt; now: Pt; base: Set<string> }
  | { kind: "erase"; before: Shape[]; last: Pt; removed: boolean };

const ICON: Record<string, string> = {
  pass: '<path d="M9 9l5 12 1.8-5.2L21 14Z"/><path d="M7.2 2.2 8 5.1"/><path d="m5.1 8-2.9-.8"/><path d="M14 4.1 12 6.2"/><path d="m6.2 12-2.1 2"/>',
  select: '<path d="M5 3.5 11 20l2.4-6.6L20 11Z"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  laser: '<path d="m15 4-1 4-4 1 4 1 1 4 1-4 4-1-4-1Z"/><path d="M5 19 12 12"/>',
  arrow: '<path d="M5 19 19 5"/><path d="M9 5h10v10"/>',
  line: '<path d="M5 19 19 5"/>',
  rect: '<rect x="4" y="5" width="16" height="14" rx="2"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="7"/>',
  text: '<path d="M5 7V5h14v2"/><path d="M12 5v14"/><path d="M9 19h6"/>',
  eraser: '<path d="m7 21-4.3-4.3a2.4 2.4 0 0 1 0-3.4l9.6-9.6a2.4 2.4 0 0 1 3.4 0l5.6 5.6a2.4 2.4 0 0 1 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  board: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  follow: '<path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15"/><path d="m5 8 4 4"/><path d="m12 15 4 4"/>',
  export: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  freeze: '<path d="M4 8V6a2 2 0 0 1 2-2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M20 16v2a2 2 0 0 1-2 2h-2"/><path d="M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  clear: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m6 6 1 14h10l1-14"/>',
  done: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
};
const TOOLS: { t: Tool; key: string; name: string }[] = [
  { t: "select", key: "V", name: "Select" },
  { t: "hand", key: "H", name: "Hand (or hold Space)" },
  { t: "pen", key: "P", name: "Pen" },
  { t: "highlighter", key: "M", name: "Highlighter (⇧ for straight line)" },
  { t: "laser", key: "K", name: "Laser pointer (fades away)" },
  { t: "arrow", key: "A", name: "Arrow" },
  { t: "line", key: "L", name: "Line" },
  { t: "rect", key: "R", name: "Rectangle (hold ⌥ to fill)" },
  { t: "ellipse", key: "O", name: "Ellipse (hold ⌥ to fill)" },
  { t: "text", key: "T", name: "Text" },
  { t: "eraser", key: "E", name: "Eraser" },
];
const KEYS: Record<string, Tool> = {
  v: "select",
  h: "hand",
  p: "pen",
  x: "pen",
  m: "highlighter",
  k: "laser",
  a: "arrow",
  l: "line",
  r: "rect",
  o: "ellipse",
  t: "text",
  e: "eraser",
};
const CURSOR: Record<Handle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };

const icon = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export type SketchEvent =
  | { type: "drew"; shape: Shape["type"]; held: boolean }
  | { type: "view"; view: "screen" | "board" }
  | { type: "froze" }
  | { type: "exported" }
  | { type: "tool"; tool: string }
  | { type: "color"; color: string };

export type SketchOptions = {
  /** Outside the app (the website): what freeze and export use as "the screen". */
  demoScreen?: () => string | Promise<string>;
  /** Outside the app: where ⌘S puts the picture (instead of downloading it). */
  onExport?: (dataUrl: string, name: string) => void;
  /**
   * Draw on a scrolling web page (the website's "draw on this page"): the screen layer is the page, so the ink
   * scrolls with it, the wheel still scrolls, and there is no board (no B, F or hand).
   */
  page?: boolean;
  /** Told whenever the mode changes (off / draw / pass). */
  onMode?: (m: Mode) => void;
  /** Told when something happens (the website's guide follows along): a shape drawn, a view switched, a freeze. */
  onEvent?: (e: SketchEvent) => void;
};

export function mountSketch(opts: SketchOptions = {}) {
  const fakeScreen = opts.demoScreen ?? demoScreen;
  // ---------- DOM ----------

  const layer = document.createElement("div");
  layer.className = "sketch-layer" + (opts.page ? " page" : "");
  const paper = document.createElement("div");
  paper.className = "sketch-paper";
  const svg = document.createElementNS(SVG, "svg");
  svg.classList.add("sketch-svg");
  const defs = document.createElementNS(SVG, "defs");
  defs.innerHTML = `<filter id="sketch-laser-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.5"/></filter>`;
  const inkBoard = document.createElementNS(SVG, "g");
  const inkScreen = document.createElementNS(SVG, "g");
  const laserG = document.createElementNS(SVG, "g");
  laserG.classList.add("sketch-laser");
  const laserGlowG = document.createElementNS(SVG, "g");
  laserGlowG.setAttribute("filter", "url(#sketch-laser-glow)");
  const laserCoreG = document.createElementNS(SVG, "g");
  laserG.append(laserGlowG, laserCoreG);
  const ui = document.createElementNS(SVG, "g"); // selection, handles, marquee (screen px)
  ui.classList.add("sketch-ui");
  const dot = document.createElementNS(SVG, "circle"); // the pen tip / eraser ring
  dot.classList.add("sketch-dot");
  svg.append(defs, inkBoard, inkScreen, laserG, ui, dot);

  const hint = document.createElement("div");
  hint.className = "sketch-hint";
  hint.innerHTML = "An empty board<br><b>F</b> freezes your screen onto it · <b>Space</b>-drag to pan · pinch to zoom";
  const zoomChip = document.createElement("button");
  zoomChip.className = "sketch-zoom";
  zoomChip.title = "Zoom to fit — ⇧1";
  const toast = document.createElement("div");
  toast.className = "sketch-toast";

  const bar = document.createElement("div");
  bar.className = "sketch-bar";
  bar.innerHTML =
    `<button data-act="pass" title="Use the screen, drawings stay — Esc. Then hold ⌥ to draw over your apps">${icon(ICON.pass)}</button>` +
    `<span class="sketch-passhint">Hold <b>⌥</b> to draw</span>` +
    `<span class="sketch-sep"></span>` +
    TOOLS.map((x) => `<button data-tool="${x.t}" title="${x.name} — ${x.key}">${icon(ICON[x.t])}<i>${x.key}</i></button>`).join("") +
    `<span class="sketch-sep"></span>` +
    COLORS.map((x, i) => `<button class="swatch" data-color="${i}" title="${x.name} — ${i + 1}"><span style="background:${x.c}"></span></button>`).join("") +
    `<span class="sketch-sep"></span>` +
    `<button class="weight-btn" data-act="weight" title="Stroke width: Medium — [ ]"><span class="weight-line"></span><i>M</i></button>` +
    `<span class="sketch-sep"></span>` +
    `<button data-act="follow" title="Follow scroll: On — drawings move with the page (G)">${icon(ICON.follow)}<i>G</i></button>` +
    `<button data-act="board" title="Board: an infinite canvas — B">${icon(ICON.board)}<i>B</i></button>` +
    `<button data-act="freeze" title="Freeze the screen onto the board — F">${icon(ICON.freeze)}<i>F</i></button>` +
    `<button data-act="export" title="Save as a picture (to Pictures › heycanvas) and copy it — ⌘S. Copy only — ⌘⇧C">${icon(ICON.export)}</button>` +
    `<span class="sketch-sep"></span>` +
    `<button data-act="undo" title="Undo — ⌘Z (redo ⌘⇧Z)">${icon(ICON.undo)}</button>` +
    `<button data-act="clear" title="Clear this layer — C">${icon(ICON.clear)}</button>` +
    `<button data-act="done" class="sketch-done" title="Close (the board stays)">${icon(ICON.done)}</button>`;
  layer.append(paper, svg, hint, zoomChip, toast, bar);
  document.body.append(layer);

  // ---------- state ----------

  const assets = new Map<string, string>();
  const mkLayer = (g: SVGGElement): Layer => ({ shapes: [], history: new History(), cam: { x: 0, y: 0, z: 1 }, renderer: new Renderer(g, assets), g });
  const layers: Record<View, Layer> = { screen: mkLayer(inkScreen), board: mkLayer(inkBoard) };
  /** Per-app / per-window / per-tab screen drawings saved in memory so switching away hides them and switching back restores them. */
  const MAX_SCREEN_CONTEXTS = 60;
  const screenContexts = new Map<string, ScreenSnapshot>();
  let currentContext = "default";
  let pendingContext: string | null = null;
  let view: View = "screen";
  let mode: Mode = "off";
  /** Multi-display: only the active display shows the toolbar; drawings stay visible on every display. */
  let displayActive = true;
  /** Follow scroll in pass mode: screen drawings stick to the scrolling page underneath. */
  let followScroll = true;
  /** In pass mode, ⌥ is held: draw over the apps (the shell gave us the mouse until you let go). */
  let holding = false;
  let tool: Tool = "pen";
  let color = COLORS[0].c;
  let weight = 1; // 0 = Fine, 1 = Medium, 2 = Bold
  let seed = 1;
  let selected = new Set<string>();
  const hidden = new Set<string>(); // text being edited
  let op: Op | null = null;
  let editing: { el: HTMLDivElement; id?: string; at: Pt; size: number; color: string } | null = null;
  let pointer: Pt = [innerWidth / 2, innerHeight / 2];
  let spaceDown = false;
  let altDown = false;
  let anim = 0;
  let localClip = ""; // the pasteboard when running outside the app (dev)
  let laserTrails: LaserTrail[] = [];
  let laserRaf = 0;

  const cur = () => layers[view];
  /** The pointer draws: drawing mode, or ⌥ held while using the screen. */
  const live = () => mode === "draw" || (mode === "pass" && holding);
  const cam = () => cur().cam;
  const W = (p: Pt) => toWorld(cam(), p);
  const panning = () => view === "board" && (spaceDown || tool === "hand");

  // ---------- rendering ----------

  let lastAnchorKey = "";
  let anchorTimer = 0;
  const reportAnchor = (immediate = false) => {
    if (!bridge.available || opts.page) return;
    const sendNow = () => {
      anchorTimer = 0;
      const S = layers.screen;
      const active = followScroll && mode === "pass" && view === "screen" && S.shapes.length > 0;
      const b = active ? union(S.shapes.map(bounds)) : null;
      const rect = b
        ? {
            x: Math.round(b.x * S.cam.z + S.cam.x),
            y: Math.round(b.y * S.cam.z + S.cam.y),
            w: Math.round(b.w * S.cam.z),
            h: Math.round(b.h * S.cam.z),
          }
        : undefined;
      const key = active && rect ? `1:${Math.round(rect.x / 16)},${Math.round(rect.y / 16)},${Math.round(rect.w / 16)},${Math.round(rect.h / 16)}` : "0";
      if (key === lastAnchorKey) return;
      lastAnchorKey = key;
      bridge.post({ type: "draw.anchor", active, ...(rect ? { bounds: rect } : {}) });
    };
    if (immediate) {
      clearTimeout(anchorTimer);
      sendNow();
    } else if (!anchorTimer) {
      anchorTimer = window.setTimeout(sendNow, 120);
    }
  };

  const render = () => {
    const L = cur(), c = L.cam;
    L.g.setAttribute("transform", `matrix(${c.z} 0 0 ${c.z} ${c.x} ${c.y})`);
    laserG.setAttribute("transform", `matrix(${c.z} 0 0 ${c.z} ${c.x} ${c.y})`);
    L.renderer.render(L.shapes, hidden);
    if (selected.size) for (const id of [...selected]) if (!L.shapes.some((s) => s.id === id)) selected.delete(id);
    drawUI();
    if (view === "board") {
      let g = 24 * c.z;
      while (g < 12) g *= 2;
      paper.style.backgroundSize = `${g}px ${g}px`;
      paper.style.backgroundPosition = `${c.x}px ${c.y}px`;
      zoomChip.textContent = `${Math.round(c.z * 100)}%`;
      hint.classList.toggle("show", !L.shapes.length);
    }
    reportAnchor();
    persist();
  };

  const selectedShapes = () => cur().shapes.filter((s) => selected.has(s.id));
  const isLine = (s: Shape): s is Shape & { type: "line" | "arrow" } => s.type === "line" || s.type === "arrow";

  /** Ephemeral laser pointer trails: fade away smoothly after LASER_TTL without touching undo or saved shapes. */
  const renderLaser = () => {
    laserRaf = 0;
    const now = performance.now();
    // Keep the active laser point alive while held down stationary.
    if (op?.kind === "laser" && op.trail.pts.length) {
      op.trail.pts[op.trail.pts.length - 1].t = now;
    }
    // Mutate pts in place so op.trail stays the same object reference inside laserTrails.
    for (const tr of laserTrails) {
      let drop = 0;
      while (drop < tr.pts.length && now - tr.pts[drop].t >= LASER_TTL) drop++;
      if (drop) tr.pts.splice(0, drop);
    }
    laserTrails = laserTrails.filter((tr) => tr.pts.length > 0);
    laserGlowG.replaceChildren();
    laserCoreG.replaceChildren();
    if (!laserTrails.length) return;
    const c = cam();
    laserG.setAttribute("transform", `matrix(${c.z} 0 0 ${c.z} ${c.x} ${c.y})`);
    for (const tr of laserTrails) {
      const pts = tr.pts;
      if (pts.length === 1) {
        const life = Math.max(0, 1 - (now - pts[0].t) / LASER_TTL);
        const halo = document.createElementNS(SVG, "circle");
        halo.setAttribute("cx", String(pts[0].x));
        halo.setAttribute("cy", String(pts[0].y));
        halo.setAttribute("r", String(Math.max(2, tr.width * 2 * life)));
        halo.setAttribute("fill", tr.color);
        halo.setAttribute("opacity", String(life * 0.45));
        const ci = document.createElementNS(SVG, "circle");
        ci.setAttribute("cx", String(pts[0].x));
        ci.setAttribute("cy", String(pts[0].y));
        ci.setAttribute("r", String(Math.max(1.5, tr.width * 1.05 * life)));
        ci.setAttribute("fill", tr.color);
        ci.setAttribute("opacity", String(Math.min(1, life * 1.1)));
        laserGlowG.append(halo);
        laserCoreG.append(ci);
        continue;
      }
      // Group points into at most ~16 smooth chunks so the GPU does minimal work while preserving a silk taper.
      const step = Math.max(1, Math.floor((pts.length - 1) / 16));
      for (let i = 0; i < pts.length - 1; i += step) {
        const end = Math.min(pts.length - 1, i + step);
        const age = (now - pts[end].t) / LASER_TTL;
        const life = Math.max(0, 1 - age);
        if (life <= 0.01) continue;
        let d = `M${pts[i].x} ${pts[i].y}`;
        if (end - i === 1) {
          d += ` L${pts[end].x} ${pts[end].y}`;
        } else {
          for (let j = i + 1; j < end; j++) {
            const mx = (pts[j].x + pts[j + 1].x) / 2, my = (pts[j].y + pts[j + 1].y) / 2;
            d += ` Q${pts[j].x} ${pts[j].y} ${mx} ${my}`;
          }
          d += ` L${pts[end].x} ${pts[end].y}`;
        }
        const glow = document.createElementNS(SVG, "path");
        glow.setAttribute("d", d);
        glow.setAttribute("stroke", tr.color);
        glow.setAttribute("stroke-width", String(tr.width * 2.6 * life));
        glow.setAttribute("opacity", String(life * 0.36));
        const core = document.createElementNS(SVG, "path");
        core.setAttribute("d", d);
        core.setAttribute("stroke", tr.color);
        core.setAttribute("stroke-width", String(Math.max(1, tr.width * 1.15 * life)));
        core.setAttribute("opacity", String(Math.min(1, life * 1.15)));
        laserGlowG.append(glow);
        laserCoreG.append(core);
      }
      const tip = pts[pts.length - 1];
      const tipLife = Math.max(0, 1 - (now - tip.t) / LASER_TTL);
      if (tipLife > 0.05) {
        const tipDot = document.createElementNS(SVG, "circle");
        tipDot.setAttribute("cx", String(tip.x));
        tipDot.setAttribute("cy", String(tip.y));
        tipDot.setAttribute("r", String(Math.max(1.2, tr.width * 0.6 * tipLife)));
        tipDot.setAttribute("fill", "#fff");
        tipDot.setAttribute("opacity", String(tipLife * 0.92));
        laserCoreG.append(tipDot);
      }
    }
    laserRaf = requestAnimationFrame(renderLaser);
  };
  const scheduleLaser = () => {
    if (!laserRaf) laserRaf = requestAnimationFrame(renderLaser);
  };
  const clearLaser = () => {
    laserTrails = [];
    if (laserRaf) {
      cancelAnimationFrame(laserRaf);
      laserRaf = 0;
    }
    laserGlowG.replaceChildren();
    laserCoreG.replaceChildren();
  };

  /** The selection box in screen px (padded so it clears the strokes). */
  const selectionBox = (): Bounds | null => {
    const sel = selectedShapes();
    const b = union(sel.map(bounds));
    if (!b) return null;
    const c = cam(), [x, y] = toScreen(c, [b.x, b.y]);
    const maxW = sel.reduce((m, s) => Math.max(m, strokeWidth(s)), STROKE);
    const pad = (maxW / 2) * c.z + 4;
    return { x: x - pad, y: y - pad, w: b.w * c.z + pad * 2, h: b.h * c.z + pad * 2 };
  };

  /** The handles you can grab, in screen px. */
  const grips = (): Grip[] => {
    if (tool !== "select" || editing) return [];
    const sel = selectedShapes();
    if (!sel.length) return [];
    if (sel.length === 1 && isLine(sel[0])) {
      const [a, b] = ends(sel[0]);
      return [
        { kind: "end", which: 0, id: sel[0].id, p: toScreen(cam(), a) },
        { kind: "end", which: 1, id: sel[0].id, p: toScreen(cam(), b) },
      ];
    }
    const box = selectionBox()!;
    const textOnly = sel.every((s) => s.type === "text");
    const hs = textOnly ? CORNERS : [...CORNERS, ...EDGES.filter((h) => ((h === "n" || h === "s") ? box.w : box.h) > 40)];
    return hs.map((handle) => ({ kind: "resize", handle, p: handlePoint(box, handle) }));
  };

  const gripAt = (p: Pt) => grips().find((g) => Math.abs(g.p[0] - p[0]) <= HANDLE && Math.abs(g.p[1] - p[1]) <= HANDLE);

  const rectEl = (b: Bounds, cls: string) => {
    const r = document.createElementNS(SVG, "rect");
    r.setAttribute("class", cls);
    r.setAttribute("x", String(b.x));
    r.setAttribute("y", String(b.y));
    r.setAttribute("width", String(Math.max(0, b.w)));
    r.setAttribute("height", String(Math.max(0, b.h)));
    return r;
  };

  function drawUI() {
    ui.replaceChildren();
    if (op?.kind === "marquee") {
      const [a, b] = [toScreen(cam(), op.start), toScreen(cam(), op.now)];
      ui.append(rectEl(rectFrom(a, b), "marquee"));
    }
    const sel = selectedShapes();
    if (!sel.length || editing) return;
    const moving = op?.kind === "move" && op.moved;
    if (!(sel.length === 1 && isLine(sel[0]))) {
      const c = cam();
      if (sel.length > 1)
        for (const s of sel) {
          const b = bounds(s), [x, y] = toScreen(c, [b.x, b.y]);
          ui.append(rectEl({ x, y, w: b.w * c.z, h: b.h * c.z }, "ghost"));
        }
      ui.append(rectEl(selectionBox()!, "sel"));
    }
    if (moving) return;
    for (const g of grips()) {
      if (g.kind === "end") {
        const ci = document.createElementNS(SVG, "circle");
        ci.setAttribute("class", "handle");
        ci.setAttribute("cx", String(g.p[0]));
        ci.setAttribute("cy", String(g.p[1]));
        ci.setAttribute("r", "5");
        ui.append(ci);
      } else {
        const h = rectEl({ x: g.p[0] - HANDLE / 2, y: g.p[1] - HANDLE / 2, w: HANDLE, h: HANDLE }, "handle");
        h.setAttribute("rx", "1.5");
        ui.append(h);
      }
    }
  }

  const updateCursor = () => {
    let c = "";
    if (op?.kind === "pan") c = "grabbing";
    else if (panning()) c = "grab";
    else if (tool === "select" && !op) {
      const g = gripAt(pointer);
      c = g ? (g.kind === "end" ? "pointer" : CURSOR[g.handle]) : "";
    }
    layer.style.cursor = c;
    dot.style.display = (tool === "pen" || tool === "highlighter" || tool === "laser" || tool === "eraser") && !panning() ? "" : "none";
    if (tool === "highlighter") dot.setAttribute("r", String(Math.max(5, (HIGHLIGHT_WIDTHS[weight] * cam().z) / 2)));
  };

  // ---------- changes ----------

  /** Replace the current layer's shapes as one undo step. */
  const apply = (next: Shape[]) => {
    const L = cur();
    L.history.push(L.shapes);
    L.shapes = next;
    render();
  };

  const undo = () => {
    if (editing) return commitText();
    const L = cur(), p = L.history.undo(L.shapes);
    if (p) ((L.shapes = p), render());
  };
  const redo = () => {
    const L = cur(), n = L.history.redo(L.shapes);
    if (n) ((L.shapes = n), render());
  };
  const clear = () => {
    commitText();
    if (!cur().shapes.length) return;
    if (view === "screen") layers.screen.cam = { x: 0, y: 0, z: 1 };
    apply([]);
    say("Cleared — ⌘Z to undo", undefined, 2200);
  };
  const deleteSelected = () => {
    if (selected.size) apply(cur().shapes.filter((s) => !selected.has(s.id)));
  };
  const selectAll = () => {
    setTool("select");
    selected = new Set(cur().shapes.map((s) => s.id));
    render();
  };
  const nudge = (dx: number, dy: number) => {
    if (selected.size) apply(cur().shapes.map((s) => (selected.has(s.id) ? translate(s, dx / cam().z, dy / cam().z) : s)));
  };

  // ---------- toolbar state ----------

  const syncTool = () => {
    if (bridge.available) bridge.post({ type: "tool.sync", tool, color, weight });
  };

  const refreshBar = () => {
    bar.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => b.classList.toggle("active", mode === "draw" && b.dataset.tool === tool));
    bar.querySelectorAll<HTMLButtonElement>("[data-color]").forEach((b) => b.classList.toggle("active", COLORS[Number(b.dataset.color)].c === color));
    const wBtn = bar.querySelector<HTMLButtonElement>('[data-act="weight"]')!;
    const wLine = wBtn.querySelector<HTMLSpanElement>(".weight-line")!;
    const wTag = wBtn.querySelector<HTMLElement>("i")!;
    wBtn.title = `Stroke width: ${WEIGHT_NAMES[weight]} — [ ]`;
    wLine.style.height = `${WEIGHT_LINE[weight]}px`;
    wTag.textContent = WEIGHT_TAGS[weight];
    bar.querySelector('[data-act="pass"]')!.classList.toggle("active", mode === "pass");
    const followBtn = bar.querySelector<HTMLButtonElement>('[data-act="follow"]')!;
    followBtn.classList.toggle("active", followScroll);
    followBtn.title = followScroll
      ? "Follow scroll: On — drawings move with the page (G)"
      : "Follow scroll: Off — drawings stay pinned to the screen (G)";
    bar.querySelector('[data-act="board"]')!.classList.toggle("active", view === "board");
    layer.dataset.tool = tool;
    const r =
      tool === "eraser"
        ? 10
        : tool === "highlighter"
          ? Math.max(5, (HIGHLIGHT_WIDTHS[weight] * cam().z) / 2)
          : tool === "laser"
            ? 5.5
            : Math.max(3, (STROKE_WIDTHS[weight] + 3) / 2);
    dot.setAttribute("r", String(r));
    dot.setAttribute("fill", tool === "eraser" ? "rgb(255 255 255 / 0.35)" : color);
    dot.style.color = color;
    updateCursor();
  };

  const setTool = (t: Tool, broadcast = true) => {
    commitText();
    if (t !== "select" && selected.size) (selected.clear(), render());
    tool = t;
    opts.onEvent?.({ type: "tool", tool: t });
    if (mode === "pass") request("draw");
    refreshBar();
    if (broadcast) syncTool();
  };

  const setWeight = (w: number, broadcast = true) => {
    const next = Math.max(0, Math.min(STROKE_WIDTHS.length - 1, w));
    weight = next;
    const resizeable = selectedShapes().filter((s) => s.type !== "image" && s.type !== "text");
    if (resizeable.length) {
      apply(
        cur().shapes.map((s) => {
          if (!selected.has(s.id) || s.type === "image" || s.type === "text") return s;
          return { ...s, width: s.type === "highlighter" ? HIGHLIGHT_WIDTHS[next] : STROKE_WIDTHS[next] };
        }),
      );
    }
    refreshBar();
    if (broadcast) syncTool();
  };

  const setColor = (c: string, broadcast = true) => {
    if (c !== color) opts.onEvent?.({ type: "color", color: c });
    color = c;
    if (editing) {
      editing.color = c;
      editing.el.style.color = c;
      refreshBar();
      if (broadcast) syncTool();
      return;
    }
    const recolor = selectedShapes().filter((s) => s.type !== "image" && s.color !== c);
    if (recolor.length) apply(cur().shapes.map((s) => (recolor.includes(s) ? { ...s, color: c } : s)));
    refreshBar();
    if (broadcast) syncTool();
  };

  const setView = (v: View) => {
    if (v === view) return;
    commitText();
    if (view === "board") flushPersist();
    clearLaser();
    op = null;
    selected = new Set();
    view = v;
    opts.onEvent?.({ type: "view", view: v });
    layer.classList.toggle("board", v === "board");
    inkBoard.style.display = v === "board" ? "" : "none";
    inkScreen.style.display = v === "screen" ? "" : "none";
    if (v === "screen" && tool === "hand") tool = "pen";
    refreshBar();
    render();
  };
  inkBoard.style.display = "none";

  // ---------- modes (kept in step with the shell) ----------

  const setDisplayActive = (active: boolean, insets?: { top?: number }) => {
    if (insets?.top != null) layer.style.setProperty("--sketch-top", `${insets.top}px`);
    if (displayActive === active) return;
    displayActive = active;
    layer.classList.toggle("inactive", !active);
    if (!active) commitText();
    if (mode === "pass") reportBar();
  };

  const switchScreenContext = (nextKey: string) => {
    if (opts.page || !nextKey) return;
    if (nextKey === currentContext) {
      pendingContext = null;
      return;
    }
    if (op) {
      pendingContext = nextKey;
      return;
    }
    pendingContext = null;
    if (currentContext === "default") {
      currentContext = nextKey;
      reportAnchor(true);
      return;
    }
    if (view === "screen" && editing) commitText();
    const S = layers.screen;
    if (S.shapes.length) {
      screenContexts.delete(currentContext);
      screenContexts.set(currentContext, { shapes: S.shapes, history: S.history, cam: S.cam });
      if (screenContexts.size > MAX_SCREEN_CONTEXTS) {
        const oldest = screenContexts.keys().next().value;
        if (oldest !== undefined) screenContexts.delete(oldest);
      }
    } else {
      screenContexts.delete(currentContext);
    }
    currentContext = nextKey;
    const restored = screenContexts.get(nextKey);
    if (restored) {
      screenContexts.delete(nextKey);
      screenContexts.set(nextKey, restored);
      S.shapes = restored.shapes;
      S.history = restored.history;
      S.cam = restored.cam;
    } else {
      S.shapes = [];
      S.history = new History();
      S.cam = { x: 0, y: 0, z: 1 };
    }
    if (view === "screen") {
      selected = new Set();
      clearLaser();
      render();
    }
    reportAnchor(true);
  };

  const setMode = (m: Mode, insets?: { top?: number }, active?: boolean) => {
    if (insets?.top != null) layer.style.setProperty("--sketch-top", `${insets.top}px`);
    if (active !== undefined) {
      displayActive = active;
      layer.classList.toggle("inactive", !active);
    }
    if (mode === m) {
      if (m === "pass") reportBar();
      return;
    }
    mode = m;
    opts.onMode?.(m);
    holding = false;
    layer.classList.remove("hold");
    layer.classList.toggle("on", m !== "off");
    layer.classList.toggle("pass", m === "pass");
    if (m === "draw") {
      layer.classList.remove("bare");
      window.focus();
    } else {
      commitText();
      op = null;
      spaceDown = false;
      altDown = false;
      selected = new Set();
      setView("screen"); // the board would hide the screen you're about to use
      if (m === "pass") {
        layer.classList.remove("bare"); // the toolbar is the way back
        reportBar();
      } else {
        cancelText();
        clearLaser();
        flushPersist();
        screenContexts.clear();
        currentContext = "default";
        pendingContext = null;
        layers.screen.shapes = [];
        layers.screen.cam = { x: 0, y: 0, z: 1 };
        layers.screen.history.clear();
      }
      render();
    }
    reportAnchor(true);
    refreshBar();
  };
  /** In pass mode the shell lets only the toolbar take the mouse: tell it where the toolbar is (once it's laid out). */
  const reportBar = () =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (mode !== "pass") return;
        if (!displayActive) {
          bridge.post({ type: "draw.rects", rects: [] });
          return;
        }
        const r = bar.getBoundingClientRect();
        bridge.post({ type: "draw.rects", rects: [{ x: r.x - 4, y: r.y - 4, w: r.width + 8, h: r.height + 8 }] });
      }),
    );
  new ResizeObserver(() => {
    if (mode === "pass") reportBar();
  }).observe(bar);
  addEventListener("resize", () => {
    if (mode === "pass") reportBar();
  });
  bridge.subscribe((m) => {
    if (m.type === "draw") setMode(m.mode, m.insets, m.active);
    else if (m.type === "display.active") setDisplayActive(m.active, m.insets);
    else if (m.type === "tool.sync") {
      if (TOOLS.some((x) => x.t === m.tool)) tool = m.tool as Tool;
      if (m.color) color = m.color;
      if (typeof m.weight === "number") weight = Math.max(0, Math.min(STROKE_WIDTHS.length - 1, m.weight));
      refreshBar();
    } else if (m.type === "draw.hold") {
      holding = m.on && mode === "pass";
      layer.classList.toggle("hold", holding);
      updateCursor();
    } else if (m.type === "draw.magnify") {
      if (mode === "draw" && view === "board" && !op) setCam(zoomAt(cam(), [m.x, m.y], cam().z * (1 + m.m)));
    } else if (m.type === "draw.scroll") {
      if (mode === "pass" && view === "screen" && followScroll && !op && layers.screen.shapes.length) {
        const c = (layers.screen.cam = { x: layers.screen.cam.x + m.dx, y: layers.screen.cam.y + m.dy, z: 1 });
        inkScreen.setAttribute("transform", `matrix(${c.z} 0 0 ${c.z} ${c.x} ${c.y})`);
        laserG.setAttribute("transform", `matrix(${c.z} 0 0 ${c.z} ${c.x} ${c.y})`);
        reportAnchor();
      }
    } else if (m.type === "context.change") {
      switchScreenContext(m.key);
    } else if (m.type === "board.data") loadBoard(m.json);
  });
  /** A change made here (a key, the toolbar): the shell hands the mouse and keyboard over to match. */
  const request = (m: Mode) => {
    bridge.post({ type: "draw", mode: m });
    setMode(m);
  };

  // ---------- camera ----------

  const stopAnim = () => cancelAnimationFrame(anim);
  const setCam = (c: Camera) => {
    stopAnim();
    cur().cam = c;
    render();
  };
  /** Glide to a camera: the centre moves straight, the zoom changes evenly (log scale). */
  const animateTo = (target: Camera, ms = 420) => {
    stopAnim();
    const L = cur(), from = L.cam;
    if (reducedMotion()) return setCam(target);
    const mid: Pt = [innerWidth / 2, innerHeight / 2];
    const c0 = toWorld(from, mid), c1 = toWorld(target, mid);
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
      const z = Math.exp(Math.log(from.z) + (Math.log(target.z) - Math.log(from.z)) * e);
      const cx = c0[0] + (c1[0] - c0[0]) * e, cy = c0[1] + (c1[1] - c0[1]) * e;
      L.cam = { z, x: mid[0] - cx * z, y: mid[1] - cy * z };
      render();
      if (t < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  };
  const zoomBy = (f: number) => {
    if (view === "board") animateTo(zoomAt(cam(), [innerWidth / 2, innerHeight / 2], cam().z * f), 200);
  };
  const zoomReset = () => {
    if (view === "board") animateTo(zoomAt(cam(), [innerWidth / 2, innerHeight / 2], 1), 260);
  };
  const zoomToFit = (only?: Shape[]) => {
    if (view !== "board") return;
    const b = union((only ?? cur().shapes).map(bounds));
    if (b) animateTo(fitCamera(b, innerWidth, innerHeight, 72, only ? 2 : 1));
  };

  layer.addEventListener(
    "wheel",
    (e) => {
      if (mode !== "draw") return;
      if (opts.page) return; // the page scrolls, the ink with it
      e.preventDefault();
      if (view !== "board" || gesture) return;
      const k = e.deltaMode === 1 ? 16 : 1;
      const c = cam();
      if (e.ctrlKey || e.metaKey) setCam(zoomAt(c, [e.clientX, e.clientY], c.z * Math.exp(-e.deltaY * k * 0.01)));
      else setCam({ ...c, x: c.x - e.deltaX * k, y: c.y - e.deltaY * k });
    },
    { passive: false },
  );
  // Trackpad pinch: WebKit sends gesture events (not ctrl+wheel).
  let gesture: { z: number } | null = null;
  type GestureEvent = UIEvent & { scale: number; clientX: number; clientY: number };
  layer.addEventListener("gesturestart", (e) => {
    e.preventDefault();
    if (mode === "draw" && view === "board") gesture = { z: cam().z };
  });
  layer.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    const g = e as GestureEvent;
    if (gesture) setCam(zoomAt(cam(), [g.clientX, g.clientY], gesture.z * g.scale));
  });
  layer.addEventListener("gestureend", (e) => {
    e.preventDefault();
    gesture = null;
  });

  // ---------- toolbar ----------

  bar.addEventListener("pointerdown", (e) => e.stopPropagation());
  bar.addEventListener("mousedown", (e) => e.preventDefault()); // buttons never take the keyboard
  bar.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button");
    if (!b) return;
    if (b.dataset.tool) setTool(b.dataset.tool as Tool);
    else if (b.dataset.color) setColor(COLORS[Number(b.dataset.color)].c);
    else if (b.dataset.act === "weight") setWeight((weight + 1) % STROKE_WIDTHS.length);
    else if (b.dataset.act === "pass") request(mode === "pass" ? "draw" : "pass");
    else if (b.dataset.act === "follow") toggleFollowScroll();
    else if (b.dataset.act === "board") toggleBoard();
    else if (b.dataset.act === "freeze") void freeze();
    else if (b.dataset.act === "export") void exportImage(true);
    else if (b.dataset.act === "undo") undo();
    else if (b.dataset.act === "clear") clear();
    else if (b.dataset.act === "done") request("off");
  });
  zoomChip.addEventListener("pointerdown", (e) => e.stopPropagation());
  zoomChip.addEventListener("mousedown", (e) => e.preventDefault());
  zoomChip.addEventListener("click", () => zoomToFit());

  const toggleFollowScroll = () => {
    followScroll = !followScroll;
    refreshBar();
    reportAnchor(true);
    say(followScroll ? "Follow scroll on" : "Follow scroll off", undefined, 1600);
  };

  const toggleBoard = () => {
    if (mode !== "draw") request("draw");
    setView(view === "board" ? "screen" : "board");
  };

  let toastTimer = 0;
  const say = (msg: string, action?: { label: string; run: () => void }, ms = 3200) => {
    toast.replaceChildren(document.createTextNode(msg));
    toast.classList.toggle("actionable", !!action);
    if (action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = action.label;
      btn.addEventListener("pointerdown", (e) => e.stopPropagation());
      btn.addEventListener("click", () => {
        toast.classList.remove("show", "actionable");
        action.run();
      });
      toast.append(btn);
    }
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("show", "actionable"), action ? Math.max(ms, 6500) : ms);
  };
  const sayCaptureError = (err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : fallback;
    if (err instanceof CaptureError && err.permission) {
      say(msg, { label: "Open Settings", run: () => bridge.post({ type: "openPermissionSettings" }) }, 7000);
    } else {
      say(msg);
    }
  };

  // ---------- pointer ----------

  const newShape = (t: Tool, [x, y]: Pt, id: string, filled = false): Shape | null => {
    const sw = STROKE_WIDTHS[weight];
    const base = { id, x, y, color, seed: seed++, ...(sw !== STROKE ? { width: sw } : {}) };
    if (t === "pen") return { ...base, type: "pen", points: [[0, 0]] };
    if (t === "highlighter") return { ...base, type: "highlighter", width: HIGHLIGHT_WIDTHS[weight], points: [[0, 0]] };
    if (t === "rect" || t === "ellipse") return { ...base, type: t, w: 0, h: 0, ...(filled ? { fill: true } : {}) };
    if (t === "line" || t === "arrow") return { ...base, type: t, points: [[0, 0], [0, 0]] };
    return null;
  };

  layer.addEventListener("pointermove", (e) => {
    pointer = [e.clientX, e.clientY];
    dot.setAttribute("cx", String(e.clientX));
    dot.setAttribute("cy", String(e.clientY));
    if (!op) updateCursor();
  });

  layer.addEventListener("pointerdown", (e) => {
    if (!live()) return;
    if (editing) {
      // clicking away finishes the text (Excalidraw does the same), and doesn't start something new
      if (!editing.el.contains(e.target as Node)) {
        e.preventDefault();
        commitText();
      }
      return;
    }
    e.preventDefault();
    stopAnim();
    const sp: Pt = [e.clientX, e.clientY], wp = W(sp), L = cur();
    pointer = sp;

    if (e.button === 1 || (e.button === 0 && panning())) {
      op = { kind: "pan", start: sp, cam: L.cam };
      layer.setPointerCapture(e.pointerId);
      return updateCursor();
    }
    if (e.button !== 0) return;

    if (tool === "text") {
      if (mode !== "draw") request("draw"); // typing needs the keyboard: ⌥-click with the text tool comes back to drawing
      const hit = topHit(L.shapes, wp, SLOP / L.cam.z);
      return hit?.type === "text" ? editText(hit) : startText(wp);
    }
    layer.setPointerCapture(e.pointerId);

    if (tool === "eraser") {
      op = { kind: "erase", before: L.shapes, last: wp, removed: false };
      return eraseAlong(wp, wp);
    }
    if (tool === "laser") {
      const trail: LaserTrail = { color, width: (STROKE_WIDTHS[weight] + 1.2) / L.cam.z, pts: [{ x: wp[0], y: wp[1], t: performance.now() }] };
      laserTrails.push(trail);
      op = { kind: "laser", trail };
      scheduleLaser();
      return;
    }
    if (tool === "select") return selectDown(sp, wp, e.shiftKey);

    const id = newId(), s = newShape(tool, wp, id, mode === "draw" && (e.altKey || altDown));
    if (!s) return;
    op = { kind: "create", id, start: wp, before: L.shapes };
    L.shapes = [...L.shapes, s];
    render();
  });

  function selectDown(sp: Pt, wp: Pt, shift: boolean) {
    const L = cur();
    const g = gripAt(sp);
    if (g) {
      op =
        g.kind === "end"
          ? { kind: "end", id: g.id, which: g.which, before: L.shapes }
          : { kind: "resize", handle: g.handle, from: union(selectedShapes().map(bounds))!, ids: new Set(selected), before: L.shapes };
      return;
    }
    const hit = topHit(L.shapes, wp, SLOP / L.cam.z, selected);
    const sel = union(selectedShapes().map(bounds));
    if (hit) {
      const wasSelected = selected.has(hit.id);
      if (shift && wasSelected) {
        selected.delete(hit.id);
        return render();
      }
      if (shift) selected.add(hit.id);
      else if (!wasSelected) selected = new Set([hit.id]);
      op = { kind: "move", start: wp, before: L.shapes, moved: false, clicked: hit.id, wasSelected, shift };
    } else if (sel && selected.size > 1 && !shift && contains(sel, wp)) {
      op = { kind: "move", start: wp, before: L.shapes, moved: false, wasSelected: true, shift };
    } else {
      if (!shift) selected = new Set();
      op = { kind: "marquee", start: wp, now: wp, base: new Set(selected) };
    }
    render();
  }

  layer.addEventListener("pointermove", (e) => {
    if (!op || !live()) return;
    const L = cur();
    const sp: Pt = [e.clientX, e.clientY], wp = W(sp);
    switch (op.kind) {
      case "pan":
        L.cam = { ...op.cam, x: op.cam.x + sp[0] - op.start[0], y: op.cam.y + sp[1] - op.start[1] };
        return render();
      case "laser": {
        const pts = op.trail.pts;
        const events = e.getCoalescedEvents?.();
        const list = events?.length ? events : [e];
        const now = performance.now();
        for (const ev of list) {
          const p = W([ev.clientX, ev.clientY]);
          const last = pts[pts.length - 1];
          if (!last || Math.hypot(p[0] - last.x, p[1] - last.y) * L.cam.z >= 1.8) {
            pts.push({ x: p[0], y: p[1], t: now });
          }
        }
        scheduleLaser();
        return;
      }
      case "create": {
        const id = op.id, start = op.start;
        const coalesced = e.getCoalescedEvents?.();
        const samples = coalesced?.length ? coalesced : [e];
        L.shapes = L.shapes.map((s) => {
          if (s.id !== id) return s;
          if (s.type === "pen" || (s.type === "highlighter" && !e.shiftKey)) {
            let nextPts = s.points;
            for (const ev of samples) {
              const p0 = W([ev.clientX, ev.clientY]);
              const last = nextPts[nextPts.length - 1];
              const p: Pt = [p0[0] - s.x, p0[1] - s.y];
              if (Math.hypot(p[0] - last[0], p[1] - last[1]) * L.cam.z < 1.5) continue;
              if (nextPts === s.points) nextPts = [...s.points, p];
              else nextPts.push(p);
            }
            return nextPts === s.points ? s : { ...s, points: nextPts };
          }
          if (s.type === "highlighter") {
            const end = constrain("line", start, wp);
            return { ...s, points: [[0, 0], [end[0] - s.x, end[1] - s.y]] };
          }
          if (s.type === "rect" || s.type === "ellipse") {
            const filled = mode === "draw" && (e.altKey || altDown);
            const next = { ...s, ...rectFrom(start, e.shiftKey ? constrain("box", start, wp) : wp) };
            if (filled) return { ...next, fill: true };
            const { fill: _drop, ...outline } = next;
            return outline;
          }
          if (isLine(s)) return withEnds(s, start, e.shiftKey ? constrain("line", start, wp) : wp);
          return s;
        });
        return render();
      }
      case "move": {
        let dx = wp[0] - op.start[0], dy = wp[1] - op.start[1];
        if (!op.moved && Math.hypot(dx, dy) * L.cam.z < 3) return;
        op.moved = true;
        if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
        L.shapes = op.before.map((s) => (selected.has(s.id) ? translate(s, dx, dy) : s));
        return render();
      }
      case "resize": {
        const ids = op.ids;
        const lock = e.shiftKey || op.before.some((s) => ids.has(s.id) && (s.type === "text" || s.type === "image"));
        const to = resizeBounds(op.from, op.handle, wp, lock);
        const from = op.from;
        L.shapes = op.before.map((s) => (ids.has(s.id) ? transform(s, from, to) : s));
        return render();
      }
      case "end": {
        const { id, which } = op;
        L.shapes = op.before.map((s) => {
          if (s.id !== id || !isLine(s)) return s;
          const [a, b] = ends(s);
          const fixed = which === 0 ? b : a;
          const p = e.shiftKey ? constrain("line", fixed, wp) : wp;
          return which === 0 ? withEnds(s, p, b) : withEnds(s, a, p);
        });
        return render();
      }
      case "marquee": {
        op.now = wp;
        const box = rectFrom(op.start, wp);
        selected = new Set(op.base);
        for (const s of L.shapes) if (intersects(bounds(s), box)) selected.add(s.id);
        return render();
      }
      case "erase":
        eraseAlong(op.last, wp);
        op.last = wp;
        return;
    }
  });

  const endOp = (e: PointerEvent) => {
    if (!op) return;
    const L = cur(), o = op;
    op = null;
    if (layer.hasPointerCapture(e.pointerId)) layer.releasePointerCapture(e.pointerId);
    switch (o.kind) {
      case "create": {
        const s = L.shapes.find((x) => x.id === o.id);
        // a click with a shape tool leaves nothing behind; a click with the pen or highlighter leaves a dot
        const b = s && bounds(s);
        if (!s || (s.type !== "pen" && s.type !== "highlighter" && b && Math.max(b.w, b.h) * L.cam.z < 5)) L.shapes = o.before;
        else {
          L.history.push(o.before);
          opts.onEvent?.({ type: "drew", shape: s.type, held: mode === "pass" });
        }
        break;
      }
      case "laser":
        break;
      case "move":
        if (o.moved) L.history.push(o.before);
        else if (o.clicked && o.wasSelected && !o.shift) selected = new Set([o.clicked]);
        break;
      case "resize":
      case "end":
        if (L.shapes !== o.before) L.history.push(o.before);
        break;
      case "erase":
        if (o.removed) L.history.push(o.before);
        break;
    }
    render();
    updateCursor();
    if (pendingContext) switchScreenContext(pendingContext);
  };
  layer.addEventListener("pointerup", endOp);
  layer.addEventListener("pointercancel", endOp);

  /** Esc mid-drag: put everything back. */
  const cancelOp = () => {
    const o = op;
    if (!o) return;
    op = null;
    if (o.kind === "laser") {
      laserTrails = laserTrails.filter((tr) => tr !== o.trail);
      scheduleLaser();
    }
    if ("before" in o) cur().shapes = o.before;
    if (o.kind === "pan") cur().cam = o.cam;
    if (o.kind === "marquee") selected = o.base;
    render();
    updateCursor();
    if (pendingContext) switchScreenContext(pendingContext);
  };

  /** The eraser ring sweeps from a to b; anything it touches goes. */
  function eraseAlong(a: Pt, b: Pt) {
    if (op?.kind !== "erase") return;
    const L = cur(), r = 10 / L.cam.z;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (r / 2)));
    const gone = new Set<string>();
    for (let i = 0; i <= n; i++) {
      const p: Pt = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n];
      for (const s of L.shapes) if (!gone.has(s.id) && hitTest(s, p, r)) gone.add(s.id);
    }
    if (!gone.size) return;
    L.shapes = L.shapes.filter((s) => !gone.has(s.id));
    op.removed = true;
    render();
  }

  layer.addEventListener("dblclick", (e) => {
    if (!live() || tool !== "select" || editing) return;
    const wp = W([e.clientX, e.clientY]);
    const hit = topHit(cur().shapes, wp, SLOP / cam().z);
    if (hit?.type === "text") editText(hit);
    else if (!hit) startText(wp);
  });

  // ---------- text: type in place, in the hand font ----------

  const handFont = () => getComputedStyle(document.documentElement).getPropertyValue("--hand").trim() || "sans-serif";
  const measureCtx = document.createElement("canvas").getContext("2d")!;
  const measure = (text: string, size: number) => {
    measureCtx.font = `${size}px ${handFont()}`;
    const lines = text.split("\n");
    return { w: Math.max(1, ...lines.map((l) => measureCtx.measureText(l).width)), h: lines.length * size * TEXT_LINE };
  };

  function openEditor(at: Pt, size: number, text: string, textColor: string, id?: string) {
    const c = cam(), [x, y] = toScreen(c, at);
    const ed = document.createElement("div");
    ed.className = "sketch-edit";
    ed.contentEditable = "plaintext-only";
    ed.style.left = `${x}px`;
    ed.style.top = `${y}px`;
    ed.style.color = textColor;
    ed.style.fontSize = `${size * c.z}px`;
    ed.style.lineHeight = String(TEXT_LINE);
    ed.textContent = text;
    ed.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Tab") {
        ev.preventDefault();
        document.execCommand("insertText", false, "  ");
        return;
      }
      if (ev.key === "Escape" || (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey))) {
        ev.preventDefault();
        commitText();
      }
    });
    layer.append(ed);
    editing = { el: ed, id, at, size, color: textColor };
    ed.focus(); // now: the next key is already typing (pointerdown's preventDefault keeps the focus here)
    if (text) {
      const r = document.createRange();
      r.selectNodeContents(ed);
      r.collapse(false);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(r);
    }
    render();
  }

  function startText(wp: Pt) {
    const size = TEXT_SIZE / cam().z;
    openEditor([wp[0], wp[1] - (size * TEXT_LINE) / 2], size, "", color);
  }

  function editText(s: Shape & { type: "text" }) {
    hidden.add(s.id);
    selected = new Set([s.id]);
    openEditor([s.x, s.y], s.size, s.text, s.color, s.id);
  }

  function cancelText() {
    if (editing?.id) hidden.delete(editing.id);
    editing?.el.remove();
    editing = null;
  }

  function commitText() {
    const ed = editing;
    if (!ed) return;
    editing = null;
    const text = ed.el.innerText.replace(/\n+$/, "");
    ed.el.remove();
    const L = cur();
    if (ed.id) {
      hidden.delete(ed.id);
      const old = L.shapes.find((s) => s.id === ed.id);
      if (!old || old.type !== "text") return render();
      if (!text.trim()) return apply(L.shapes.filter((s) => s.id !== ed.id));
      if (text === old.text && ed.color === old.color) return render();
      return apply(L.shapes.map((s) => (s.id === ed.id ? { ...old, text, color: ed.color, ...measure(text, old.size) } : s)));
    }
    if (!text.trim()) return render();
    apply([...L.shapes, { id: newId(), type: "text", x: ed.at[0], y: ed.at[1], text, size: ed.size, color: ed.color, seed: 0, ...measure(text, ed.size) }]);
    opts.onEvent?.({ type: "drew", shape: "text", held: false });
  }

  // ---------- clipboard ----------

  const copy = () => {
    const sel = selectedShapes();
    if (!sel.length) return false;
    const text = serialize(sel, assets);
    localClip = text;
    bridge.post({ type: "pasteboard.write", text });
    return true;
  };

  /** Put shapes in, centred on where the pointer is, selected. */
  const place = (shapes: Shape[], at?: Pt) => {
    const b = union(shapes.map(bounds));
    if (!b) return;
    const [cx, cy] = at ?? W(pointer);
    const dx = cx - (b.x + b.w / 2), dy = cy - (b.y + b.h / 2);
    const fresh = shapes.map((s) => ({ ...translate(s, dx, dy), id: newId() }));
    setTool("select");
    apply([...cur().shapes, ...fresh]);
    selected = new Set(fresh.map((s) => s.id));
    render();
  };

  const paste = async () => {
    const pb = bridge.available ? await bridge.pasteboard().catch(() => ({}) as { image?: string; text?: string }) : { text: localClip };
    const clip = pb.text ? parseClip(pb.text) : null;
    if (clip) {
      for (const [k, v] of clip.assets) if (!assets.has(k)) assets.set(k, v);
      return place(clip.shapes);
    }
    if (pb.image) {
      const img = new Image();
      img.src = pb.image;
      await img.decode().catch(() => {});
      if (!img.naturalWidth) return say("Couldn't read that picture");
      const z = cam().z, dpr = window.devicePixelRatio || 1;
      let w = img.naturalWidth / dpr, h = img.naturalHeight / dpr;
      const k = Math.min(1, (innerWidth * 0.8) / z / w, (innerHeight * 0.8) / z / h);
      ((w *= k), (h *= k));
      const asset = newId();
      assets.set(asset, pb.image);
      return place([{ id: "", type: "image", x: 0, y: 0, w, h, asset, color: "", seed: 0 }]);
    }
    const text = pb.text?.replace(/\r\n?/g, "\n").trim().slice(0, 5_000);
    if (text) {
      const size = TEXT_SIZE / cam().z;
      place([{ id: "", type: "text", x: 0, y: 0, text, size, color, seed: 0, ...measure(text, size) }]);
    }
  };

  const duplicate = () => {
    const sel = selectedShapes();
    if (!sel.length) return;
    const d = 16 / cam().z;
    const fresh = sel.map((s) => ({ ...translate(s, d, d), id: newId() }));
    apply([...cur().shapes, ...fresh]);
    selected = new Set(fresh.map((s) => s.id));
    render();
  };

  // ---------- freeze: the screen becomes a picture on the board ----------

  let freezing = false;
  async function freeze() {
    if (freezing) return;
    freezing = true;
    commitText();
    if (mode !== "draw") request("draw");
    try {
      const url = bridge.available ? await bridge.capture() : await fakeScreen();
      const vw = innerWidth, vh = innerHeight;
      const B = layers.board;
      const content = union(B.shapes.map(bounds));
      // the first one goes where the board is looking; the next ones line up to the right
      const at: Pt = content ? [content.x + content.w + 96, content.y] : toWorld(B.cam, [0, 0]);
      const k = content ? 1 : 1 / B.cam.z;
      const asset = newId();
      assets.set(asset, url);
      const img: Shape = { id: newId(), type: "image", x: at[0], y: at[1], w: vw * k, h: vh * k, asset, color: "", seed: 0 };
      const fromScreen = view === "screen";
      // what you drew on the screen comes along, on top of the picture, exactly where it was (accounting for scrolled screen camera)
      const [sx0, sy0] = fromScreen ? toWorld(layers.screen.cam, [0, 0]) : [0, 0];
      const carried = fromScreen ? layers.screen.shapes.map((s) => transform(s, { x: sx0, y: sy0, w: vw, h: vh }, { x: at[0], y: at[1], w: vw * k, h: vh * k })) : [];
      if (fromScreen && layers.screen.shapes.length) {
        layers.screen.history.push(layers.screen.shapes);
        layers.screen.shapes = [];
        layers.screen.cam = { x: 0, y: 0, z: 1 };
      }
      B.history.push(B.shapes);
      B.shapes = [...B.shapes, img, ...carried];
      if (fromScreen) B.cam = { x: -at[0] / k, y: -at[1] / k, z: 1 / k }; // the picture sits exactly over the screen it shows
      layer.classList.add("shutter");
      setTimeout(() => layer.classList.remove("shutter"), 320);
      setView("board");
      opts.onEvent?.({ type: "froze" });
      // the picture is selected, handles showing: resize or move it right away (P to draw on it)
      setTool("select");
      selected = new Set([img.id]);
      flushPersist();
      // then step back: it's a picture on a canvas now
      animateTo(fitCamera(bounds(img), vw, vh, Math.min(vw, vh) * 0.07, MAX_ZOOM), fromScreen ? 520 : 420);
    } catch (err) {
      sayCaptureError(err, "Couldn't take a screenshot");
    } finally {
      freezing = false;
    }
  }

  // ---------- export: a PNG of the screen with your drawings, or of the board ----------

  let exporting = false;
  async function exportImage(save: boolean) {
    if (exporting) return;
    exporting = true;
    commitText();
    try {
      const L = cur(), dpr = window.devicePixelRatio || 1, font = handFont();
      let url: string;
      if (view === "screen") {
        // the screen as it is (our overlay left out), with what you drew on top
        const shot = bridge.available ? await bridge.capture() : await fakeScreen();
        // what's in view (the camera only moves on a scrolling page)
        const [x0, y0] = toWorld(L.cam, [0, 0]);
        const box = { x: x0, y: y0, w: innerWidth / L.cam.z, h: innerHeight / L.cam.z };
        url = await renderPNG(L.shapes, assets, { box, scale: dpr, under: shot, halo: true, font });
      } else {
        const sel = selectedShapes(), list = sel.length ? sel : L.shapes;
        const b = union(list.map(bounds));
        if (!b) return say("Nothing on the board yet");
        const pad = 32 + list.reduce((m, s) => Math.max(m, strokeWidth(s)), STROKE);
        url = await renderPNG(list, assets, { box: { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }, scale: dpr, background: "#fbfaf7", font });
      }
      bridge.post({ type: "pasteboard.write", image: url });
      if (!save) return say("Copied as a picture");
      const name = `heycanvas ${stamp()}.png`;
      opts.onEvent?.({ type: "exported" });
      if (!bridge.available && opts.onExport) return opts.onExport(url, name);
      if (!bridge.available) {
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        return say(`Downloaded ${name}`);
      }
      await bridge.saveFile(name, url);
      say(`Saved to Pictures › heycanvas, and copied`);
    } catch (err) {
      sayCaptureError(err, "Couldn't export");
    } finally {
      exporting = false;
    }
  }

  // ---------- the board survives a restart (saved by the shell, a moment after each change) ----------

  let saved: Shape[] | null = null;
  let saveTimer = 0;
  let boardLoaded = !bridge.available;
  function flushPersist() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    const B = layers.board;
    if (!boardLoaded || B.shapes === saved) return;
    saved = B.shapes;
    bridge.post({ type: "board.save", json: serialize(B.shapes, assets).slice(CLIP_MARK.length) });
  }
  function persist() {
    const B = layers.board;
    if (!boardLoaded || B.shapes === saved) return;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushPersist, 500);
  }
  addEventListener("pagehide", flushPersist);
  function loadBoard(json: string) {
    const clip = json ? parseClip(CLIP_MARK + json) : null;
    const B = layers.board;
    if (clip && (!boardLoaded ? !B.shapes.length : !op && !editing)) {
      const wasEmpty = !B.shapes.length;
      for (const [k, v] of clip.assets) assets.set(k, v);
      B.shapes = clip.shapes;
      if (wasEmpty) {
        const b = union(B.shapes.map(bounds));
        if (b) B.cam = fitCamera(b, innerWidth, innerHeight, 72, 1);
      }
    }
    saved = B.shapes;
    boardLoaded = true;
    if (view === "board") render();
  }
  if (bridge.available) bridge.post({ type: "board.load" });

  // ---------- keys (tldraw's and Excalidraw's) ----------

  window.addEventListener(
    "keydown",
    (e) => {
      if (mode !== "draw" || editing || e.isComposing || e.keyCode === 229) return;
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      let handled = true;
      if (k === " " || e.code === "Space") {
        if (!spaceDown) ((spaceDown = true), updateCursor());
      } else if (e.key === "Alt") {
        altDown = true;
        handled = false;
      } else if (k === "escape") {
        if (op) cancelOp();
        else if (selected.size) (selected.clear(), render());
        else request("pass");
      } else if (mod) {
        if (k === "s" || (k === "e" && e.shiftKey)) void exportImage(true);
        else if (k === "c" && e.shiftKey) void exportImage(false);
        else if (k === "z") e.shiftKey ? redo() : undo();
        else if (k === "y") redo();
        else if (k === "a") selectAll();
        else if (k === "c") copy();
        else if (k === "x") copy() && deleteSelected();
        else if (k === "v") void paste();
        else if (k === "d") duplicate();
        else if (k === "=" || k === "+") zoomBy(1.25);
        else if (k === "-") zoomBy(0.8);
        else if (k === "0") zoomReset();
        else handled = false;
      } else if (k === "backspace" || k === "delete") deleteSelected();
      else if (k.startsWith("arrow")) {
        const d = e.shiftKey ? 10 : 1;
        nudge(k === "arrowleft" ? -d : k === "arrowright" ? d : 0, k === "arrowup" ? -d : k === "arrowdown" ? d : 0);
      } else if (e.shiftKey && e.code === "Digit1") zoomToFit();
      else if (e.shiftKey && e.code === "Digit2") zoomToFit(selectedShapes().length ? selectedShapes() : undefined);
      else if (e.shiftKey && e.code === "Digit0") zoomReset();
      else if (e.shiftKey && k === "h") layer.classList.toggle("bare");
      else if (k === "enter" && selected.size === 1 && selectedShapes()[0]?.type === "text") editText(selectedShapes()[0] as Shape & { type: "text" });
      else if (k === "h" && (view !== "board" || opts.page)) handled = false;
      else if (KEYS[k]) setTool(KEYS[k]);
      else if (k >= "1" && k <= String(COLORS.length)) setColor(COLORS[Number(k) - 1].c);
      else if (k === "[") setWeight(weight - 1);
      else if (k === "]") setWeight(weight + 1);
      else if (k === "g" && !opts.page && view === "screen") toggleFollowScroll();
      else if (k === "b" && !opts.page) toggleBoard();
      else if (k === "f" && !opts.page) void freeze();
      else if (k === "c") clear();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  window.addEventListener("keyup", (e) => {
    if ((e.key === " " || e.code === "Space") && spaceDown) ((spaceDown = false), updateCursor());
    if (e.key === "Alt") altDown = false;
  });
  window.addEventListener("blur", () => {
    if (spaceDown) ((spaceDown = false), updateCursor());
    altDown = false;
  });

  // Outside the app there's no shell: do its part here (⌥D, and holding ⌥ to draw while using the screen).
  if (!bridge.available) {
    const setHold = (on: boolean) => {
      holding = on && mode === "pass";
      layer.classList.toggle("hold", holding);
      updateCursor();
    };
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyD") {
          e.preventDefault();
          e.stopPropagation();
          request(mode === "draw" ? "pass" : "draw");
        } else if (e.key === "Alt" && mode === "pass" && !holding) setHold(true);
      },
      true,
    );
    window.addEventListener("keyup", (e) => {
      if (e.key === "Alt" && holding) setHold(false);
    });
    window.addEventListener("blur", () => holding && setHold(false));
  }

  // On a page, the screen layer's camera is the scroll position: the ink stays on what it was drawn on.
  if (opts.page) {
    const follow = () => {
      if (editing) commitText();
      layers.screen.cam = { x: -scrollX, y: -scrollY, z: 1 };
      if (view === "screen") render();
    };
    addEventListener("scroll", follow, { passive: true });
    follow();
  }

  refreshBar();
  /** Put shapes on the screen layer (the website's opening scribbles). */
  const setScreenShapes = (shapes: Shape[]) => {
    layers.screen.shapes = shapes;
    if (view === "screen") render();
  };
  return {
    setMode,
    layers,
    request,
    setScreenShapes,
    getMode: () => mode,
    /** pick the pen's ink (the website's ink picker) */
    setColor: (c: string) => {
      if (c === color) return;
      color = c;
      refreshBar();
    },
    freeze: () => void freeze(),
    exportImage: (save: boolean) => void exportImage(save),
  };
}

/** "2026-11-28 at 14.03.07", like macOS screenshots. */
function stamp() {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

/** Outside the app there's no screen to capture: a stand-in, so the board can be tried in a browser. */
function demoScreen() {
  const c = document.createElement("canvas");
  c.width = innerWidth;
  c.height = innerHeight;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, "#dbe7ff");
  grad.addColorStop(1, "#f6e9ff");
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#fff";
  g.fillRect(c.width * 0.18, c.height * 0.16, c.width * 0.64, c.height * 0.66);
  g.fillStyle = "#1e1e22";
  g.font = "600 28px -apple-system, sans-serif";
  g.fillText("A frozen screen", c.width * 0.22, c.height * 0.25);
  return c.toDataURL("image/jpeg", 0.9);
}
