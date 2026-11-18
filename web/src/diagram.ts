import DOMPurify from "dompurify";
import rough from "roughjs";
import type { Rect } from "./capture";

/**
 * Claude's explanatory sketches (the `diagram` tool): a small SVG drawn stroke by stroke on a paper card,
 * placed in empty screen space. One at a time. See DESIGN.md "Claude's diagrams".
 */
export class Diagram {
  /** Where the card is (CSS px), so the note and tags keep off it. */
  rect: Rect | null = null;

  /** Dragging needs the whole overlay to take the mouse; moved = the note should re-place. */
  onDrag?: (active: boolean) => void;
  onMoved?: () => void;

  constructor(private layer: HTMLElement) {}

  clear() {
    this.layer.replaceChildren();
    this.rect = null;
  }

  show(svgText: string, title: string | undefined, place: (w: number, h: number) => { x: number; y: number }) {
    this.clear();
    // The model writes the SVG: allow only plain drawing elements, nothing that loads or runs anything.
    const clean = DOMPurify.sanitize(svgText, {
      USE_PROFILES: { svg: true },
      FORBID_TAGS: ["image", "foreignObject", "style", "script", "a", "use", "animate", "set", "animateMotion", "animateTransform"],
      FORBID_ATTR: ["href", "xlink:href", "style", "onload", "onclick"],
    });
    const card = document.createElement("div");
    card.className = "diagram";
    card.innerHTML = clean;
    const svg = card.querySelector("svg");
    if (!svg) throw new Error("diagram needs an <svg> element");

    if (title) {
      const cap = document.createElement("div");
      cap.className = "diagram-title";
      cap.textContent = title;
      card.prepend(cap);
    }
    card.style.visibility = "hidden";
    this.layer.append(card); // in the DOM so shapes can be measured
    roughen(svg);
    // Frame whatever was actually drawn (models often spill past their own viewBox), with a margin.
    const vb = svg.viewBox?.baseVal;
    let bb = { x: 0, y: 0, width: vb?.width || 400, height: vb?.height || 280 };
    try {
      const b = svg.getBBox();
      if (b.width > 0 && b.height > 0) bb = b;
    } catch {}
    const m = 12;
    const vw = bb.width + m * 2, vh = bb.height + m * 2;
    svg.setAttribute("viewBox", `${bb.x - m} ${bb.y - m} ${vw} ${vh}`);
    const scale = Math.min(420 / vw, 300 / vh, 1.5);
    svg.setAttribute("width", String(Math.round(vw * scale)));
    svg.setAttribute("height", String(Math.round(vh * scale)));
    card.style.visibility = "";
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const at = place(w, h);
    card.style.left = `${at.x}px`;
    card.style.top = `${at.y}px`;
    this.rect = { x: at.x, y: at.y, w, h };
    card.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      card.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY, left: card.offsetLeft, top: card.offsetTop };
      card.classList.add("dragging");
      this.onDrag?.(true);
      const move = (ev: PointerEvent) => {
        card.style.left = `${start.left + ev.clientX - start.x}px`;
        card.style.top = `${start.top + ev.clientY - start.y}px`;
      };
      const up = () => {
        card.removeEventListener("pointermove", move);
        card.removeEventListener("pointerup", up);
        card.classList.remove("dragging");
        this.rect = { x: card.offsetLeft, y: card.offsetTop, w, h };
        this.onDrag?.(false);
        this.onMoved?.();
      };
      card.addEventListener("pointermove", move);
      card.addEventListener("pointerup", up);
    });

    // Draw it in: every outline traced in document order, fills and words fading in as the pen reaches them.
    const items = Array.from(svg.querySelectorAll<SVGElement>("path,line,polyline,polygon,rect,circle,ellipse,text"));
    const plan = items.map((el) => {
      if (el.tagName === "text" || el.hasAttribute("data-fill")) return { el, len: 0, dur: el.tagName === "text" ? 160 : 120 };
      const g = el as unknown as SVGGeometryElement;
      if (!el.getAttribute("stroke")) el.setAttribute("stroke", "#242428");
      if (!el.getAttribute("fill")) el.setAttribute("fill", "none");
      if (!el.getAttribute("stroke-width")) el.setAttribute("stroke-width", "2");
      el.setAttribute("stroke-linecap", "round");
      el.setAttribute("stroke-linejoin", "round");
      let len = 120;
      try {
        len = Math.max(1, g.getTotalLength());
      } catch {}
      return { el, len, dur: Math.min(650, Math.max(140, len * 2)) };
    });
    const total = plan.reduce((s, p) => s + p.dur, 0);
    const k = total > 2800 ? 2800 / total : 1; // whole picture in under ~3s
    let t = 120; // after the card lands
    for (const p of plan) {
      const dur = p.dur * k;
      if (p.el.tagName === "text" || p.el.hasAttribute("data-fill")) {
        p.el.style.opacity = "0";
        p.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, delay: t, fill: "forwards", easing: "ease-out" });
      } else {
        const fill = p.el.getAttribute("fill");
        p.el.style.strokeDasharray = `${p.len}`;
        p.el.style.strokeDashoffset = `${p.len}`;
        p.el.animate([{ strokeDashoffset: p.len }, { strokeDashoffset: 0 }], {
          duration: dur,
          delay: t,
          fill: "forwards",
          easing: "cubic-bezier(0.77, 0, 0.175, 1)",
        });
        if (fill && fill !== "none") {
          p.el.style.fillOpacity = "0";
          p.el.animate([{ fillOpacity: 0 }, { fillOpacity: 1 }], { duration: 220, delay: t + dur * 0.7, fill: "forwards" });
        }
      }
      t += dur * 0.85;
    }
  }
}

/** Attribute on the element or the nearest ancestor that sets it (SVG inheritance, attributes only). */
function inherited(el: Element, name: string): string | null {
  for (let e: Element | null = el; e && e.tagName !== "svg"; e = e.parentElement) {
    const v = e.getAttribute(name);
    if (v != null) return v;
  }
  return null;
}

/** Redraw the model's clean shapes with rough.js, so the picture looks hand-sketched (Excalidraw's look). Text is left as is. */
function roughen(svg: SVGSVGElement) {
  const rc = rough.svg(svg);
  const num = (el: Element, a: string) => Number(el.getAttribute(a)) || 0;
  const points = (el: Element): [number, number][] => {
    const n = (el.getAttribute("points") ?? "").trim().split(/[\s,]+/).map(Number);
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i], n[i + 1]]);
    return out;
  };
  let seed = 1;
  for (const el of Array.from(svg.querySelectorAll("rect,circle,ellipse,line,polyline,polygon,path"))) {
    const fillAttr = inherited(el, "fill");
    const fill = fillAttr && fillAttr !== "none" ? fillAttr : undefined;
    const stroke = inherited(el, "stroke") ?? "#242428";
    const dash = inherited(el, "stroke-dasharray");
    const o = {
      seed: seed++,
      stroke,
      strokeWidth: Number(inherited(el, "stroke-width")) || 1.8,
      roughness: 1.1,
      bowing: 0.8,
      fill,
      fillStyle: "solid",
      strokeLineDash: dash && dash !== "none" ? dash.split(/[\s,]+/).map(Number) : undefined,
    };
    let g: SVGGElement | null = null;
    try {
      switch (el.tagName) {
        case "rect":
          g = rc.rectangle(num(el, "x"), num(el, "y"), num(el, "width"), num(el, "height"), o);
          break;
        case "circle":
          g = rc.circle(num(el, "cx"), num(el, "cy"), num(el, "r") * 2, o);
          break;
        case "ellipse":
          g = rc.ellipse(num(el, "cx"), num(el, "cy"), num(el, "rx") * 2, num(el, "ry") * 2, o);
          break;
        case "line":
          g = rc.line(num(el, "x1"), num(el, "y1"), num(el, "x2"), num(el, "y2"), o);
          break;
        case "polyline":
          g = rc.linearPath(points(el), o);
          break;
        case "polygon":
          g = rc.polygon(points(el), o);
          break;
        case "path": {
          const d = el.getAttribute("d");
          if (d) g = rc.path(d, o);
          break;
        }
      }
    } catch {
      g = null;
    }
    if (!g) continue;
    const t = el.getAttribute("transform");
    if (t) g.setAttribute("transform", t);
    if (fill) for (const p of Array.from(g.querySelectorAll("path"))) if (p.getAttribute("stroke") === "none") p.setAttribute("data-fill", "1");
    el.replaceWith(g);
  }
}
