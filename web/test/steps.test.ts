import { describe, expect, test } from "bun:test";
import { gridAround, gridIn, judge, lumDiff, type StepSpec } from "../src/steps";

// overlay px = 2 × screenshot px
const step = (over: Partial<StepSpec> = {}): StepSpec => ({ n: 3, action: "click", rect: { x: 100, y: 100, w: 80, h: 30 }, to: null, sx: 2, sy: 2, ...over });

describe("judge", () => {
  test("a click on the target (with some slack) is a hit", () => {
    expect(judge({ kind: "click", x: 140, y: 115 }, step()).hit).toBe(true);
    expect(judge({ kind: "click", x: 190, y: 115 }, step()).hit).toBe(true); // 10px outside, within 14
    const miss = judge({ kind: "click", x: 400, y: 300 }, step());
    expect(miss.hit).toBe(false);
    expect(miss.result).toContain("at (200,150) in screenshot pixels; the target was at (70,58)");
  });

  test("a double-click step needs two clicks", () => {
    const once = judge({ kind: "click", x: 140, y: 115, count: 1 }, step({ action: "double_click" }));
    expect(once.hit).toBe(false);
    expect(once.result).toContain("only once");
    expect(judge({ kind: "click", x: 140, y: 115, count: 2 }, step({ action: "double_click" })).hit).toBe(true);
  });

  test("a drag must start on the target and end on the drop spot", () => {
    const s = step({ action: "drag", to: { x: 600, y: 600, w: 60, h: 60 } });
    expect(judge({ kind: "drag", from: { x: 120, y: 110 }, to: { x: 630, y: 630 } }, s).hit).toBe(true);
    const wrongDrop = judge({ kind: "drag", from: { x: 120, y: 110 }, to: { x: 900, y: 900 } }, s);
    expect(wrongDrop.hit).toBe(false);
    expect(wrongDrop.result).toContain("dropped it somewhere else");
    expect(judge({ kind: "drag", from: { x: 120, y: 110 }, to: { x: 630, y: 630 } }, step()).hit).toBe(false); // not a drag step
  });

  test("keys and Return", () => {
    expect(judge({ kind: "keys", keys: "⌘N" }, step({ action: "key", rect: null })).hit).toBe(true);
    expect(judge({ kind: "keys", keys: "⌘N" }, step()).hit).toBe(false);
    expect(judge({ kind: "return" }, step({ action: "type" })).hit).toBe(true);
  });

  test("right-click", () => {
    expect(judge({ kind: "rightclick", x: 140, y: 115 }, step({ action: "right_click" })).result).toContain("context menu");
    expect(judge({ kind: "rightclick", x: 900, y: 900 }, step({ action: "right_click" })).hit).toBe(false);
  });
});

describe("lumDiff", () => {
  const flat = (v: number) => ({ lumAt: () => v });
  test("same screen, changed screen, no earlier screenshot", () => {
    const pts = gridIn({ x: 0, y: 0, w: 100, h: 100 });
    expect(pts).toHaveLength(9);
    expect(lumDiff(flat(0.5), flat(0.5), pts)).toBe(0);
    expect(lumDiff(flat(0.2), flat(0.7), pts)).toBeCloseTo(0.5);
    expect(lumDiff(null, flat(0.3), gridAround({ x: 50, y: 50 }))).toBeCloseTo(0.3);
  });
});
