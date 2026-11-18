import DOMPurify from "dompurify";
import { marked } from "marked";
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Rect } from "./capture";
import type { Insets } from "./protocol";
import { parseDraws } from "./sketch";

export type Turn = {
  id: string;
  question: string;
  answer: string;
  status: "capturing" | "waiting" | "streaming" | "done" | "error";
  error?: string;
  permission?: boolean;
  /** Asked by voice: show what was heard, so a mishearing is obvious. */
  spoken?: boolean;
  /** What Claude's hands are doing right now (looking, scrolling, drawing). */
  activity?: string;
};

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

/** First line = the takeaway, set in handwriting (the model is asked to lead with it). */
function splitHeadline(text: string): { head: string; body: string } {
  const nl = text.indexOf("\n");
  const first = (nl < 0 ? text : text.slice(0, nl)).trim();
  if (!first || first.length > 48 || /^[#>*\-`|]|^\d+\./.test(first)) return { head: "", body: text };
  return { head: first.replace(/\*\*/g, ""), body: nl < 0 ? "" : text.slice(nl + 1).trim() };
}

function Answer({ raw }: { raw: string }) {
  const { head, body } = splitHeadline(parseDraws(raw).text);
  return (
    <>
      {head && <div className="headline">{head}</div>}
      {body && <Markdown text={body} />}
    </>
  );
}

function Markdown({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true }) as string), [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

const X = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
    <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
const Up = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <path d="M6 10V2.5M2.5 5.5L6 2l3.5 3.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Stop = () => (
  <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
    <rect width="8" height="8" rx="1.5" fill="currentColor" />
  </svg>
);

// Placement: DESIGN.md §3 "Placement".
const ASK_W = 320;
const NOTE_W = 360;
const GAP = 12;
const PLAN_H = 200;
const PEN_PILL_SPACE = 40;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

type Side = "right" | "left" | "below" | "above" | "inside";
type Spot = { side: Side; left: number; top: number; maxHeight: number };

/**
 * Next to the mark if that's free; otherwise wherever covers the least of what matters:
 * the mark itself, the user's other strokes, Claude's marks and tags. Ties go to the closest spot.
 */
function place(a: Rect, safe: Insets, width: number, height: number, obstacles: Rect[], busyIn?: (r: Rect) => number): Spot {
  const minX = safe.left + GAP;
  const maxX = window.innerWidth - safe.right - GAP;
  const minY = safe.top + GAP + PEN_PILL_SPACE;
  const maxY = window.innerHeight - safe.bottom - GAP;
  const cap = Math.min(window.innerHeight * 0.46, maxY - minY);
  const h = Math.min(height || PLAN_H, cap);
  const fit = (side: Side, left: number, top: number): Spot => {
    const l = clamp(left, minX, maxX - width);
    const t = clamp(top, minY, maxY - h);
    return { side, left: l, top: t, maxHeight: Math.min(cap, maxY - t) };
  };
  const cands = [
    fit("right", a.x + a.w + GAP, a.y),
    fit("left", a.x - GAP - width, a.y),
    fit("below", a.x + a.w / 2 - width / 2, a.y + a.h + GAP),
    fit("above", a.x + a.w / 2 - width / 2, a.y - GAP - h),
    fit("inside", maxX - width, minY),
    fit("inside", maxX - width, maxY - h),
    fit("inside", minX, minY),
    fit("inside", minX, maxY - h),
    fit("inside", maxX - width, (minY + maxY) / 2 - h / 2),
  ];
  const mark = { x: a.x - 6, y: a.y - 6, w: a.w + 12, h: a.h + 12 };
  let best = cands[0];
  let bestScore = Infinity;
  for (const c of cands) {
    const r = { x: c.left, y: c.top, w: width, h };
    let score = overlap(r, mark) * 4;
    for (const o of obstacles) score += overlap(r, o) * 2;
    score += Math.hypot(c.left + width / 2 - (a.x + a.w / 2), c.top + h / 2 - (a.y + a.h / 2)) * 30;
    // Prefer blank margins over dense content (a fully busy spot costs about as much as moving 1300px away).
    if (busyIn) score += busyIn(r) * 40_000;
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

type Props = {
  turns: Turn[];
  anchor: Rect;
  insets: Insets;
  /** Claude's marks/tags and the user's strokes: the note keeps off them. */
  obstacles: Rect[];
  /** Screen luminance (0..1) at a point, from the last screenshot: light paper on light screens. */
  lumAt?: (x: number, y: number) => number;
  /** How dense the screen is in a rect (0..1): the note prefers blank space. */
  busyIn?: (r: Rect) => number;
  text: string;
  busy: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onText: (t: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onDismiss: () => void;
  onWantKeyboard: () => void;
  onOpenSettings: () => void;
  /** Dragging needs the whole overlay to take the mouse. */
  onDrag: (active: boolean) => void;
  onMoved: () => void;
};

/** The ask pill, which becomes the note once there's an answer (same element). */
export const Card = forwardRef<HTMLDivElement, Props>(function Card(p, ref) {
  const scroller = useRef<HTMLDivElement>(null);
  const local = useRef<HTMLDivElement | null>(null);
  const composing = p.turns.length === 0;
  const width = composing ? ASK_W : NOTE_W;
  const [height, setHeight] = useState(0);
  const [manual, setManual] = useState<{ left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (composing) setManual(null); // a new question gets placed fresh
  }, [composing]);

  useLayoutEffect(() => {
    const el = local.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight((h) => (Math.abs(h - el.offsetHeight) > 8 ? el.offsetHeight : h)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const auto = place(p.anchor, p.insets, width, height, p.obstacles, p.busyIn);
  const pos = manual ? { ...auto, ...manual, side: auto.side } : auto;
  const tone = p.lumAt ? (p.lumAt(pos.left + width / 2, pos.top + Math.min(height || PLAN_H, 300) / 2) < 0.5 ? "dark" : "light") : undefined;

  useLayoutEffect(() => {
    p.onMoved();
  }, [pos.left, pos.top, height]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, left: pos.left, top: pos.top };
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    p.onDrag(true);
    const move = (ev: PointerEvent) => setManual({ left: start.left + ev.clientX - start.x, top: start.top + ev.clientY - start.y });
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDragging(false);
      p.onDrag(false);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [p.turns]);

  return (
    <div
      ref={(el) => {
        local.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      className={`paper ${composing ? "ask" : "note"} ${dragging ? "dragging" : ""}`}
      data-side={pos.side}
      data-tone={tone}
      style={{ left: pos.left, top: pos.top, width, maxHeight: pos.maxHeight }}
    >
      {!composing && (
        <>
          <div className="grip" onPointerDown={startDrag} title="拖动" />
          <button className="close" onClick={p.onDismiss} title="清除" aria-label="清除">
            <X />
          </button>
          <div className="note-body" ref={scroller}>
            {p.turns.map((t, i) => (
              <div className="turn" key={t.id}>
                {(i > 0 || t.spoken) && <div className={`q ${t.spoken ? "spoken" : ""}`}>{t.question}</div>}
                {t.answer && <Answer raw={t.answer} />}
                {t.activity && t.answer && t.status === "streaming" && <div className="thinking activity">{t.activity}</div>}
                {!t.answer && (t.status === "capturing" || t.status === "waiting") && (
                  <div className="thinking">{t.status === "capturing" ? "看一眼…" : "想想…"}</div>
                )}
                {t.status === "error" && (
                  <div className="err">
                    {t.error}
                    {t.permission && (
                      <button className="link" onClick={p.onOpenSettings}>
                        打开设置
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          p.onSubmit();
        }}
      >
        <textarea
          ref={p.inputRef}
          value={p.text}
          rows={1}
          placeholder={composing ? "问点什么…" : "追问…"}
          onPointerDown={p.onWantKeyboard}
          onChange={(e) => p.onText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              p.onSubmit();
            } else if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              p.onDismiss();
            }
          }}
        />
        {p.busy ? (
          <button type="button" className="send" onClick={p.onStop} title="停止" aria-label="停止">
            <Stop />
          </button>
        ) : p.text.trim() ? (
          <button type="submit" className="send" title="提问" aria-label="提问">
            <Up />
          </button>
        ) : (
          <kbd>↵</kbd>
        )}
        {composing && (
          <button type="button" className="close" onClick={p.onDismiss} title="清除" aria-label="清除">
            <X />
          </button>
        )}
      </form>
    </div>
  );
});
