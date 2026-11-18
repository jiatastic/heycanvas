import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge, CaptureError, newId } from "./bridge";
import { Board, type El } from "./board";
import { buildImages, samplers, type Rect, type Shot } from "./capture";
import { Card, type Turn } from "./Card";
import { Ink } from "./ink";
import { Diagram } from "./diagram";
import { Guide } from "./guide";
import { parseDraws } from "./sketch";
import type { CoreToShell, Insets, ScreenContext } from "./protocol";

/**
 * idle     overlay invisible, every click goes to the apps underneath
 * holding  ⌃⌥ is down: the overlay takes the mouse, drag = draw
 * card     ⌃⌥ released: question / answer card next to the marks; only the card takes clicks
 *
 * pen mode (tap ⌃⌥, or the menu bar): drawing without holding. The overlay keeps the mouse
 * until you tap ⌃⌥ again — then marks and cards stay on screen but clicks reach your apps.
 * Esc (while drawing) or the card's × clears everything.
 */
type Phase = "idle" | "holding" | "card";

const NO_INSETS: Insets = { top: 0, bottom: 0, left: 0, right: 0 };
const DEFAULT_QUESTION = "这是什么？解释一下我标出来的内容。";
/** Holding ⌃⌥ this long without drawing = ask about the whole screen. Shorter = a tap (toggle pen). */
const LONG_HOLD_MS = 400;

/** What to read out loud: no draw tags, no code, no Markdown punctuation, no ①② (they're for the eyes). */
function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/[①②③④⑤⑥⑦⑧⑨]/g, "")
    .replace(/[ \t]+/g, " ");
}
/** Index just past the last complete sentence in s, at or after `from`. */
function sentenceEnd(s: string, from: number): number {
  let end = -1;
  const re = /[。！？!?；;\n]|\.(\s|$)/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) end = m.index + m[0].length;
  return end;
}

/** First-use tip next to the cursor dot (DESIGN.md: teach once, then get quiet). */
const TIP_KEY = "canvas.tips";
const TIP_USES = 3;
const tipsSeen = () => {
  try {
    return Number(localStorage.getItem(TIP_KEY)) || 0;
  } catch {
    return TIP_USES;
  }
};
const countTip = () => {
  try {
    localStorage.setItem(TIP_KEY, String(tipsSeen() + 1));
  } catch {}
};

type ScreenMsg = {
  context?: ScreenContext;
  insets?: Insets;
  cursor: { x: number; y: number };
  /** This display's top-left in global coordinates (Cua element frames are global). */
  origin?: { x: number; y: number };
};

/** An element found by find_ui: Cua token + where it is on this display (CSS px). */
type UIElement = { token: string; pid: number; windowId: number; role: string; label: string; rect: Rect };

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const ink = useRef<Ink | null>(null);
  const guideLayer = useRef<HTMLDivElement>(null);
  /** Claude's pointer layer (was the hand-drawn Sketch; same API). */
  const sketch = useRef<Guide | null>(null);
  const diagramLayer = useRef<HTMLDivElement>(null);
  const board = useRef<Board | null>(null);
  const boardLayer = useRef<HTMLDivElement>(null);
  const diagram = useRef<Diagram | null>(null);
  /** Teaching mode: the step waiting for the user, and where its target is. */
  const guideWait = useRef<((o: { kind: "click"; x: number; y: number } | { kind: "return" | "timeout" | "cancel" }) => void) | null>(null);
  const [guideRect, setGuideRect] = useState<Rect | null>(null);
  const [diagramRect, setDiagramRect] = useState<Rect | null>(null);
  /** Latest screenshot's geometry, for mapping Claude's coordinates. */
  const shotRef = useRef<Shot | null>(null);
  /** Raw streamed text per turn, and how many of its marks are already drawn. */
  const raw = useRef(new Map<string, { text: string; drawn: number }>());
  const insetsRef = useRef<Insets>({ top: 0, bottom: 0, left: 0, right: 0 });
  const originRef = useRef({ x: 0, y: 0 });
  /** Ids handed to the model by the last find_ui ("e1"…). */
  const elements = useRef(new Map<string, UIElement>());
  const session = useRef<string | null>(null);
  const drawing = useRef(false);
  const before = useRef<Phase>("idle");
  /** A finished card is on screen and a new hold began: replace it once the user commits to a new question. */
  const replacePending = useRef(false);
  const cursor = useRef({ x: 0, y: 0 });
  const fadeToken = useRef(0);

  const [phase, setPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const go = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  const [pen, setPen] = useState(false);
  const penRef = useRef(false);
  const setPenMode = (on: boolean) => {
    penRef.current = on;
    setPen(on);
  };

  const [turns, setTurns] = useState<Turn[]>([]);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [context, setContext] = useState<ScreenContext>({});
  /** Latest context for code running in event callbacks (state there can be a render behind). */
  const contextRef = useRef<ScreenContext>({});
  const [insets, setInsets] = useState<Insets>(NO_INSETS);
  const [text, setText] = useState("");
  const [tip, setTip] = useState(false);
  /** Live transcript while holding ⌃⌥. */
  const [heard, setHeard] = useState("");
  /** Voice mode: always listening (tap ⌃⌥). */
  const [voiceMode, setVoiceModeState] = useState(false);
  const voiceRef = useRef(false);
  const [speaking, setSpeaking] = useState(false);
  const pillRef = useRef<HTMLButtonElement>(null);
  /** How much of each turn's (speakable) answer has been sent to the speaker. */
  const spoken = useRef(new Map<string, number>());
  /** Claude's marks and tags on screen; the note keeps off them. */
  const [claudeMarks, setClaudeMarks] = useState<Rect[]>([]);
  const reportRects = useRef<() => void>(() => {});
  /** An action Claude wants to take, waiting for the user's yes (click / type). */
  const [ask, setAsk] = useState<null | { kind: "click" | "type"; x: number; y: number; label: string; resolve: (ok: boolean) => void }>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  const askEl = useRef<HTMLDivElement>(null);
  /** "全部允许": approve the rest of this answer's actions. */
  const trustTurn = useRef<string | null>(null);
  const dragging = useRef(false);

  const busy = turns.some((t) => t.status !== "done" && t.status !== "error");
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    bridge.post({ type: "busy", on: busy });
  }, [busy]);

  const patchTurn = (id: string, fn: (t: Turn) => Partial<Turn>) =>
    setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...fn(t) } : t)));

  // ---------- session (one Claude Code process per conversation) ----------

  const openSession = () => {
    if (session.current) return session.current;
    const id = newId();
    session.current = id;
    bridge.post({ type: "core", payload: { type: "session.open", sessionId: id } });
    return id;
  };

  const endSession = () => {
    const id = session.current;
    session.current = null;
    if (id) bridge.post({ type: "core", payload: { type: "session.close", sessionId: id } });
  };

  // ---------- canvas lifecycle ----------

  const cancelFade = () => {
    fadeToken.current++;
    canvasRef.current?.classList.remove("fade");
  };

  const clearInk = (animated: boolean) => {
    const c = canvasRef.current;
    if (!animated || !c) {
      cancelFade();
      ink.current?.clear();
      return;
    }
    const token = ++fadeToken.current;
    c.classList.add("fade");
    setTimeout(() => {
      if (token !== fadeToken.current) return;
      ink.current?.clear();
      c.classList.remove("fade");
    }, 220);
  };

  const dismiss = useCallback(() => {
    askRef.current?.resolve(false);
    guideWait.current?.({ kind: "cancel" });
    diagram.current?.clear();
    setDiagramRect(null);
    bridge.post({ type: "speak.stop" });
    spoken.current.clear();
    trustTurn.current = null;
    sketch.current?.clear();
    board.current?.clear();
    raw.current.clear();
    setPenMode(false);
    endSession();
    replacePending.current = false;
    setTurns([]);
    setText("");
    setAnchor(null);
    clearInk(true);
    go("idle");
    bridge.post({ type: "focus", on: false });
  }, []);

  /** Drop the finished card so this hold starts a new question (same conversation). */
  const replaceCard = () => {
    if (!replacePending.current) return;
    replacePending.current = false;
    clearInk(false);
    sketch.current?.clear();
    board.current?.clear();
    diagram.current?.clear();
    setDiagramRect(null);
    raw.current.clear();
    ink.current?.markHold();
    setTurns([]);
    setText("");
  };

  const applyScreen = (m: ScreenMsg) => {
    const safe = m.insets ?? NO_INSETS;
    const s = document.documentElement.style;
    for (const side of ["top", "bottom", "left", "right"] as const) s.setProperty(`--safe-${side}`, `${safe[side]}px`);
    setInsets(safe);
    insetsRef.current = safe;
    originRef.current = m.origin ?? { x: 0, y: 0 };
    contextRef.current = m.context ?? {};
    setContext(m.context ?? {});
    cursor.current = m.cursor;
  };

  const enterPen = () => {
    setPenMode(true);
    openSession();
    if (phaseRef.current !== "card") go("card"); // card stays hidden until there are marks
    bridge.post({ type: "focus", on: true }); // so Esc reaches us
  };

  /** Back to using the computer: marks and cards stay, clicks go to the apps again. */
  const exitPen = () => {
    if (turnsRef.current.length === 0 && ink.current?.empty) return dismiss();
    setPenMode(false);
    go("card");
    bridge.post({ type: "focus", on: false });
  };

  const onPenToggle = (m: ScreenMsg) => {
    applyScreen(m);
    moveHint(m.cursor.x, m.cursor.y);
    if (penRef.current) exitPen();
    else enterPen();
  };

  const onHoldStart = (m: ScreenMsg) => {
    applyScreen(m);

    before.current = phaseRef.current;
    replacePending.current = phaseRef.current === "card" && turnsRef.current.length > 0;
    if (phaseRef.current === "idle") clearInk(false);
    else cancelFade();
    ink.current?.markHold();
    moveHint(m.cursor.x, m.cursor.y);
    setTip(!penRef.current && tipsSeen() < TIP_USES);
    setHeard("");
    setLevel(0);
    openSession(); // prewarm while the user draws
    go("holding");
  };

  const onHoldEnd = (ms: number, transcript = "") => {
    drawing.current = false;
    const i = ink.current!;
    i.end();
    setHeard("");
    setLevel(0);

    const spoken = transcript.trim();
    if (spoken) {
      // Talking while holding asks right away. No drawing + an answer on screen = a follow-up to it.
      if (!i.drawnThisHold && replacePending.current) replacePending.current = false;
      else if (!i.drawnThisHold) replaceCard();
      countTip();
      setAnchor((a) => (i.drawnThisHold || !a ? i.lastBounds() ?? { x: cursor.current.x, y: cursor.current.y, w: 0, h: 0 } : a));
      go("card");
      void submit(spoken, true);
      return;
    }

    if (!i.drawnThisHold) {
      if (ms < LONG_HOLD_MS && askRef.current) {
        // A tap while Claude is waiting to act = yes.
        go(before.current);
        askRef.current.resolve(true);
        return;
      }
      if (ms < LONG_HOLD_MS) {
        // A tap: voice mode on/off (pen mode, if on, ends too).
        replacePending.current = false;
        go(before.current);
        if (penRef.current) exitPen();
        setVoiceMode(!voiceRef.current);
        if (before.current === "idle" && !voiceRef.current) endSession();
        return;
      }
      // Long hold without drawing: a new question about the whole screen (or the marks already there).
      replaceCard();
    } else {
      countTip();
    }
    setAnchor(i.lastBounds() ?? { x: cursor.current.x, y: cursor.current.y, w: 0, h: 0 });
    go("card");
    bridge.post({ type: "focus", on: true });
  };

  const onHoldCancel = () => {
    drawing.current = false;
    ink.current?.discardHold();
    replacePending.current = false;
    if (before.current === "idle" && ink.current?.empty) {
      endSession();
      go("idle");
    } else {
      go(before.current);
    }
  };

  // ---------- demo: `bun run dev` → /?demo (light) or /?demo=dark, to judge the visuals without the app ----------

  const runDemo = async () => {
    const dark = /dark|diagram|board/.test(location.search);
    const src = `./demo/${dark ? "dark" : "light"}.png`;
    document.body.style.background = `url(${src}) center / 100% 100% no-repeat`;
    const W = window.innerWidth, H = window.innerHeight;
    const img = new Image();
    await new Promise<void>((ok, fail) => {
      img.onload = () => ok();
      img.onerror = () => fail(new Error("demo image"));
      img.src = src;
    });
    const { lumAt, busyIn } = samplers(img);
    const ctx = { imageW: W, imageH: H, lumAt, busyIn, avoid: () => [], safe: { x: 12, y: 12, w: W - 24, h: H - 24 } };
    const k = (v: number, of: number, base: number) => (v / base) * of; // scene px (1470×956) → this viewport
    const m = (n: string, kind: "box" | "underline" | "circle" | "point", x: number, y: number, w: number, h: number, label: string) =>
      sketch.current!.add({ n, kind, x: k(x, W, 1470), y: k(y, H, 956), w: k(w, W, 1470), h: k(h, H, 956), label }, ctx);
    sketch.current!.setOrigin(W * 0.5, H * 0.85);
    if (location.search.includes("board")) {
      const shotCtx = { imageW: W, imageH: H, lumAt };
      board.current!.add(
        [
          { type: "ellipse", x: 160, y: 310, w: 140, h: 30 },
          { type: "text", x: 560, y: 236, text: "失败了没人接住" },
          { type: "arrow", points: [[552, 256], [310, 318]] },
          { type: "highlight", x: 224, y: 408, w: 118, h: 24, color: "yellow" },
          { type: "text", x: 600, y: 452, text: "硬转类型，不安全", color: "orange" },
          { type: "arrow", points: [[594, 466], [346, 424]], bend: -0.15, color: "orange" },
        ],
        shotCtx,
      );
      board.current!.add(
        [
          { type: "text", x: 1010, y: 90, text: "数据怎么流", size: 26, align: "center", w: 300 },
          { type: "rect", x: 1000, y: 150, w: 140, h: 56 },
          { type: "text", x: 1000, y: 164, w: 140, text: "fetchUser", align: "center" },
          { type: "arrow", points: [[1070, 212], [1070, 282]], bend: 0 },
          { type: "rect", x: 1000, y: 290, w: 140, h: 56, fill: "hachure", color: "blue" },
          { type: "text", x: 1000, y: 304, w: 140, text: "normalize", align: "center" },
          { type: "arrow", points: [[1146, 318], [1236, 196]], bend: 0.2 },
          { type: "ellipse", x: 1180, y: 140, w: 130, h: 60, color: "yellow" },
          { type: "text", x: 1180, y: 156, w: 130, text: "cache", align: "center" },
          { type: "triangle", x: 1020, y: 420, w: 260, h: 200, dashed: true },
          { type: "text", x: 1020, y: 386, w: 260, text: "快", align: "center" },
          { type: "text", x: 950, y: 626, text: "好" },
          { type: "text", x: 1290, y: 626, text: "便宜" },
        ],
        shotCtx,
      );
    } else if (location.search.includes("diagram")) {
      // Several marks on one text row + a picture: the case that used to look messy.
      m("1", "underline", 171, 337, 117, 0, "cheap, best Chinese");
      m("2", "underline", 290, 337, 50, 0, "premium, pricier");
      m("3", "underline", 343, 337, 98, 0, "free, offline");
      diagram.current!.show(
        `<svg viewBox="0 0 400 260"><path d="M60 80 L20 110 L40 160 L80 150 Z"/><rect x="80" y="60" width="300" height="160" rx="20"/>` +
          `<line x1="150" y1="60" x2="150" y2="220"/><line x1="210" y1="60" x2="210" y2="160"/><line x1="270" y1="60" x2="270" y2="160"/><line x1="330" y1="60" x2="330" y2="220"/><line x1="150" y1="160" x2="330" y2="160"/>` +
          `<rect x="210" y="60" width="60" height="100" fill="#fecaca" stroke="#059669" stroke-width="3"/>` +
          `<text x="115" y="140" text-anchor="middle" font-size="14">Chuck</text><text x="180" y="105" text-anchor="middle" font-size="14">Ribeye</text><text x="180" y="122" text-anchor="middle" font-size="13">肉眼</text>` +
          `<text x="240" y="105" text-anchor="middle" font-size="14">Strip</text><text x="240" y="122" text-anchor="middle" font-size="13">西冷</text><text x="300" y="112" text-anchor="middle" font-size="14">Sirloin</text>` +
          `<text x="355" y="140" text-anchor="middle" font-size="14">Round</text><text x="240" y="195" text-anchor="middle" font-size="14">Brisket / Flank / Plate</text>` +
          `<line x1="110" y1="220" x2="110" y2="270"/><line x1="140" y1="220" x2="140" y2="270"/><line x1="320" y1="220" x2="320" y2="270"/><line x1="350" y1="220" x2="350" y2="270"/></svg>`,
        "Where steak cuts come from",
        (w, h) => ({ x: W - w - 60, y: H - h - 40 }),
      );
    } else if (dark) {
      m("1", "underline", 171, 337, 117, 0, "失败没人接");
      m("2", "box", 228, 404, 106, 26, "这里是硬转");
    } else {
      m("1", "box", 514, 466, 442, 70, "填公司名");
      m("2", "box", 520, 794, 430, 42, "然后点这里");
      setTimeout(() => sketch.current!.spotlight({ x: k(514, W, 1470), y: k(466, H, 956), w: k(442, W, 1470), h: k(70, H, 956) }), 2600);
    }
  };

  // ---------- Claude's marks ----------

  const drawNewMarks = (r: { text: string; drawn: number }) => {
    const shot = shotRef.current;
    if (!shot || !sketch.current) return;
    const { marks } = parseDraws(r.text);
    for (const mark of marks.slice(r.drawn)) {
      sketch.current.add(mark, {
        imageW: shot.imageW,
        imageH: shot.imageH,
        lumAt: shot.lumAt,
        busyIn: shot.busyIn,
        avoid: () => {
          const out: Rect[] = [];
          const card = cardRef.current?.getBoundingClientRect();
          if (card) out.push({ x: card.x, y: card.y, w: card.width, h: card.height });
          const mine = ink.current?.bounds();
          if (mine) out.push(mine);
          return out;
        },
        safe: (() => {
          const i = insetsRef.current;
          return { x: i.left + 12, y: i.top + 48, w: window.innerWidth - i.left - i.right - 24, h: window.innerHeight - i.top - i.bottom - 60 };
        })(),
      });
    }
    r.drawn = marks.length;
  };

  // ---------- voice mode (tap ⌃⌥): always listening, answers out loud ----------

  const setVoiceMode = (on: boolean) => {
    voiceRef.current = on;
    setVoiceModeState(on);
    setHeard("");
    if (on) openSession(); // prewarm
    else bridge.post({ type: "speak.stop" });
    bridge.post({ type: "voiceMode", on });
  };

  const onUtterance = (m: { text: string; context?: ScreenContext; insets?: Insets; cursor: { x: number; y: number } }) => {
    if (!voiceRef.current || busyRef.current) return;
    applyScreen(m);
    setHeard("");
    const followUp = phaseRef.current === "card" && turnsRef.current.length > 0;
    if (!followUp) {
      clearInk(false);
      sketch.current?.clear();
    board.current?.clear();
      raw.current.clear();
      setTurns([]);
      setAnchor({ x: m.cursor.x, y: m.cursor.y, w: 0, h: 0 });
    }
    go("card");
    void submit(m.text, true);
  };

  /** Send newly completed sentences of a turn to the speaker (or everything left, when the turn is done). */
  const speakNew = (turnId: string, rawText: string, flush: boolean) => {
    const text = speakable(parseDraws(rawText).text);
    const from = Math.min(spoken.current.get(turnId) ?? 0, text.length);
    const end = flush ? text.length : sentenceEnd(text, from);
    if (end <= from) return;
    const chunk = text.slice(from, end).trim();
    spoken.current.set(turnId, end);
    if (chunk) bridge.post({ type: "speak", text: chunk });
  };

  // ---------- Claude's hands: Canvas MCP tools (look / scroll / draw) ----------

  const currentTurnId = () => {
    const ts = turnsRef.current;
    return ts.length ? ts[ts.length - 1].id : null;
  };
  const setActivity = (activity: string | undefined) => {
    const id = currentTurnId();
    if (id) patchTurn(id, () => ({ activity }));
  };

  /** Fresh screenshot (with the user's marks) that becomes the coordinate frame for later tools. */
  const look = async () => {
    const url = await bridge.capture();
    const built = await buildImages(url, canvasRef.current!, ink.current?.bounds() ?? null);
    shotRef.current = built;
    return [
      { type: "image" as const, data: built.images[0].data, mimeType: "image/jpeg" },
      { type: "text" as const, text: `Screenshot ${built.imageW}×${built.imageH} px.` },
    ];
  };

  /** Emptiest spot for a w×h box: low on-screen detail, off the note, the marks and the user's ink; near `near` if given. */
  const placeInEmptySpace = (w: number, h: number, near?: Rect) => {
    const i = insetsRef.current;
    const minX = i.left + 16, minY = i.top + 56, maxX = window.innerWidth - i.right - 16 - w, maxY = window.innerHeight - i.bottom - 16 - h;
    const avoid: Rect[] = [...(sketch.current?.obstacles() ?? []), ...(board.current?.obstacles() ?? []), ...(ink.current?.strokeBounds() ?? [])];
    const c = cardRef.current?.getBoundingClientRect();
    if (c) avoid.push({ x: c.x, y: c.y, w: c.width, h: c.height });
    const overlap = (a: Rect, b: Rect) =>
      Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    let best = { x: maxX, y: minY }, bestScore = Infinity;
    const stepX = Math.max(40, (maxX - minX) / 8), stepY = Math.max(40, (maxY - minY) / 6);
    for (let x = minX; x <= maxX + 1; x += stepX)
      for (let y = minY; y <= maxY + 1; y += stepY) {
        const r = { x, y, w, h };
        let score = (shotRef.current?.busyIn(r) ?? 0) * 60_000;
        for (const a of avoid) score += overlap(r, a) * 3;
        if (near) score += Math.hypot(x + w / 2 - (near.x + near.w / 2), y + h / 2 - (near.y + near.h / 2)) * 25;
        if (score < bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    return best;
  };

  /** Read the frontmost app's UI through Cua Driver and hand out short element ids. */
  const findUI = async (query: string) => {
    const ctx = contextRef.current;
    if (!ctx.cua) throw new Error("Cua Driver isn't installed, so UI elements can't be read. Use screenshot coordinates.");
    if (!ctx.pid) throw new Error("Don't know which app the user is in; use screenshot coordinates.");
    const shot = shotRef.current;
    const wins = (await bridge.cua("list_windows", { pid: ctx.pid })).windows ?? [];
    const win = wins
      .filter((w: any) => w.is_on_screen !== false && (w.bounds?.width ?? 0) > 120)
      .sort((a: any, b: any) => (a.z_index ?? 0) - (b.z_index ?? 0) || b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0];
    if (!win) throw new Error(`${ctx.app ?? "That app"} has no visible window.`);
    const state = await bridge.cua("get_window_state", {
      pid: ctx.pid,
      window_id: win.window_id,
      query,
      max_elements: 60,
      include_screenshot: false,
      tree_format: "elements",
    });
    elements.current.clear();
    const o = originRef.current;
    const toImg = (v: number, axis: "x" | "y") =>
      Math.round((v * (axis === "x" ? shot?.imageW ?? window.innerWidth : shot?.imageH ?? window.innerHeight)) / (axis === "x" ? window.innerWidth : window.innerHeight));
    const lines: string[] = [];
    for (const e of state.elements ?? []) {
      const f = e.frame;
      if (!f || f.w < 2 || f.h < 2 || e.role === "AXWindow" || e.role === "AXWebArea") continue;
      const label = String(e.label ?? e.value ?? "").replace(/\s+/g, " ").slice(0, 60);
      if (!label && !/Button|Link|TextField|TextArea|SearchField|MenuItem|CheckBox|PopUp|ComboBox/.test(e.role ?? "")) continue;
      const rect = { x: f.x - o.x, y: f.y - o.y, w: f.w, h: f.h };
      if (rect.x + rect.w < 0 || rect.y + rect.h < 0 || rect.x > window.innerWidth || rect.y > window.innerHeight) continue;
      const id = `e${elements.current.size + 1}`;
      elements.current.set(id, { token: e.element_token, pid: ctx.pid, windowId: win.window_id, role: e.role, label, rect });
      lines.push(`${id} ${e.role} "${label}" at (${toImg(rect.x, "x")},${toImg(rect.y, "y")} ${toImg(rect.w, "x")}×${toImg(rect.h, "y")})`);
      if (lines.length >= 30) break;
    }
    if (!lines.length) return `No elements match "${query}" in ${ctx.app ?? "the app"} (${state.total_element_count ?? 0} elements total). Try another word, or use screenshot coordinates.`;
    return `${ctx.app ?? "App"}: ${lines.length} element(s) for "${query}" (coordinates in screenshot pixels):\n${lines.join("\n")}`;
  };

  const element = (id: unknown) => {
    if (typeof id !== "string" || !id) return null;
    const e = elements.current.get(id);
    if (!e) throw new Error(`Unknown or expired element id ${id}; call find_ui again.`);
    return e;
  };

  /** Cua says when an action probably did nothing (e.g. background clicks in some web views). */
  const cuaNoEffect = (r: any) => /no effect|not delivered|suspected_noop|refused/i.test(JSON.stringify(r ?? ""));

  const runTool = async (callId: string, name: string, args: Record<string, unknown>) => {
    type C = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
    const reply = (content: C[], isError = false) =>
      bridge.post({ type: "core", payload: { type: "tool.result", callId, content, isError } });
    try {
      if (!session.current || phaseRef.current === "idle") return reply([{ type: "text", text: "The user closed Canvas." }], true);
      const num = (k: string) => Number(args[k]) || 0;
      if (name === "find_ui") {
        setActivity("找一下…");
        return reply([{ type: "text", text: await findUI(String(args.query ?? "")) }]);
      }
      if (name === "look") {
        setActivity("看一眼…");
        return reply(await look());
      }
      if (name === "scroll") {
        const shot = shotRef.current;
        if (!shot) throw new Error("No screenshot yet; call look first.");
        const sx = window.innerWidth / shot.imageW;
        const sy = window.innerHeight / shot.imageH;
        setActivity(num("dy") >= 0 ? "往下翻…" : "往上翻…");
        // Everything drawn so far was pinned to the old scroll position.
        sketch.current?.clear();
    board.current?.clear();
        clearInk(true);
        await bridge.scroll(num("x") * sx, num("y") * sy, num("dy") * sy);
        await new Promise((r) => setTimeout(r, 450)); // let momentum settle
        return reply([{ type: "text", text: "Scrolled; earlier marks were cleared." }, ...(await look())]);
      }
      if (name === "click" || name === "type") {
        const shot = shotRef.current;
        if (!shot) throw new Error("No screenshot yet; call look first.");
        const sx = window.innerWidth / shot.imageW;
        const sy = window.innerHeight / shot.imageH;
        const turn = currentTurnId();
        const el = element(args.element);
        if (name === "click" && !el && args.x === undefined) throw new Error("click needs an element id or x/y");
        const x = el ? el.rect.x + el.rect.w / 2 : name === "click" ? num("x") * sx : window.innerWidth / 2;
        const y = el ? el.rect.y + el.rect.h / 2 : name === "click" ? num("y") * sy : window.innerHeight / 2;
        const label = name === "click" ? String(args.label ?? "点这里") : `输入「${String(args.text ?? "").slice(0, 40)}」${args.submit ? " 并回车" : ""}`;
        let ok = trustTurn.current !== null && trustTurn.current === turn;
        if (!ok) {
          setActivity("等你确认…");
          ok = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => done(false), 30_000);
            const done = (v: boolean) => {
              clearTimeout(timer);
              setAsk(null);
              resolve(v);
            };
            setAsk({ kind: name, x, y, label, resolve: done });
          });
        }
        if (!ok) {
          setActivity(undefined);
          return reply([{ type: "text", text: "The user declined (or didn't answer). Don't retry; point at it instead and let them do it." }]);
        }
        setActivity(name === "click" ? "点一下…" : "输入中…");
        sketch.current?.clear();
    board.current?.clear(); // the screen is about to change under the marks
        let how = "";
        if (el) {
          // Background first (no mouse, no focus steal); a real mouse click if Cua says it didn't land.
          const target = { pid: el.pid, window_id: el.windowId, element_token: el.token };
          try {
            if (name === "click") {
              const r = await bridge.cua("click", target);
              if (cuaNoEffect(r)) {
                await bridge.click(x, y);
                how = " (background click didn't land; used a real mouse click)";
              } else how = " (in the background)";
            } else {
              const r = await bridge.cua("type_text", { ...target, text: String(args.text ?? "") });
              if (cuaNoEffect(r)) throw new Error("no effect");
              if (args.submit) await bridge.cua("press_key", { pid: el.pid, window_id: el.windowId, key: "return" });
              how = " (in the background)";
            }
          } catch {
            if (name === "click") await bridge.click(x, y);
            else {
              await bridge.click(x, y);
              await bridge.type(String(args.text ?? ""), Boolean(args.submit));
            }
            how = " (with the real mouse/keyboard)";
          }
        } else if (name === "click") await bridge.click(x, y);
        else await bridge.type(String(args.text ?? ""), Boolean(args.submit));
        elements.current.clear(); // the UI changed; old ids are stale
        await new Promise((r) => setTimeout(r, 900)); // let the page react
        return reply([{ type: "text", text: (name === "click" ? "Clicked" : "Typed") + how + "." }, ...(await look())]);
      }
      if (name === "sketch") {
        const shot = shotRef.current;
        if (!shot) throw new Error("No screenshot yet; call look first.");
        if (args.clear) {
          sketch.current?.clear();
          board.current?.clear();
        }
        const els = ((Array.isArray(args.elements) ? args.elements : []) as Record<string, unknown>[]).map((e) => {
          const el = element(e.element);
          return { ...(e as El), target: el?.rect } as El;
        });
        if (!els.length) throw new Error("sketch needs at least one element");
        setActivity("画一下…");
        board.current?.add(els, { imageW: shot.imageW, imageH: shot.imageH, lumAt: shot.lumAt });
        return reply([{ type: "text", text: `Drew ${els.length} element${els.length === 1 ? "" : "s"} on the screen.` }]);
      }
      if (name === "diagram") {
        setActivity("画张图…");
        const near = element(args.near)?.rect;
        diagram.current?.show(String(args.svg ?? ""), args.title ? String(args.title) : undefined, (w, h) => placeInEmptySpace(w, h, near));
        setDiagramRect(diagram.current?.rect ?? null);
        return reply([{ type: "text", text: "Diagram is on screen." }]);
      }
      if (name === "guide_step") {
        const shot = shotRef.current;
        if (!shot) throw new Error("No screenshot yet; call look first.");
        const el = element(args.element);
        if (!el && args.x === undefined) throw new Error("guide_step needs an element id or x/y");
        const sx = window.innerWidth / shot.imageW, sy = window.innerHeight / shot.imageH;
        const rect = el ? el.rect : { x: num("x") * sx - 22, y: num("y") * sy - 22, w: 44, h: 44 };
        const n = Math.max(1, Math.round(num("n")) || 1);
        const label = String(args.label ?? "点这里").replace(/"/g, "'");
        const typing = args.action === "type";
        // Only this step on screen.
        sketch.current?.clear();
    board.current?.clear();
        drawNewMarks({
          text: `<draw n="${n}" kind="circle" x="${(rect.x + rect.w / 2) / sx}" y="${(rect.y + rect.h / 2) / sy}" w="${rect.w / sx}" h="${rect.h / sy}" label="${label}"/>`,
          drawn: 0,
        });
        setGuideRect(rect);
        sketch.current?.spotlight(rect);
        setActivity(typing ? "等你输入…" : "等你点…");
        bridge.post({ type: "watchUser", on: true });
        const outcome = await new Promise<{ kind: "click"; x: number; y: number } | { kind: "return" | "timeout" | "cancel" }>((resolve) => {
          const timer = setTimeout(() => resolve({ kind: "timeout" }), 90_000);
          guideWait.current = (o) => {
            clearTimeout(timer);
            resolve(o);
          };
        });
        guideWait.current = null;
        bridge.post({ type: "watchUser", on: false });
        setGuideRect(null);
        sketch.current?.spotlight(null);
        if (outcome.kind === "cancel") return reply([{ type: "text", text: "The user closed Canvas." }], true);
        if (outcome.kind === "timeout") {
          setActivity(undefined);
          return reply([{ type: "text", text: "The user hasn't done this step yet (90s). Encourage them in a sentence, or ask if they're stuck, then call guide_step again." }]);
        }
        setActivity("看一眼…");
        await new Promise((r) => setTimeout(r, 700)); // let the app react to their click
        sketch.current?.clear();
    board.current?.clear();
        elements.current.clear();
        let text: string;
        if (outcome.kind !== "click") text = `The user pressed Return (step ${n}).`;
        else {
          const pad = 14;
          const hit = outcome.x >= rect.x - pad && outcome.x <= rect.x + rect.w + pad && outcome.y >= rect.y - pad && outcome.y <= rect.y + rect.h + pad;
          text = hit
            ? `The user clicked the target (step ${n}).`
            : `The user clicked somewhere else, at (${Math.round(outcome.x / sx)},${Math.round(outcome.y / sy)}) in screenshot pixels; the target was at (${Math.round((rect.x + rect.w / 2) / sx)},${Math.round((rect.y + rect.h / 2) / sy)}). Gently point them to the right place.`;
        }
        return reply([{ type: "text", text }, ...(await look())]);
      }
      if (name === "draw") {
        if (args.clear) {
          sketch.current?.clear();
          board.current?.clear();
        }
    board.current?.clear();
        const shotNow = shotRef.current;
        const kx = (shotNow?.imageW ?? window.innerWidth) / window.innerWidth;
        const ky = (shotNow?.imageH ?? window.innerHeight) / window.innerHeight;
        const marks = ((Array.isArray(args.marks) ? args.marks : []) as Record<string, unknown>[]).map((m) => {
          const el = element(m.element);
          if (!el) return m;
          const r = el.rect;
          const kind = String(m.kind ?? "circle");
          const at =
            kind === "underline"
              ? { x: r.x * kx, y: (r.y + r.h + 2) * ky, w: r.w * kx }
              : kind === "box"
                ? { x: r.x * kx, y: r.y * ky, w: r.w * kx, h: r.h * ky }
                : { x: (r.x + r.w / 2) * kx, y: (r.y + r.h / 2) * ky, w: r.w * kx, h: r.h * ky };
          return { ...m, ...at };
        });
        const r = { text: "", drawn: 0 };
        for (const m of marks) {
          const attrs = ["n", "kind", "x", "y", "w", "h", "label"]
            .filter((k) => m[k] !== undefined)
            .map((k) => `${k}="${String(m[k]).replace(/"/g, "'")}"`)
            .join(" ");
          r.text += `<draw ${attrs}/>`;
        }
        drawNewMarks(r); // same path as inline tags: parse, map coordinates, sketch
        return reply([{ type: "text", text: `Drew ${r.drawn} mark${r.drawn === 1 ? "" : "s"}.` }]);
      }
      reply([{ type: "text", text: `Unknown tool ${name}` }], true);
    } catch (e) {
      setActivity(undefined);
      reply([{ type: "text", text: e instanceof Error ? e.message : String(e) }], true);
    }
  };

  // ---------- core events ----------

  const onCore = (m: CoreToShell) => {
    if (m.type === "log") return console.info("[core]", m.message);
    if (m.type === "ready") return;
    if (m.type === "tool.call") return void runTool(m.callId, m.name, m.args);
    if (m.sessionId && m.sessionId !== session.current) return;
    switch (m.type) {
      case "delta": {
        const r = raw.current.get(m.turnId) ?? { text: "", drawn: 0 };
        r.text += m.text;
        raw.current.set(m.turnId, r);
        drawNewMarks(r);
        speakNew(m.turnId, r.text, false);
        patchTurn(m.turnId, (t) => ({ answer: t.answer + m.text, status: "streaming", activity: undefined }));
        break;
      }
      case "turn.done": {
        const r = raw.current.get(m.turnId);
        if (r) speakNew(m.turnId, r.text, true);
        patchTurn(m.turnId, () => ({ status: "done" }));
        break;
      }
      case "error":
        if (m.turnId) patchTurn(m.turnId, () => ({ status: "error", error: m.message }));
        else
          setTurns((ts) =>
            ts.map((t) => (t.status === "done" || t.status === "error" ? t : { ...t, status: "error", error: m.message })),
          );
        break;
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current!;
    ink.current = new Ink(canvas);
    sketch.current = new Guide(guideLayer.current!);
    sketch.current.onLayout = () => {
      setClaudeMarks([...sketch.current!.obstacles(), ...(board.current?.obstacles() ?? [])]);
      reportRects.current();
    };
    board.current = new Board(boardLayer.current!);
    board.current.fly = (p) => sketch.current!.fly(p);
    board.current.onLayout = sketch.current.onLayout;
    diagram.current = new Diagram(diagramLayer.current!);
    // Labels and diagrams can be dragged: the overlay takes the whole mouse while they move.
    const onDrag = (active: boolean) => {
      dragging.current = active;
      if (active) bridge.post({ type: "interactive", mode: "all" });
      else reportRects.current();
    };
    sketch.current.onDrag = onDrag;
    board.current.onDrag = onDrag;
    diagram.current.onDrag = onDrag;
    diagram.current.onMoved = () => setDiagramRect(diagram.current?.rect ?? null);
    if (!bridge.available && location.search.includes("demo")) void runDemo().catch((e) => console.log("[demo] failed", String(e), e?.stack));
    const off = bridge.subscribe((m) => {
      switch (m.type) {
        case "hold.start":
          return onHoldStart(m);
        case "hold.end":
          return onHoldEnd(m.ms, m.transcript);
        case "voice.partial":
          return setHeard(m.text);
        case "voice.utterance":
          return onUtterance(m);
        case "user.click": {
          // Clicks on Canvas's own note don't count as the step.
          const c = cardRef.current?.getBoundingClientRect();
          if (c && m.x >= c.left && m.x <= c.right && m.y >= c.top && m.y <= c.bottom) return;
          return guideWait.current?.({ kind: "click", x: m.x, y: m.y });
        }
        case "user.return":
          return guideWait.current?.({ kind: "return" });
        case "speaking":
          return setSpeaking(m.on);
        case "voice.level":
          return setLevel(m.level);
        case "hold.cancel":
          return onHoldCancel();
        case "pen.toggle":
          return onPenToggle(m);
        case "focus.ok": {
          // The card may not have rendered yet when the shell answers; retry for a few frames.
          const tryFocus = (frames: number) => {
            if (input.current) input.current.focus();
            else if (frames > 0) requestAnimationFrame(() => tryFocus(frames - 1));
          };
          return tryFocus(30);
        }
        case "core":
          return onCore(m.payload);
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && penRef.current && e.target !== input.current) dismiss();
    };
    window.addEventListener("keydown", onKey);
    // ⌃-click is a right-click on macOS; never show a context menu over the screen.
    const noMenu = (e: Event) => e.preventDefault();
    document.addEventListener("contextmenu", noMenu);
    bridge.post({ type: "ready" });
    return () => {
      off();
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  // ---------- where the overlay takes the mouse ----------

  useLayoutEffect(() => {
    document.body.classList.toggle("holding", phase === "holding" || pen);
    document.body.classList.toggle("pen", pen);
    if (pen) {
      bridge.post({ type: "interactive", mode: "all" });
      return;
    }
    if (phase === "idle") {
      bridge.post({ type: "interactive", mode: "none" });
      return;
    }
    if (phase === "holding") {
      bridge.post({ type: "interactive", mode: "all" });
      return;
    }
    const el = cardRef.current;
    if (!el) return;
    const report = () => {
      if (dragging.current) return;
      const r = el.getBoundingClientRect();
      const rects = [{ x: r.x, y: r.y, w: r.width, h: r.height }];
      const a = askEl.current?.getBoundingClientRect();
      if (a) rects.push({ x: a.x, y: a.y, w: a.width, h: a.height });
      rects.push(...(sketch.current?.hitRects() ?? []));
      rects.push(...(board.current?.hitRects() ?? []));
      if (diagram.current?.rect) rects.push(diagram.current.rect);
      bridge.post({ type: "interactive", mode: "rects", rects });
    };
    reportRects.current = () => requestAnimationFrame(report); // after the move transition starts
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phase, anchor, pen, ask]);

  // ---------- drawing ----------

  const setLevel = (level: number) => {
    pillRef.current?.style.setProperty("--lvl", String(level));
    const el = hintRef.current;
    if (!el) return;
    el.style.setProperty("--lvl", String(level));
    if (level > 0.06) el.classList.add("listening"); // react to sound right away, before any words come back
    else if (level === 0) el.classList.remove("listening");
  };

  const moveHint = (x: number, y: number) => {
    const el = hintRef.current;
    if (el) el.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (phaseRef.current !== "holding" && !penRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Pen mode: drawing after an answer starts the next question (same conversation).
    if (penRef.current && phaseRef.current !== "holding" && turnsRef.current.length && !busyRef.current) {
      replacePending.current = true;
    }
    replaceCard();
    drawing.current = true;
    ink.current?.begin(e.clientX, e.clientY);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    moveHint(e.clientX, e.clientY);
    cursor.current = { x: e.clientX, y: e.clientY };
    if (!drawing.current) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events) ink.current?.add(ev.clientX, ev.clientY);
  };

  const onPointerUp = () => {
    const wasDrawing = drawing.current;
    drawing.current = false;
    ink.current?.end();
    // Pen mode: each stroke brings up the card next to the marks, ready to type.
    if (wasDrawing && penRef.current && phaseRef.current !== "holding") {
      setAnchor(ink.current?.lastBounds() ?? null);
      go("card");
      bridge.post({ type: "focus", on: true });
    }
  };

  // ---------- asking ----------

  const submit = async (override?: string, spoken = false) => {
    if (busyRef.current || !canvasRef.current) return;
    const sessionId = openSession();
    const question = override ?? (text.trim() || DEFAULT_QUESTION);
    const turnId = newId();
    bridge.post({ type: "speak.stop" });
    // A new question starts a clean board: the last answer's marks and picture go (the user's ink stays).
    guideWait.current?.({ kind: "cancel" });
    sketch.current?.clear();
    board.current?.clear();
    diagram.current?.clear();
    setDiagramRect(null);
    setTurns((ts) => [...ts, { id: turnId, question, answer: "", status: "capturing", spoken }]);
    if (!override) setText("");
    // The shutter: ink dips and comes back as the screen is captured.
    canvasRef.current.animate?.([{ opacity: 1 }, { opacity: 0.55 }, { opacity: 1 }], {
      duration: 220,
      easing: "cubic-bezier(0.77, 0, 0.175, 1)",
    });
    // Give the keyboard back: keep working while the answer streams in. (Pen mode keeps it for Esc.)
    if (!penRef.current) bridge.post({ type: "focus", on: false });
    try {
      const shot = await bridge.capture();
      const built = await buildImages(shot, canvasRef.current, ink.current?.bounds() ?? null);
      shotRef.current = built;
      sketch.current?.setOrigin(cursor.current.x, cursor.current.y);
      const images = built.images;
      // No marks: the mouse is the pointer (the screenshot itself doesn't show the cursor).
      const pointer = ink.current?.bounds()
        ? undefined
        : { x: (cursor.current.x * built.imageW) / window.innerWidth, y: (cursor.current.y * built.imageH) / window.innerHeight };
      bridge.post({ type: "core", payload: { type: "ask", sessionId, turnId, question, images, context: { ...contextRef.current, pointer, spoken: spoken || undefined } } });
      patchTurn(turnId, () => ({ status: "waiting" }));
    } catch (e) {
      patchTurn(turnId, () => ({
        status: "error",
        error: e instanceof Error ? e.message : String(e),
        permission: e instanceof CaptureError && e.permission,
      }));
    }
  };

  const stop = () => {
    if (session.current) bridge.post({ type: "core", payload: { type: "cancel", sessionId: session.current } });
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        className="ink"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />

      <div ref={diagramLayer} className="diagram-layer" />
      <div ref={boardLayer} className="board-layer" />
      <div ref={guideLayer} className="guide-layer" />

      <div ref={hintRef} className={`cursor-dot ${phase === "holding" || pen ? "show" : ""} ${heard ? "listening" : ""}`}>
        <i className="live-dot" />
        <span className="bars" aria-hidden>
          <i />
          <i />
          <i />
        </span>
        {phase === "holding" && heard ? (
          <span className="tip heard">{heard.length > 40 ? "…" + heard.slice(-40) : heard}</span>
        ) : (
          tip && phase === "holding" && !pen && <span className="tip">边画边说，松开 ⌃⌥ 提问</span>
        )}
      </div>

      {ask && (
        <>
          <div className="act-target" style={{ left: ask.x, top: ask.y }} />
          <div
            ref={askEl}
            className="act-ask"
            style={{
              left: Math.min(Math.max(ask.x + 22, 12), window.innerWidth - 340),
              top: Math.min(Math.max(ask.y + 22, insets.top + 12), window.innerHeight - insets.bottom - 60),
            }}
          >
            <span className="act-label">{ask.label}</span>
            <button className="act-yes" onClick={() => ask.resolve(true)}>
              确认 <kbd>⌃⌥</kbd>
            </button>
            <button
              className="act-all"
              onClick={() => {
                trustTurn.current = currentTurnId();
                ask.resolve(true);
              }}
            >
              全部允许
            </button>
            <button className="act-no" onClick={() => ask.resolve(false)} aria-label="取消">
              ✕
            </button>
          </div>
        </>
      )}

      {voiceMode && !pen && (
        <button ref={pillRef} className={`pen-pill voice-pill ${speaking ? "speaking" : ""}`} onClick={() => setVoiceMode(false)} title="轻点 ⌃⌥ 关闭">
          <span className="bars" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span className="voice-text">{heard ? heard.slice(-28) : speaking ? "正在说…" : busy ? "想想…" : "在听"}</span>
          <kbd>⌃⌥</kbd>
        </button>
      )}

      {pen && (
        <button className="pen-pill" onClick={exitPen} title="回到电脑">
          <i className="live-dot" />
          画笔
          <kbd>⌃⌥</kbd>
        </button>
      )}

      {anchor && (phase === "card" || (phase === "holding" && turns.length > 0)) && (
        <Card
          ref={cardRef}
          turns={turns}
          // Once Claude is pointing at things, the note follows its pen (it may have scrolled away from the user's mark).
          anchor={(claudeMarks.length && sketch.current?.lastMark()) || anchor}
          insets={insets}
          obstacles={[...claudeMarks, ...(ink.current?.strokeBounds() ?? []), ...(diagramRect ? [diagramRect] : []), ...(guideRect ? [guideRect] : [])]}
          lumAt={shotRef.current?.lumAt}
          busyIn={shotRef.current?.busyIn}
          onMoved={() => {
            reportRects.current();
            setTimeout(() => reportRects.current(), 260); // and once the 240ms glide has landed
          }}
          onDrag={(active) => {
            dragging.current = active;
            if (active) bridge.post({ type: "interactive", mode: "all" });
            else reportRects.current();
          }}
          text={text}
          busy={busy}
          inputRef={input}
          onText={setText}
          onSubmit={() => void submit()}
          onStop={stop}
          onDismiss={dismiss}
          onWantKeyboard={() => bridge.post({ type: "focus", on: true })}
          onOpenSettings={() => bridge.post({ type: "openPermissionSettings" })}
        />
      )}
    </>
  );
}
