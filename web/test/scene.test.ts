import { describe, expect, test } from "bun:test";
import { freehandPath } from "../src/sketch/render";
import {
  bounds,
  CLIP_MARK,
  fitCamera,
  History,
  hitTest,
  parseClip,
  resizeBounds,
  serialize,
  type Shape,
  strokeWidth,
  toScreen,
  toWorld,
  topHit,
  transform,
  translate,
  zoomAt,
} from "../src/sketch/scene";

const rect: Shape = { id: "r", type: "rect", x: 100, y: 100, w: 200, h: 100, color: "#e03131", seed: 1 };
const pen: Shape = { id: "p", type: "pen", x: 10, y: 10, points: [[0, 0], [50, 0], [50, 50]], color: "#1971c2", seed: 2 };
const arrow: Shape = { id: "a", type: "arrow", x: 0, y: 0, points: [[0, 0], [100, 100]], color: "#1971c2", seed: 3 };
const text: Shape = { id: "t", type: "text", x: 0, y: 0, text: "hi", size: 30, w: 40, h: 37.5, color: "#1e1e22", seed: 0 };

describe("geometry", () => {
  test("bounds of strokes include the origin offset", () => {
    expect(bounds(pen)).toEqual({ x: 10, y: 10, w: 50, h: 50 });
    expect(bounds(rect)).toEqual({ x: 100, y: 100, w: 200, h: 100 });
  });

  test("a hollow rectangle is hit on its edge, not inside, unless it's selected or filled", () => {
    expect(hitTest(rect, [101, 150], 4)).toBe(true);
    expect(hitTest(rect, [200, 150], 4)).toBe(false);
    expect(hitTest(rect, [200, 150], 4, true)).toBe(true);
    expect(hitTest({ ...rect, fill: true }, [200, 150], 4)).toBe(true);
    expect(hitTest(rect, [50, 50], 4)).toBe(false);
  });

  test("highlighter uses its wider stroke for hit testing and scales with transform", () => {
    const hi: Shape = { id: "h", type: "highlighter", x: 0, y: 0, points: [[0, 0], [100, 0]], color: "#eab308", seed: 4, width: 20 };
    expect(strokeWidth(hi)).toBe(20);
    expect(hitTest(hi, [50, 9], 1)).toBe(true);
    expect(hitTest(hi, [50, 20], 1)).toBe(false);
    const scaled = transform(hi, { x: 0, y: 0, w: 100, h: 10 }, { x: 0, y: 0, w: 200, h: 10 });
    expect(bounds(scaled)).toEqual({ x: 0, y: 0, w: 200, h: 0 });
  });

  test("strokes are hit near their segments", () => {
    expect(hitTest(pen, [35, 11], 4)).toBe(true);
    expect(hitTest(pen, [30, 40], 4)).toBe(false);
    expect(hitTest(arrow, [50, 50], 4)).toBe(true);
    expect(hitTest(arrow, [80, 20], 4)).toBe(false);
  });

  test("the topmost shape wins", () => {
    const over: Shape = { ...rect, id: "r2" };
    expect(topHit([rect, over], [101, 150], 4)?.id).toBe("r2");
  });

  test("moving keeps the geometry by reference (the renderer only rewrites the transform)", () => {
    const moved = translate(pen, 5, 5);
    expect(moved.x).toBe(15);
    expect((moved as typeof pen & { points: unknown }).points).toBe((pen as { points: unknown }).points);
  });

  test("resizing a selection maps every shape into the new box; text keeps its proportions", () => {
    const from = bounds(rect);
    const to = { x: 100, y: 100, w: 400, h: 200 };
    expect(transform(rect, from, to)).toMatchObject({ x: 100, y: 100, w: 400, h: 200 });
    const t2 = transform(text, { x: 0, y: 0, w: 40, h: 37.5 }, { x: 0, y: 0, w: 80, h: 75 });
    expect(t2).toMatchObject({ size: 60, w: 80, h: 75 });
  });

  test("handles: free, locked corner, locked edge, no flipping", () => {
    const b = { x: 0, y: 0, w: 100, h: 50 };
    expect(resizeBounds(b, "se", [200, 60], false)).toEqual({ x: 0, y: 0, w: 200, h: 60 });
    expect(resizeBounds(b, "se", [200, 60], true)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    expect(resizeBounds(b, "nw", [-100, 0], true)).toEqual({ x: -100, y: -50, w: 200, h: 100 });
    expect(resizeBounds(b, "e", [200, 999], true)).toEqual({ x: 0, y: -25, w: 200, h: 100 });
    expect(resizeBounds(b, "e", [-50, 0], false).w).toBeGreaterThan(0);
  });
});

describe("camera", () => {
  test("world <-> screen round trip", () => {
    const c = { x: 40, y: -20, z: 2 };
    expect(toWorld(c, toScreen(c, [12, 34]))).toEqual([12, 34]);
  });

  test("zooming keeps the point under the cursor still", () => {
    const c = { x: 40, y: -20, z: 1 };
    const p: [number, number] = [300, 200];
    const before = toWorld(c, p);
    const after = toWorld(zoomAt(c, p, 3), p);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
    expect(zoomAt(c, p, 1000).z).toBe(8);
  });

  test("fit centres the box", () => {
    const c = fitCamera({ x: 0, y: 0, w: 1000, h: 500 }, 1000, 1000, 0, 4);
    expect(c.z).toBe(1);
    expect(toScreen(c, [500, 250])).toEqual([500, 500]);
  });
});

describe("history", () => {
  test("undo, redo, canUndo/canRedo, and a new change drops the redo", () => {
    const h = new History<number>();
    expect(h.canUndo).toBe(false);
    expect(h.canRedo).toBe(false);
    h.push(1);
    h.push(2);
    expect(h.canUndo).toBe(true);
    expect(h.undo(3)).toBe(2);
    expect(h.canRedo).toBe(true);
    expect(h.redo(2)).toBe(3);
    expect(h.undo(3)).toBe(2);
    h.push(2);
    expect(h.canRedo).toBe(false);
    expect(h.redo(5)).toBeUndefined();
  });

  test("freehandPath produces closed tapered outline for strokes and dot for single point", () => {
    expect(freehandPath([], 3.2)).toBe("");
    expect(freehandPath([[10, 20]], 3.2)).toContain("a");
    const d = freehandPath([[0, 0], [10, 4], [25, 12], [45, 18]], 3.2);
    expect(d.startsWith("M")).toBe(true);
    expect(d.endsWith("Z")).toBe(true);
  });
});

describe("clipboard", () => {
  test("round trip, pictures, highlighter, width and fill included", () => {
    const img: Shape = { id: "i", type: "image", x: 0, y: 0, w: 10, h: 10, asset: "A", color: "", seed: 0 };
    const hi: Shape = { id: "h", type: "highlighter", x: 5, y: 5, points: [[0, 0], [30, 0]], color: "#eab308", seed: 2, width: 18 };
    const filled: Shape = { ...rect, id: "rf", width: 5.6, fill: true };
    const assets = new Map([["A", "data:image/png;base64,AAAA"]]);
    const back = parseClip(serialize([filled, hi, img], assets));
    expect(back?.shapes).toHaveLength(3);
    expect(back?.shapes[0]).toMatchObject({ type: "rect", width: 5.6, fill: true });
    expect(back?.shapes[1]).toMatchObject({ type: "highlighter", width: 18 });
    expect(back?.assets.get("A")).toBe("data:image/png;base64,AAAA");
  });

  test("untrusted text: junk is dropped, fields are rebuilt, width is clamped", () => {
    expect(parseClip("hello")).toBeNull();
    expect(parseClip(CLIP_MARK + "{nope")).toBeNull();
    const evil = CLIP_MARK + JSON.stringify({
      shapes: [
        { type: "rect", x: "1", y: 2, w: 3, h: 4, width: 999, fill: "yes", color: "red;background:url(x)", onload: "alert(1)" },
        { type: "image", asset: "B", w: 1, h: 1 },
        { type: "script" },
      ],
      assets: { B: "javascript:alert(1)" },
    });
    const out = parseClip(evil)!;
    expect(out.shapes).toHaveLength(1);
    expect(out.shapes[0]).toMatchObject({ type: "rect", x: 0, width: 64, color: "#1e1e22" });
    expect("fill" in out.shapes[0]).toBe(false);
    expect("onload" in out.shapes[0]).toBe(false);
  });
});
