import rough from "roughjs";
import { baseline, HIGHLIGHT_ALPHA, roughShapes, smooth } from "./render";
import { strokeWidth, type Bounds, type Shape } from "./scene";

/**
 * Shapes to a PNG, drawn on a canvas with the same strokes as the screen (the rough.js drawables are shared and
 * seeded). Text uses the page's own loaded hand font, so it looks the same too.
 */

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't read a picture"));
    img.src = src;
  });

export type ExportOptions = {
  /** The part of the world to export. */
  box: Bounds;
  /** Pixels per world unit (devicePixelRatio for a sharp picture); capped so the canvas stays drawable. */
  scale: number;
  /** A flat colour behind everything. */
  background?: string;
  /** A picture stretched over the whole box first (the screenshot, when exporting the screen layer). */
  under?: string;
  /** A white halo around text, as on the screen layer. */
  halo?: boolean;
  /** CSS font-family for text. */
  font: string;
};

export async function renderPNG(shapes: readonly Shape[], assets: ReadonlyMap<string, string>, o: ExportOptions): Promise<string> {
  const { box } = o;
  const scale = Math.min(o.scale, 16_000 / Math.max(1, box.w, box.h), Math.sqrt(60e6 / Math.max(1, box.w * box.h)));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(box.w * scale));
  c.height = Math.max(1, Math.round(box.h * scale));
  const ctx = c.getContext("2d")!;
  if (o.background) {
    ctx.fillStyle = o.background;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  if (o.under) ctx.drawImage(await loadImage(o.under), 0, 0, c.width, c.height);
  const rc = rough.canvas(c);
  for (const s of shapes) {
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, (s.x - box.x) * scale, (s.y - box.y) * scale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    switch (s.type) {
      case "pen":
        ctx.strokeStyle = s.color;
        ctx.lineWidth = strokeWidth(s) + 0.6;
        ctx.stroke(new Path2D(smooth(s.points)));
        break;
      case "highlighter":
        ctx.save();
        ctx.globalAlpha = HIGHLIGHT_ALPHA;
        if (o.background) ctx.globalCompositeOperation = "multiply";
        ctx.strokeStyle = s.color;
        ctx.lineWidth = strokeWidth(s);
        ctx.stroke(new Path2D(smooth(s.points)));
        ctx.restore();
        break;
      case "text": {
        const font = `${s.size}px ${o.font}`;
        await document.fonts.load(font, s.text).catch(() => {});
        ctx.font = font;
        s.text.split("\n").forEach((line, i) => {
          const y = baseline(s.size, i);
          if (o.halo) {
            ctx.strokeStyle = "rgb(255 255 255 / 0.9)";
            ctx.lineWidth = 5;
            ctx.strokeText(line, 0, y);
          }
          ctx.fillStyle = s.color;
          ctx.fillText(line, 0, y);
        });
        break;
      }
      case "image": {
        const src = assets.get(s.asset);
        if (src) ctx.drawImage(await loadImage(src), 0, 0, s.w, s.h);
        break;
      }
      default:
        for (const d of roughShapes(s)) rc.draw(d);
    }
    ctx.restore();
  }
  return c.toDataURL("image/png");
}
