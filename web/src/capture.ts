import type { ImagePart } from "./protocol";

export type Rect = { x: number; y: number; w: number; h: number };

/** Claude downsizes anything bigger than this anyway; sending more is just latency. */
const MAX_EDGE = 1568;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("截图解码失败"));
    img.src = src;
  });
}

function fit(src: HTMLCanvasElement, maxEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
  if (scale === 1) return src;
  const out = document.createElement("canvas");
  out.width = Math.round(src.width * scale);
  out.height = Math.round(src.height * scale);
  const ctx = out.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

function encode(c: HTMLCanvasElement, quality: number): ImagePart {
  const url = c.toDataURL("image/jpeg", quality);
  return { mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1), width: c.width, height: c.height };
}

/**
 * Samplers over the clean screenshot (1/4 res):
 *   lumAt: average luminance (0..1) around a CSS-px point; picks each mark's ink (light or dark) for the screen under it
 *   busyIn: how much is going on in a rect (0 = blank margin, 1 = dense text/images); the note prefers blank space
 */
export function samplers(shot: HTMLImageElement) {
  const k = 4; // sample at 1/4 of CSS px
  const w = Math.max(1, Math.round(window.innerWidth / k)), h = Math.max(1, Math.round(window.innerHeight / k));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(shot, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  const busyIn = (r: Rect) => {
    const x0 = Math.max(1, Math.floor(r.x / k)), y0 = Math.max(1, Math.floor(r.y / k));
    const x1 = Math.min(w - 1, Math.ceil((r.x + r.w) / k)), y1 = Math.min(h - 1, Math.ceil((r.y + r.h) / k));
    let edge = 0, n = 0;
    for (let j = y0; j < y1; j += 2)
      for (let i = x0; i < x1; i += 2) {
        const o = j * w + i;
        edge += Math.abs(L[o] - L[o - 1]) + Math.abs(L[o] - L[o - w]);
        n++;
      }
    return n ? Math.min(1, edge / n / 0.12) : 0;
  };
  const lumAt = (x: number, y: number) => {
    const cx = Math.round(x / k), cy = Math.round(y / k), r = 6;
    let sum = 0, n = 0;
    for (let j = Math.max(0, cy - r); j <= Math.min(h - 1, cy + r); j++)
      for (let i = Math.max(0, cx - r); i <= Math.min(w - 1, cx + r); i++) {
        const o = (j * w + i) * 4;
        sum += (0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]) / 255;
        n++;
      }
    return n ? sum / n : 1;
  };
  return { lumAt, busyIn };
}

/** A screenshot prepared for the model (downscaled), plus samplers over it for placing drawings. */
export type Shot = {
  images: ImagePart[];
  imageW: number;
  imageH: number;
  lumAt: (x: number, y: number) => number;
  busyIn: (r: Rect) => number;
};

export async function buildImages(shotUrl: string): Promise<Shot> {
  const shot = await loadImage(shotUrl);
  const full = document.createElement("canvas");
  full.width = shot.naturalWidth;
  full.height = shot.naturalHeight;
  full.getContext("2d")!.drawImage(shot, 0, 0);
  const { lumAt, busyIn } = samplers(shot);
  const images = [encode(fit(full, MAX_EDGE), 0.85)];
  return { images, imageW: images[0].width!, imageH: images[0].height!, lumAt, busyIn };
}
