import { bridge, CaptureError, newId } from "../bridge";
import type { Insets } from "../protocol";
import { renderPNG } from "./export";
import { OnboardingStage } from "./onboarding";
import { Renderer, TEXT_LINE } from "./render";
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

const SVG = "http://www.w3.org/2000/svg";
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
const TEXT_SIZE = 30;
const SLOP = 6;
const HANDLE = 8;
const MAX_SCREEN_CONTEXTS = 60;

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

export function mountSketch() {
  const layer = document.createElement("div");
  layer.className = "sketch-layer";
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
  const ui = document.createElementNS(SVG, "g");
  ui.classList.add("sketch-ui");
  const dot = document.createElementNS(SVG, "circle");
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
  const caret = document.createElement("div");
  caret.className = "sketch-caret";

  const bar = document.createElement("div");
  bar.className = "sketch-bar";
  bar.innerHTML =
    `<button class="sketch-mode" data-act="pass" title="Screen locked to canvas — click or press Esc to use your Mac"><span class="sketch-mode-dot"></span><span class="sketch-mode-pen">${icon(ICON.pen)}</span><span class="sketch-mode-label">Drawing</span><kbd class="sketch-mode-key">Esc</kbd></button>` +
    `<span class="sketch-passhint">Hold <b>⌥</b></span>` +
    `<span class="sketch-sep"></span>` +
    TOOLS.map((x) => `<button class="draw-only" data-tool="${x.t}" title="${x.name} — ${x.key}">${icon(ICON[x.t])}<i>${x.key}</i></button>`).join("") +
    `<span class="sketch-sep draw-only"></span>` +
    COLORS.map((x, i) => `<button class="swatch draw-only" data-color="${i}" title="${x.name} — ${i + 1}"><span style="background:${x.c}"></span></button>`).join("") +
    `<span class="sketch-sep draw-only"></span>` +
    `<button class="weight-btn draw-only" data-act="weight" title="Stroke width: Medium — [ ]"><span class="weight-line"></span><i>M</i></button>` +
    `<span class="sketch-sep draw-only"></span>` +
    `<button class="draw-only" data-act="board" title="Board: an infinite canvas — B">${icon(ICON.board)}<i>B</i></button>` +
    `<button class="draw-only" data-act="freeze" title="Freeze the screen onto the board — F">${icon(ICON.freeze)}<i>F</i></button>` +
    `<button class="draw-only" data-act="export" title="Save as a picture (to Pictures › heycanvas) and copy it — ⌘S. Copy only — ⌘⇧C">${icon(ICON.export)}</button>` +
    `<span class="sketch-sep draw-only"></span>` +
    `<button class="draw-only" data-act="undo" title="Undo — ⌘Z (redo ⌘⇧Z)">${icon(ICON.undo)}</button>` +
    `<button data-act="clear" title="Clear this layer — C">${icon(ICON.clear)}</button>` +
    `<button data-act="done" class="sketch-done" title="Close (the board stays)">${icon(ICON.done)}</button>`;
  layer.append(paper, svg, hint, zoomChip, toast, caret, bar);
  document.body.append(layer);

  const assets = new Map<string, string>();
  const mkLayer = (g: SVGGElement): Layer => ({ shapes: [], history: new History(), cam: { x: 0, y: 0, z: 1 }, renderer: new Renderer(g, assets), g });
  const layers: Record<View, Layer> = { screen: mkLayer(inkScreen), board: mkLayer(inkBoard) };
  const screenContexts = new Map<string, ScreenSnapshot>();
  let currentContext = "default";
  let pendingContext: string | null = null;
  let view: View = "screen";
  let mode: Mode = "off";
  let displayActive = true;
  let holding = false;
  let tool: Tool = "pen";
  let color = COLORS[0].c;
  let weight = 1;
  let seed = 1;
  let selected = new Set<string>();
  const hidden = new Set<string>();
  let op: Op | null = null;
  let editing: { el: HTMLDivElement; id?: string; at: Pt; size: number; color: string } | null = null;
  let pointer: Pt = [innerWidth / 2, innerHeight / 2];
  let spaceDown = false;
  let altDown = false;
  let anim = 0;
  let localClip = "";
  let laserTrails: LaserTrail[] = [];
  let laserRaf = 0;

  const cur = () => layers[view];
  const live = () => mode === "draw" || (mode === "pass" && holding);
  const activeTool = (): Tool => (holding && (tool === "select" || tool === "hand" || tool === "text") ? "pen" : tool);
  const cam = () => cur().cam;
  const W = (p: Pt) => toWorld(cam(), p);
  const panning = () => view === "board" && (spaceDown || tool === "hand");

  const undoBtn = bar.querySelector<HTMLButtonElement>('[data-act="undo"]')!;
  const clearBtn = bar.querySelector<HTMLButtonElement>('[data-act="clear"]')!;

  const syncActionStates = () => {
    const L = cur();
    undoBtn.disabled = !L.history.canUndo;
    clearBtn.disabled = !L.shapes.length;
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
    syncActionStates();
    persist();
  };

  const selectedShapes = () => cur().shapes.filter((s) => selected.has(s.id));
  const isLine = (s: Shape): s is Shape & { type: "line" | "arrow" } => s.type === "line" || s.type === "arrow";

  const renderLaser = () => {
    laserRaf = 0;
    const now = performance.now();
    if (op?.kind === "laser" && op.trail.pts.length) {
      op.trail.pts[op.trail.pts.length - 1].t = now;
    }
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

  const selectionBox = (): Bounds | null => {
    const sel = selectedShapes();
    const b = union(sel.map(bounds));
    if (!b) return null;
    const c = cam(), [x, y] = toScreen(c, [b.x, b.y]);
    const maxW = sel.reduce((m, s) => Math.max(m, strokeWidth(s)), STROKE);
    const pad = (maxW / 2) * c.z + 4;
    return { x: x - pad, y: y - pad, w: b.w * c.z + pad * 2, h: b.h * c.z + pad * 2 };
  };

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
    const t = activeTool();
    let c = "";
    if (op?.kind === "pan") c = "grabbing";
    else if (panning()) c = "grab";
    else if (t === "select" && !op) {
      const g = gripAt(pointer);
      c = g ? (g.kind === "end" ? "pointer" : CURSOR[g.handle]) : "";
    }
    layer.style.cursor = c;
    dot.style.display = (t === "pen" || t === "highlighter" || t === "laser" || t === "eraser") && !panning() ? "" : "none";
    if (t === "highlighter") dot.setAttribute("r", String(Math.max(5, (HIGHLIGHT_WIDTHS[weight] * cam().z) / 2)));
  };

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
    if (mode === "pass") {
      say("Cleared", { label: "Undo", run: undo }, 4500);
    } else {
      say("Cleared — ⌘Z to undo", undefined, 2200);
    }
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
    const modeBtn = bar.querySelector<HTMLButtonElement>('[data-act="pass"]')!;
    const modeLabel = modeBtn.querySelector<HTMLSpanElement>(".sketch-mode-label")!;
    const modeKey = modeBtn.querySelector<HTMLElement>(".sketch-mode-key")!;
    const isDrawing = mode === "draw" || (mode === "pass" && holding);
    modeBtn.classList.toggle("drawing", isDrawing);
    if (mode === "draw") {
      modeLabel.textContent = view === "board" ? "Board" : "Drawing";
      modeKey.textContent = "Esc";
      modeBtn.title = "Screen locked to canvas — click or press Esc to use your Mac";
    } else if (holding) {
      modeLabel.textContent = "Drawing";
      modeKey.textContent = "⌥";
      modeBtn.title = "Release ⌥ to return to your apps";
    } else {
      modeLabel.textContent = "Draw";
      modeKey.textContent = "⌥⌥";
      modeBtn.title = "Screen unlocked — click or double-tap ⌥ to draw";
    }
    bar.querySelector('[data-act="board"]')!.classList.toggle("active", view === "board");
    const t = activeTool();
    layer.dataset.tool = t;
    const r =
      t === "eraser"
        ? 10
        : t === "highlighter"
          ? Math.max(5, (HIGHLIGHT_WIDTHS[weight] * cam().z) / 2)
          : t === "laser"
            ? 5.5
            : Math.max(3, (STROKE_WIDTHS[weight] + 3) / 2);
    dot.setAttribute("r", String(r));
    dot.setAttribute("fill", t === "eraser" ? "rgb(255 255 255 / 0.35)" : color);
    dot.style.color = color;
    syncActionStates();
    updateCursor();
  };

  const setTool = (t: Tool, broadcast = true) => {
    commitText();
    if (t !== "select" && selected.size) (selected.clear(), render());
    tool = t;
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
    color = c;
    if (editing) {
      editing.color = c;
      editing.el.style.color = c;
      syncCaret();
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
    layer.classList.toggle("board", v === "board");
    inkBoard.style.display = v === "board" ? "" : "none";
    inkScreen.style.display = v === "screen" ? "" : "none";
    if (v === "screen" && tool === "hand") tool = "pen";
    refreshBar();
    render();
  };
  inkBoard.style.display = "none";

  const applyInsets = (insets?: Insets) => {
    if (!insets) return;
    if (insets.top != null) layer.style.setProperty("--sketch-top", `${insets.top}px`);
    if (insets.bottom != null) layer.style.setProperty("--sketch-bottom", `${insets.bottom}px`);
    if (insets.left != null) layer.style.setProperty("--sketch-left", `${insets.left}px`);
    if (insets.right != null) layer.style.setProperty("--sketch-right", `${insets.right}px`);
    onboarding.setInsets(insets);
  };

  const setDisplayActive = (active: boolean, insets?: Insets) => {
    applyInsets(insets);
    if (displayActive === active) return;
    displayActive = active;
    layer.classList.toggle("inactive", !active);
    if (!active) commitText();
    if (mode === "pass") reportInteractiveRects();
  };

  const switchScreenContext = (nextKey: string) => {
    if (!nextKey) return;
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
  };

  const setMode = (m: Mode, insets?: Insets, active?: boolean) => {
    applyInsets(insets);
    if (active !== undefined) {
      displayActive = active;
      layer.classList.toggle("inactive", !active);
    }
    if (mode === m) {
      if (m === "pass") reportInteractiveRects();
      return;
    }
    mode = m;
    holding = false;
    layer.classList.remove("hold");
    layer.classList.toggle("on", m !== "off");
    layer.classList.toggle("pass", m === "pass");
    if (m === "draw") {
      layer.classList.remove("bare");
      window.focus();
      onboarding.onEnterDraw();
    } else {
      commitText();
      op = null;
      spaceDown = false;
      altDown = false;
      selected = new Set();
      setView("screen");
      if (m === "pass") {
        layer.classList.remove("bare");
        onboarding.onEnterPass();
        reportInteractiveRects();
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
        onboarding.onCloseMode();
      }
      render();
    }
    refreshBar();
    if (onboarding.active) reportInteractiveRects();
  };

  const reportInteractiveRects = () =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (mode !== "pass" && !(mode === "off" && onboarding.active)) return;
        const rects: { x: number; y: number; w: number; h: number }[] = [];
        if (mode === "pass" && displayActive) {
          const b = bar.getBoundingClientRect();
          if (b.width > 0 && b.height > 0) rects.push({ x: b.x - 4, y: b.y - 4, w: b.width + 8, h: b.height + 8 });
          if (toast.classList.contains("show") && toast.classList.contains("actionable")) {
            const t = toast.getBoundingClientRect();
            if (t.width > 0 && t.height > 0) rects.push({ x: t.x - 4, y: t.y - 4, w: t.width + 8, h: t.height + 8 });
          }
        }
        if (onboarding.active) {
          rects.push(...onboarding.hitRects());
        }
        bridge.post({ type: "draw.rects", rects });
      }),
    );

  const onboarding = new OnboardingStage({
    onWake: () => request("draw"),
    onRequestScreenRecording: () => bridge.post({ type: "onboarding.requestScreenRecording" }),
    onToggleLaunchAtLogin: () => bridge.post({ type: "onboarding.toggleLaunchAtLogin" }),
    onDone: () => {
      bridge.post({ type: "onboarding.done" });
      if (mode === "pass") reportInteractiveRects();
    },
    onRectsChange: () => reportInteractiveRects(),
  });

  new ResizeObserver(() => {
    if (mode === "pass" || onboarding.active) reportInteractiveRects();
  }).observe(bar);
  addEventListener("resize", () => {
    if (mode === "pass" || onboarding.active) reportInteractiveRects();
  });

  const startOnboarding = (screenRecording: boolean, launchAtLogin: boolean, insets?: Insets, menuX?: number) => {
    applyInsets(insets);
    onboarding.start(screenRecording, launchAtLogin, insets, menuX);
  };

  bridge.subscribe((m) => {
    if (m.type === "draw") setMode(m.mode, m.insets, m.active);
    else if (m.type === "display.active") setDisplayActive(m.active, m.insets);
    else if (m.type === "onboarding.show") startOnboarding(m.screenRecording, m.launchAtLogin, m.insets, m.menuX);
    else if (m.type === "onboarding.status") onboarding.updateStatus(m.screenRecording, m.launchAtLogin);
    else if (m.type === "tool.sync") {
      if (TOOLS.some((x) => x.t === m.tool)) tool = m.tool as Tool;
      if (m.color) color = m.color;
      if (typeof m.weight === "number") weight = Math.max(0, Math.min(STROKE_WIDTHS.length - 1, m.weight));
      refreshBar();
    } else if (m.type === "draw.hold") {
      holding = m.on && mode === "pass";
      layer.classList.toggle("hold", holding);
      refreshBar();
    } else if (m.type === "draw.magnify") {
      if (mode === "draw" && view === "board" && !op) setCam(zoomAt(cam(), [m.x, m.y], cam().z * (1 + m.m)));
    } else if (m.type === "context.change") {
      switchScreenContext(m.key);
    } else if (m.type === "board.data") loadBoard(m.json);
  });

  const request = (m: Mode) => {
    bridge.post({ type: "draw", mode: m });
    setMode(m);
  };

  const stopAnim = () => cancelAnimationFrame(anim);
  const setCam = (c: Camera) => {
    stopAnim();
    cur().cam = c;
    render();
  };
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
      e.preventDefault();
      if (view !== "board" || gesture) return;
      const k = e.deltaMode === 1 ? 16 : 1;
      const c = cam();
      if (e.ctrlKey || e.metaKey) setCam(zoomAt(c, [e.clientX, e.clientY], c.z * Math.exp(-e.deltaY * k * 0.01)));
      else setCam({ ...c, x: c.x - e.deltaX * k, y: c.y - e.deltaY * k });
    },
    { passive: false },
  );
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

  bar.addEventListener("pointerdown", (e) => e.stopPropagation());
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button");
    if (!b || b.disabled) return;
    if (b.dataset.tool) setTool(b.dataset.tool as Tool);
    else if (b.dataset.color) setColor(COLORS[Number(b.dataset.color)].c);
    else if (b.dataset.act === "weight") setWeight((weight + 1) % STROKE_WIDTHS.length);
    else if (b.dataset.act === "pass") request(mode === "pass" ? "draw" : "pass");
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

  const toggleBoard = () => {
    if (mode !== "draw") request("draw");
    setView(view === "board" ? "screen" : "board");
  };

  let toastTimer = 0;
  const hideToast = () => {
    const wasActionable = toast.classList.contains("actionable");
    toast.classList.remove("show", "actionable");
    if (wasActionable && mode === "pass") reportInteractiveRects();
  };
  const say = (msg: string, action?: { label: string; run: () => void }, ms = 3200) => {
    toast.replaceChildren(document.createTextNode(msg));
    toast.classList.toggle("actionable", !!action);
    if (action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = action.label;
      btn.addEventListener("pointerdown", (e) => e.stopPropagation());
      btn.addEventListener("click", () => {
        hideToast();
        action.run();
      });
      toast.append(btn);
    }
    toast.classList.add("show");
    if (action && mode === "pass") reportInteractiveRects();
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(hideToast, action ? Math.max(ms, 4500) : ms);
  };
  const sayCaptureError = (err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : fallback;
    if (err instanceof CaptureError && err.permission) {
      say(msg, { label: "Open Settings", run: () => bridge.post({ type: "openPermissionSettings" }) }, 7000);
    } else {
      say(msg);
    }
  };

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
      if (!editing.el.contains(e.target as Node)) {
        e.preventDefault();
        const sp: Pt = [e.clientX, e.clientY], wp = W(sp);
        commitText(true);
        const hit = topHit(cur().shapes, wp, SLOP / cam().z);
        if (hit && e.button === 0) {
          layer.setPointerCapture(e.pointerId);
          selectDown(sp, wp, e.shiftKey);
        } else {
          selected = new Set();
          render();
        }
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

    const t = activeTool();
    if (t === "text") {
      if (mode !== "draw") request("draw");
      const hit = topHit(L.shapes, wp, SLOP / L.cam.z);
      return hit?.type === "text" ? editText(hit) : startText(wp);
    }
    layer.setPointerCapture(e.pointerId);

    if (t === "eraser") {
      op = { kind: "erase", before: L.shapes, last: wp, removed: false };
      return eraseAlong(wp, wp);
    }
    if (t === "laser") {
      const trail: LaserTrail = { color, width: (STROKE_WIDTHS[weight] + 1.2) / L.cam.z, pts: [{ x: wp[0], y: wp[1], t: performance.now() }] };
      laserTrails.push(trail);
      op = { kind: "laser", trail };
      scheduleLaser();
      return;
    }
    if (t === "select") return selectDown(sp, wp, e.shiftKey);

    const id = newId(), s = newShape(t, wp, id, mode === "draw" && (e.altKey || altDown));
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
        const b = s && bounds(s);
        if (!s || (s.type !== "pen" && s.type !== "highlighter" && b && Math.max(b.w, b.h) * L.cam.z < 5)) L.shapes = o.before;
        else {
          L.history.push(o.before);
          onboarding.onStrokeFinished([e.clientX, e.clientY]);
          if (mode === "draw" && s.type !== "pen" && s.type !== "highlighter") {
            tool = "select";
            selected = new Set([s.id]);
            refreshBar();
            syncTool();
          }
        }
        break;
      }
      case "laser":
        if (o.trail.pts.length > 2) onboarding.onStrokeFinished([e.clientX, e.clientY]);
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

  const handFont = () => getComputedStyle(document.documentElement).getPropertyValue("--hand").trim() || "sans-serif";
  const measureCtx = document.createElement("canvas").getContext("2d")!;
  const measure = (text: string, size: number) => {
    measureCtx.font = `${size}px ${handFont()}`;
    const lines = text.split("\n");
    return { w: Math.max(1, ...lines.map((l) => measureCtx.measureText(l).width)), h: lines.length * size * TEXT_LINE };
  };

  const hideCaret = () => {
    caret.classList.remove("show", "solid");
  };

  let caretSolidTimer = 0;
  const syncCaret = (typing = false) => {
    const ed = editing;
    if (!ed) return hideCaret();
    const sel = getSelection();
    const edRect = ed.el.getBoundingClientRect();
    const padX = 6;
    const padY = 2;
    const lineH = ed.size * cam().z * TEXT_LINE;
    const caretH = Math.max(18, ed.size * cam().z * 1.05);
    let x = edRect.left + padX;
    let y = edRect.top + padY + (lineH - caretH) / 2;
    let h = caretH;

    if (sel && sel.rangeCount > 0 && ed.el.contains(sel.focusNode)) {
      const range = sel.getRangeAt(0).cloneRange();
      range.collapse(false);
      const rects = range.getClientRects();
      const r = rects[rects.length - 1] ?? range.getBoundingClientRect();
      if (r.height > 0 && (r.left > 0 || r.top > 0)) {
        x = r.left;
        y = r.top + Math.max(0, (r.height - caretH) / 2);
        h = Math.min(r.height, caretH);
      } else {
        const pre = document.createRange();
        pre.selectNodeContents(ed.el);
        pre.setEnd(range.endContainer, range.endOffset);
        const frag = pre.cloneContents();
        const textBefore = frag.textContent ?? "";
        const brs = frag.querySelectorAll("br").length;
        const nl = (textBefore.match(/\n/g)?.length ?? 0) + brs;
        y = edRect.top + padY + nl * lineH + (lineH - caretH) / 2;
      }
    }

    caret.style.left = `${x}px`;
    caret.style.top = `${y}px`;
    caret.style.height = `${h}px`;
    caret.style.background = ed.color;
    caret.classList.add("show");
    if (typing) {
      caret.classList.add("solid");
      clearTimeout(caretSolidTimer);
      caretSolidTimer = window.setTimeout(() => caret.classList.remove("solid"), 380);
    }
  };

  document.addEventListener("selectionchange", () => {
    if (editing) syncCaret();
  });

  function openEditor(at: Pt, size: number, text: string, textColor: string, id?: string) {
    const c = cam(), [x, y] = toScreen(c, at);
    const ed = document.createElement("div");
    ed.className = "sketch-edit";
    ed.contentEditable = "plaintext-only";
    ed.style.left = `${x - 6}px`;
    ed.style.top = `${y - 2}px`;
    ed.style.color = textColor;
    ed.style.fontSize = `${size * c.z}px`;
    ed.style.lineHeight = String(TEXT_LINE);
    ed.textContent = text;
    ed.addEventListener("input", () => syncCaret(true));
    ed.addEventListener("keyup", () => syncCaret(true));
    ed.addEventListener("pointerup", () => requestAnimationFrame(() => syncCaret()));
    ed.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Tab") {
        ev.preventDefault();
        document.execCommand("insertText", false, "  ");
        syncCaret(true);
        return;
      }
      if (ev.key === "Escape" || (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey))) {
        ev.preventDefault();
        commitText(true);
      }
    });
    layer.append(ed);
    editing = { el: ed, id, at, size, color: textColor };
    ed.focus();
    if (text) {
      const r = document.createRange();
      r.selectNodeContents(ed);
      r.collapse(false);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(r);
    }
    render();
    requestAnimationFrame(() => syncCaret());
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
    hideCaret();
  }

  function commitText(finish = false): string | null {
    const ed = editing;
    if (!ed) return null;
    editing = null;
    hideCaret();
    const text = ed.el.innerText.replace(/\n+$/, "");
    ed.el.remove();
    const L = cur();
    let committedId: string | null = null;
    if (ed.id) {
      hidden.delete(ed.id);
      const old = L.shapes.find((s) => s.id === ed.id);
      if (old && old.type === "text") {
        if (!text.trim()) {
          selected.delete(ed.id);
          apply(L.shapes.filter((s) => s.id !== ed.id));
        } else {
          committedId = ed.id;
          if (text !== old.text || ed.color !== old.color) {
            apply(L.shapes.map((s) => (s.id === ed.id ? { ...old, text, color: ed.color, ...measure(text, old.size) } : s)));
          }
        }
      }
    } else if (text.trim()) {
      committedId = newId();
      apply([...L.shapes, { id: committedId, type: "text", x: ed.at[0], y: ed.at[1], text, size: ed.size, color: ed.color, seed: 0, ...measure(text, ed.size) }]);
      onboarding.onStrokeFinished(toScreen(cam(), ed.at));
    }
    if (finish && mode === "draw") {
      tool = "select";
      selected = committedId ? new Set([committedId]) : new Set();
      refreshBar();
      syncTool();
    }
    render();
    return committedId;
  }

  const copy = () => {
    const sel = selectedShapes();
    if (!sel.length) return false;
    const text = serialize(sel, assets);
    localClip = text;
    bridge.post({ type: "pasteboard.write", text });
    return true;
  };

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

  let freezing = false;
  async function freeze() {
    if (freezing) return;
    freezing = true;
    commitText();
    if (mode !== "draw") request("draw");
    try {
      const url = bridge.available ? await bridge.capture() : demoScreen();
      const vw = innerWidth, vh = innerHeight;
      const B = layers.board;
      const content = union(B.shapes.map(bounds));
      const at: Pt = content ? [content.x + content.w + 96, content.y] : toWorld(B.cam, [0, 0]);
      const k = content ? 1 : 1 / B.cam.z;
      const asset = newId();
      assets.set(asset, url);
      const img: Shape = { id: newId(), type: "image", x: at[0], y: at[1], w: vw * k, h: vh * k, asset, color: "", seed: 0 };
      const fromScreen = view === "screen";
      const [sx0, sy0] = fromScreen ? toWorld(layers.screen.cam, [0, 0]) : [0, 0];
      const carried = fromScreen ? layers.screen.shapes.map((s) => transform(s, { x: sx0, y: sy0, w: vw, h: vh }, { x: at[0], y: at[1], w: vw * k, h: vh * k })) : [];
      if (fromScreen && layers.screen.shapes.length) {
        layers.screen.history.push(layers.screen.shapes);
        layers.screen.shapes = [];
        layers.screen.cam = { x: 0, y: 0, z: 1 };
      }
      B.history.push(B.shapes);
      B.shapes = [...B.shapes, img, ...carried];
      if (fromScreen) B.cam = { x: -at[0] / k, y: -at[1] / k, z: 1 / k };
      layer.classList.add("shutter");
      setTimeout(() => layer.classList.remove("shutter"), 320);
      setView("board");
      setTool("select");
      selected = new Set([img.id]);
      flushPersist();
      animateTo(fitCamera(bounds(img), vw, vh, Math.min(vw, vh) * 0.07, MAX_ZOOM), fromScreen ? 520 : 420);
    } catch (err) {
      sayCaptureError(err, "Couldn't take a screenshot");
    } finally {
      freezing = false;
    }
  }

  let exporting = false;
  async function exportImage(save: boolean) {
    if (exporting) return;
    exporting = true;
    commitText();
    try {
      const L = cur(), dpr = window.devicePixelRatio || 1, font = handFont();
      let url: string;
      if (view === "screen") {
        const shot = bridge.available ? await bridge.capture() : demoScreen();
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
      if (!bridge.available) {
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        return say(`Downloaded ${name}`);
      }
      await bridge.saveFile(name, url);
      say("Saved to Pictures › heycanvas, and copied");
    } catch (err) {
      sayCaptureError(err, "Couldn't export");
    } finally {
      exporting = false;
    }
  }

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
      else if (k === "h" && view !== "board") handled = false;
      else if (KEYS[k]) setTool(KEYS[k]);
      else if (k >= "1" && k <= String(COLORS.length)) setColor(COLORS[Number(k) - 1].c);
      else if (k === "[") setWeight(weight - 1);
      else if (k === "]") setWeight(weight + 1);
      else if (k === "b") toggleBoard();
      else if (k === "f") void freeze();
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

  if (!bridge.available) {
    let lastAltUp = 0;
    const setHold = (on: boolean) => {
      holding = on && mode === "pass";
      layer.classList.toggle("hold", holding);
      refreshBar();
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
      if (e.key === "Alt") {
        if (holding) setHold(false);
        const now = performance.now();
        if (now - lastAltUp < 320) {
          lastAltUp = 0;
          request(mode === "draw" ? "pass" : "draw");
        } else {
          lastAltUp = now;
        }
      }
    });
    window.addEventListener("blur", () => holding && setHold(false));
  }

  refreshBar();
  return {
    setMode,
    startOnboarding,
    layers,
    request,
    getMode: () => mode,
    freeze: () => void freeze(),
    exportImage: (save: boolean) => void exportImage(save),
  };
}

function stamp() {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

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
