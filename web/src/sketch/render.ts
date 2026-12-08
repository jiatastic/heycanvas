import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import { strokeWidth, type Pt, type Shape } from "./scene";

const SVG = "http://www.w3.org/2000/svg";
export const TEXT_LINE = 1.25;
export const baseline = (size: number, i: number) => size * TEXT_LINE * i + size * (TEXT_LINE / 2 + 0.36);

export class Renderer {
  private cache = new Map<string, { s: Shape; node: SVGGElement }>();

  constructor(
    private readonly root: SVGGElement,
    private readonly assets: Map<string, string>,
  ) {}

  render(shapes: readonly Shape[], hidden: ReadonlySet<string>) {
    const seen = new Set<string>();
    let i = 0;
    for (const s of shapes) {
      seen.add(s.id);
      let c = this.cache.get(s.id);
      if (!c || !sameLook(c.s, s)) {
        c?.node.remove();
        c = { s, node: this.draw(s) };
        this.cache.set(s.id, c);
        c.node.setAttribute("transform", `translate(${s.x} ${s.y})`);
      } else if (c.s.x !== s.x || c.s.y !== s.y) {
        c.node.setAttribute("transform", `translate(${s.x} ${s.y})`);
      }
      c.s = s;
      c.node.style.display = hidden.has(s.id) ? "none" : "";
      const at = this.root.childNodes[i] ?? null;
      if (at !== c.node) this.root.insertBefore(c.node, at);
      i++;
    }
    for (const [id, c] of this.cache)
      if (!seen.has(id)) {
        c.node.remove();
        this.cache.delete(id);
      }
  }

  private draw(s: Shape): SVGGElement {
    const g = document.createElementNS(SVG, "g");
    g.classList.add("sketch-stroke");
    const rc = rough.svg(this.root.ownerSVGElement!);
    switch (s.type) {
      case "pen": {
        const path = document.createElementNS(SVG, "path");
        path.classList.add("sketch-pen");
        path.setAttribute("fill", s.color);
        path.setAttribute("d", freehandPath(s.points, strokeWidth(s)));
        g.append(path);
        break;
      }
      case "highlighter": {
        g.classList.add("sketch-highlighter");
        const path = document.createElementNS(SVG, "path");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", s.color);
        path.setAttribute("stroke-width", String(strokeWidth(s)));
        path.setAttribute("d", smooth(s.points));
        g.append(path);
        break;
      }
      case "rect":
      case "ellipse":
      case "line":
      case "arrow":
        for (const d of roughShapes(s)) g.append(rc.draw(d));
        break;
      case "text": {
        const t = document.createElementNS(SVG, "text");
        t.setAttribute("class", "sketch-text");
        t.setAttribute("fill", s.color);
        t.setAttribute("font-size", String(s.size));
        s.text.split("\n").forEach((line, i) => {
          const sp = document.createElementNS(SVG, "tspan");
          sp.setAttribute("x", "0");
          sp.setAttribute("y", String(baseline(s.size, i)));
          sp.textContent = line || " ";
          t.append(sp);
        });
        g.append(t);
        break;
      }
      case "image": {
        g.classList.add("sketch-image");
        const img = document.createElementNS(SVG, "image");
        img.setAttribute("href", this.assets.get(s.asset) ?? "");
        img.setAttribute("width", String(s.w));
        img.setAttribute("height", String(s.h));
        img.setAttribute("preserveAspectRatio", "none");
        g.append(img);
        break;
      }
    }
    return g;
  }
}

const gen = rough.generator();
type Drawable = ReturnType<typeof gen.line>;

export const HIGHLIGHT_ALPHA = 0.36;

function tint(hex: string, alpha: number) {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  if (full.length < 6) return hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function roughShapes(s: Shape): Drawable[] {
  const sw = strokeWidth(s);
  const fill = (s.type === "rect" || s.type === "ellipse") && s.fill ? { fill: tint(s.color, 0.18), fillStyle: "solid" as const } : {};
  const o = { seed: s.seed || 1, stroke: s.color, strokeWidth: sw, roughness: 1.1, bowing: 1, ...fill };
  switch (s.type) {
    case "rect":
      return s.w > 0 && s.h > 0 ? [gen.rectangle(0, 0, s.w, s.h, o)] : [];
    case "ellipse":
      return s.w > 0 && s.h > 0 ? [gen.ellipse(s.w / 2, s.h / 2, s.w, s.h, o)] : [];
    case "line":
    case "arrow": {
      const [a, b] = [s.points[0], s.points[s.points.length - 1]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) return [];
      const out = [gen.line(a[0], a[1], b[0], b[1], o)];
      if (s.type === "arrow" && len > 6) {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const L = Math.min(24 + sw * 1.5, 8 + len * 0.18);
        for (const side of [-1, 1]) {
          const r = ang + Math.PI + side * 0.48;
          out.push(gen.line(b[0], b[1], b[0] + Math.cos(r) * L, b[1] + Math.sin(r) * L, { ...o, roughness: 0.5 }));
        }
      }
      return out;
    }
    default:
      return [];
  }
}

function sameLook(a: Shape, b: Shape) {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of kb) if (k !== "x" && k !== "y" && (a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
  return true;
}

export function freehandPath(points: Pt[], width: number): string {
  if (!points.length) return "";
  if (points.length === 1) {
    const [x, y] = points[0];
    const r = Math.max(1.4, width * 0.56);
    return `M${x - r} ${y} a${r} ${r} 0 1 0 ${r * 2} 0 a${r} ${r} 0 1 0 ${-r * 2} 0`;
  }
  const stroke = getStroke(points, {
    size: width * 1.45,
    thinning: 0.42,
    smoothing: 0.55,
    streamline: 0.45,
    simulatePressure: true,
    last: true,
  });
  if (!stroke.length) return "";
  let d = `M${stroke[0][0].toFixed(1)} ${stroke[0][1].toFixed(1)}`;
  for (let i = 0; i < stroke.length; i++) {
    const [x0, y0] = stroke[i];
    const [x1, y1] = stroke[(i + 1) % stroke.length];
    d += ` Q${x0.toFixed(1)} ${y0.toFixed(1)} ${((x0 + x1) / 2).toFixed(1)} ${((y0 + y1) / 2).toFixed(1)}`;
  }
  return `${d} Z`;
}

export function smooth(pts: Pt[]) {
  if (!pts.length) return "";
  if (pts.length === 1) return `M${pts[0][0]} ${pts[0][1]} l0.01 0`;
  if (pts.length < 3) return `M${pts[0][0]} ${pts[0][1]} L${pts[1][0]} ${pts[1][1]}`;
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    d += ` Q${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return d + ` L${lx} ${ly}`;
}
