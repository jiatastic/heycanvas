import type { Rect, Shot } from "./capture";
import { inRect, type Pt } from "./cua";

/**
 * A guide_step on screen and what the learner did about it: did they do the step (a hit, gets a tick), and what to
 * tell the tutor. Pure, so it's tested (web/test/steps.test.ts).
 */

/** What a step asks the learner to do (guide_step's action). */
export type StepAction = "click" | "double_click" | "right_click" | "type" | "drag" | "key";
export const STEP_ACTIONS: StepAction[] = ["click", "double_click", "right_click", "type", "drag", "key"];

/** What the learner did while a step was on screen. */
export type Outcome =
  | { kind: "click"; x: number; y: number; count?: number }
  | { kind: "rightclick"; x: number; y: number }
  | { kind: "drag"; from: Pt; to: Pt }
  | { kind: "keys"; keys: string }
  | { kind: "scroll" }
  | { kind: "return" | "timeout" | "cancel" | "doit" | "skip" }
  | { kind: "question"; text: string };

export type StepSpec = {
  /** The step's number as shown on screen. */
  n: number;
  action: StepAction;
  /** Where the target is (overlay px), and for a drag where to drop it. */
  rect: Rect | null;
  to: Rect | null;
  /** Overlay px per screenshot px: the tutor thinks in screenshot pixels. */
  sx: number;
  sy: number;
};

/** The learner acted on the screen (a click, a drag, keys…): did that do the step, and the tutor's report. */
export function judge(o: Outcome, s: StepSpec): { hit: boolean; result: string } {
  const { n, action, rect, to } = s;
  const img = (p: Pt) => `(${Math.round(p.x / s.sx)},${Math.round(p.y / s.sy)})`;
  const onTarget = (p: Pt) => !!rect && inRect(rect, p, 14);
  const where = rect ? `; the target was at ${img({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 })}` : "";
  switch (o.kind) {
    case "return":
      return { hit: true, result: `The learner pressed Return (step ${n}).` };
    case "click": {
      const count = o.count ?? 1;
      const what = count >= 2 ? "double-clicked" : "clicked";
      return {
        hit: onTarget(o) && (action !== "double_click" || count >= 2),
        result: onTarget(o)
          ? `The learner ${what} the target (step ${n})${action === "double_click" && count < 2 ? ", but only once: a double-click was needed" : ""}.`
          : `The learner ${what} somewhere else, at ${img(o)} in screenshot pixels${where}. Look at what happened, then gently point them to the right place.`,
      };
    }
    case "rightclick": {
      const hit = onTarget(o);
      return {
        hit,
        result: hit ? `The learner right-clicked the target (step ${n}); a context menu is probably open.` : `The learner right-clicked at ${img(o)}${where}. Look at what opened.`,
      };
    }
    case "drag": {
      const fromOk = onTarget(o.from);
      const toOk = !!to && inRect(to, o.to, 24);
      const hit = action === "drag" && fromOk && toOk;
      const how = action === "drag" ? (hit ? " — from the target to the drop spot, as asked" : fromOk ? ", but dropped it somewhere else" : ", but didn't start on the target") : "";
      return { hit, result: `The learner dragged from ${img(o.from)} to ${img(o.to)}${how}. Check the screenshot whether that did the step.` };
    }
    case "keys":
      return { hit: action === "key" || action === "type", result: `The learner pressed ${o.keys} (step ${n}). Check the screenshot whether that did the step.` };
    default:
      return { hit: false, result: `The learner scrolled and the target moved (step ${n}). Point at it again where it is now.` };
  }
}

/** How different two screenshots look at some points (0 = same, 1 = black vs white): the screen moved under us. */
export function lumDiff(before: Pick<Shot, "lumAt"> | null | undefined, now: Pick<Shot, "lumAt">, points: Pt[]): number {
  if (!points.length) return 0;
  let diff = 0;
  for (const p of points) diff += Math.abs((before?.lumAt(p.x, p.y) ?? 0) - now.lumAt(p.x, p.y));
  return diff / points.length;
}

/** A 3×3 grid of points: across a rect (fractions of it), or around a point (± d px). */
export const gridIn = (r: Rect): Pt[] => [0.2, 0.5, 0.8].flatMap((fy) => [0.2, 0.5, 0.8].map((fx) => ({ x: r.x + r.w * fx, y: r.y + r.h * fy })));
export const gridAround = (p: Pt, d = 36): Pt[] => [-d, 0, d].flatMap((dy) => [-d, 0, d].map((dx) => ({ x: p.x + dx, y: p.y + dy })));
