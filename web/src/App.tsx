import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge, CaptureError, newId } from "./bridge";
import { Board, type El } from "./board";
import { buildImages, samplers, type Rect, type Shot } from "./capture";
import { Guide, type GuideContext } from "./guide";
import { lessonPrompt, parseLesson, type Lesson } from "./lesson";
import { Panel, type StepState } from "./Panel";
import { Recorder } from "./Recorder";
import type { RecEvent } from "./recording";
import type { CoreToShell, Insets, NativeToWeb, ScreenContext, ScreenInfo } from "./protocol";

/**
 * heycanvas: someone sends a tutorial link, the learner opens it, and Claude teaches it on their real screen.
 *
 * idle      nothing on screen, every click goes to the apps underneath
 * consent   the panel shows what the tutorial is and where it's from; the learner starts it (or not)
 * running   Claude walks them through it: points (guide_step), draws (sketch), waits for their click
 * finished  done; the panel says so until closed
 *
 * The overlay is click-through except for the panel, an approval bubble, and drawings' drag handles.
 */
type Phase = "idle" | "consent" | "running" | "finished";

const NO_INSETS: Insets = { top: 0, bottom: 0, left: 0, right: 0 };
/** How long a step waits for the learner before Claude checks in. */
const STEP_WAIT_MS = 180_000;

/** An element found by find_ui: Cua token + where it is on this display (CSS px). */
type UIElement = { token: string; pid: number; windowId: number; role: string; label: string; rect: Rect };

type Pt = { x: number; y: number };
/** What a step asks the learner to do (guide_step's action). */
type StepAction = "click" | "double_click" | "right_click" | "type" | "drag" | "key";
/** What the learner did while a step was on screen. */
type Outcome =
  | { kind: "click"; x: number; y: number; count?: number }
  | { kind: "rightclick"; x: number; y: number }
  | { kind: "drag"; from: Pt; to: Pt }
  | { kind: "keys"; keys: string }
  | { kind: "scroll" }
  | { kind: "return" | "timeout" | "cancel" | "doit" | "skip" }
  | { kind: "question"; text: string };

/** Accessibility roles worth pointing at: the snap prefers these over containers. */
const CONTROL = /Button|Link|TextField|TextArea|SearchField|MenuItem|MenuBarItem|CheckBox|RadioButton|PopUp|ComboBox|Tab|Disclosure|Slider|Switch|Toggle|Cell|Row|Image|StaticText|Incrementor|ColorWell|DateField/;
/** Never a pointing target: windows, whole pages, layout containers. */
const CONTAINER = /AXWindow|AXWebArea|AXApplication|AXScrollArea|AXSplitGroup|AXSheet|AXLayoutArea|AXBrowser|AXOutline|AXTable|AXList$|AXGroup|AXToolbar|AXTabGroup|AXSplitter|AXMenuBar$|AXMenu$/;
const inRect = (r: Rect, p: Pt, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;

export function App() {
  const panelRef = useRef<HTMLDivElement>(null);
  const askEl = useRef<HTMLDivElement>(null);
  const guideLayer = useRef<HTMLDivElement>(null);
  const boardLayer = useRef<HTMLDivElement>(null);
  /** Claude's pointer: flies to targets, frames them, labels them, spotlights a step. */
  const guide = useRef<Guide | null>(null);
  /** Claude's whiteboard: free drawing over the whole screen. */
  const board = useRef<Board | null>(null);
  const shotRef = useRef<Shot | null>(null);
  const insetsRef = useRef<Insets>(NO_INSETS);
  const originRef = useRef({ x: 0, y: 0 });
  const contextRef = useRef<ScreenContext>({});
  const cursor = useRef({ x: 0, y: 0 });
  /** Ids handed to the model by the last find_ui ("e1"…). */
  const elements = useRef(new Map<string, UIElement>());
  const session = useRef<string | null>(null);
  const turnRef = useRef<string | null>(null);
  /** The step on screen, waiting for the learner. */
  const stepWait = useRef<((o: Outcome) => void) | null>(null);
  /** "全部允许": the learner's own requests for help run without a confirmation each time (this lesson only). */
  const [trustAll, setTrustAllState] = useState(false);
  const trustAllRef = useRef(false);
  const setTrustAll = (v: boolean) => {
    trustAllRef.current = v;
    setTrustAllState(v);
  };
  /** The learner asked for help in this step (帮我做这步, or a question): only then may "全部允许" skip the bubble. */
  const helpAsked = useRef(false);
  /** Which app/window the last screenshot showed: the tutor's coordinates belong to that screen. */
  const shotCtx = useRef<ScreenContext>({});
  /** The step on screen: where its target is, and whether the learner has to type there. */
  const stepTarget = useRef<{ rect: Rect; action: StepAction } | null>(null);
  /** Keys typed during the step on screen (a count only; heycanvas never reads what was typed). */
  const typedKeys = useRef(0);
  /** Claude's next words replace what the panel shows (a new step began). */
  const freshSay = useRef(true);
  const dragging = useRef(false);
  const reportRects = useRef<() => void>(() => {});

  const [phase, setPhaseState] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const lessonRef = useRef<Lesson | null>(null);
  const [steps, setSteps] = useState<StepState[]>([]);
  const [say, setSay] = useState("");
  const [asked, setAsked] = useState<string | undefined>();
  const [activity, setActivity] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<{ message: string; permission?: boolean } | undefined>();
  /** An action Claude wants to take, waiting for the learner's yes (click / type / open a page). */
  const [ask, setAsk] = useState<null | { x: number; y: number; label: string; resolve: (ok: boolean) => void }>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  /** Recording a tutorial (the author's mode): the recorder owns the screen until it closes. */
  const [rec, setRec] = useState<null | { initial?: RecEvent[] }>(null);

  // ---------- session (one agent process per lesson) ----------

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
    turnRef.current = null;
    if (id) bridge.post({ type: "core", payload: { type: "session.close", sessionId: id } });
  };

  const clearScreen = () => {
    guide.current?.clear();
    board.current?.clear();
  };

  const close = () => {
    askRef.current?.resolve(false);
    stepWait.current?.({ kind: "cancel" });
    endSession();
    clearScreen();
    setLesson(null);
    lessonRef.current = null;
    setSteps([]);
    setSay("");
    setAsked(undefined);
    setActivity(undefined);
    setBusy(false);
    setWaiting(false);
    setError(undefined);
    setTrustAll(false);
    helpAsked.current = false;
    stepTarget.current = null;
    setPhase("idle");
    bridge.post({ type: "focus", on: false });
  };

  const applyScreen = (m: ScreenInfo) => {
    const safe = m.insets ?? NO_INSETS;
    const s = document.documentElement.style;
    for (const side of ["top", "bottom", "left", "right"] as const) s.setProperty(`--safe-${side}`, `${safe[side]}px`);
    insetsRef.current = safe;
    originRef.current = m.origin ?? { x: 0, y: 0 };
    if (m.context) contextRef.current = m.context;
    cursor.current = m.cursor;
  };

  // ---------- lesson lifecycle ----------

  const onLessonOpen = (m: Extract<NativeToWeb, { type: "lesson.open" }>) => {
    if (phaseRef.current !== "idle") close();
    applyScreen(m);
    const l = parseLesson(m.text, m.source, m.trusted);
    lessonRef.current = l;
    setLesson(l);
    setSteps(l.steps.map((title) => ({ title, status: "todo" })));
    setPhase("consent");
  };

  const start = async () => {
    const l = lessonRef.current;
    if (!l) return;
    setPhase("running");
    setBusy(true);
    openSession();
    guide.current?.setOrigin(cursor.current.x, cursor.current.y);
    let opened = false;
    if (l.start) {
      // The learner saw this address on the start card and pressed 开始: that's the approval.
      setActivity("打开网页…");
      try {
        await bridge.openURL(l.start);
        opened = true;
        await new Promise((r) => setTimeout(r, 2500)); // let the page load before the first look
      } catch {}
    }
    void send(lessonPrompt(l, opened));
  };

  /** A message to Claude, with a fresh screenshot of where the learner is now. */
  const send = async (text: string) => {
    const sessionId = session.current;
    if (!sessionId) return;
    const turnId = newId();
    turnRef.current = turnId;
    setBusy(true);
    setError(undefined);
    freshSay.current = true;
    try {
      const shot = await look();
      bridge.post({
        type: "core",
        payload: { type: "ask", sessionId, turnId, question: text, images: [shot.image], context: contextRef.current },
      });
    } catch (e) {
      setBusy(false);
      setError({ message: e instanceof Error ? e.message : String(e), permission: e instanceof CaptureError && e.permission });
    }
  };

  /** The learner typed into the panel: answer it inside the waiting step, or as a new message. */
  const onAsk = (text: string) => {
    bridge.post({ type: "focus", on: false }); // keyboard back to their app
    setAsked(text);
    helpAsked.current = true;
    if (stepWait.current) stepWait.current({ kind: "question", text });
    else if (!busy) void send(text);
  };

  // ---------- Claude's eyes and hands (Canvas MCP tools) ----------

  const look = async () => {
    const built = await buildImages(await bridge.capture());
    shotRef.current = built;
    shotCtx.current = { ...contextRef.current }; // the shell sends the context just before the screenshot
    return { image: built.images[0], content: [
      { type: "image" as const, data: built.images[0].data, mimeType: "image/jpeg" },
      { type: "text" as const, text: `Screenshot ${built.imageW}×${built.imageH} px.` },
    ] };
  };

  const guideCtx = (shot: Shot): GuideContext => ({
    imageW: shot.imageW,
    imageH: shot.imageH,
    lumAt: shot.lumAt,
    busyIn: shot.busyIn,
    avoid: () => {
      const r = panelRef.current?.getBoundingClientRect();
      return r ? [{ x: r.x, y: r.y, w: r.width, h: r.height }] : [];
    },
    safe: (() => {
      const i = insetsRef.current;
      return { x: i.left + 12, y: i.top + 12, w: window.innerWidth - i.left - i.right - 24, h: window.innerHeight - i.top - i.bottom - 24 };
    })(),
  });

  /** Read the frontmost app's UI through Cua Driver and hand out short element ids. */
  /** The app's on-screen windows, frontmost first (Cua: the highest z_index is in front). */
  const windowsOf = async (pid: number) => {
    const wins = (await bridge.cua("list_windows", { pid })).windows ?? [];
    return wins
      .filter((w: any) => w.is_on_screen !== false && (w.bounds?.width ?? 0) > 30 && (w.bounds?.height ?? 0) > 16)
      .sort((a: any, b: any) => (b.z_index ?? 0) - (a.z_index ?? 0));
  };

  /**
   * Read a window's elements. Sandboxed Open/Save panels are drawn for the app by a panel service with its own pid:
   * Cua refuses with the real owner, and we read that instead (actions then go to that pid too).
   */
  const readWindow = async (pid: number, windowId: number, extra: Record<string, unknown>): Promise<{ state: any; pid: number }> => {
    const args = { window_id: windowId, include_screenshot: false, tree_format: "elements", ...extra };
    try {
      return { state: await bridge.cua("get_window_state", { pid, ...args }), pid };
    } catch (e) {
      const owner = /owner_pid\D{0,6}(\d+)/.exec(String(e))?.[1];
      if (!owner) throw e;
      return { state: await bridge.cua("get_window_state", { pid: Number(owner), ...args }), pid: Number(owner) };
    }
  };

  /** A Cua element as a UIElement in overlay CSS px, or null when it's off this display or too small. */
  const toElement = (e: any, pid: number, windowId: number): UIElement | null => {
    const f = e.frame;
    if (!f || f.w < 2 || f.h < 2) return null;
    const o = originRef.current;
    const rect = { x: f.x - o.x, y: f.y - o.y, w: f.w, h: f.h };
    if (rect.x + rect.w < 0 || rect.y + rect.h < 0 || rect.x > window.innerWidth || rect.y > window.innerHeight) return null;
    const label = String(e.label ?? e.value ?? "").replace(/\s+/g, " ").slice(0, 60);
    return { token: e.element_token, pid, windowId, role: String(e.role ?? ""), label, rect };
  };

  /**
   * The real control under a point (overlay px): the tutor's pixel guess snaps to the button's actual frame, and to an
   * element token so acting on it works in the background. Tries the words in the label first (「保存」), then the whole
   * window. null when nothing fits (menu bar, canvases, web views without accessibility): pixels it is.
   */
  const snapAt = async (p: Pt, hint: string): Promise<UIElement | null> => {
    const ctx = contextRef.current;
    if (!ctx.cua || !ctx.pid) return null;
    const o = originRef.current;
    try {
      const g = { x: p.x + o.x, y: p.y + o.y };
      const win = (await windowsOf(ctx.pid)).find((w: any) => inRect({ x: w.bounds.x, y: w.bounds.y, w: w.bounds.width, h: w.bounds.height }, g));
      if (!win) return null;
      const pick = (state: any, pid: number) => {
        let best: UIElement | null = null;
        let bestScore = Infinity;
        for (const e of state.elements ?? []) {
          const el = toElement(e, pid, win.window_id);
          if (!el || CONTAINER.test(el.role) || !inRect(el.rect, p, 4)) continue;
          if (el.rect.w > window.innerWidth * 0.5 || el.rect.h > 160 || el.rect.w < 6 || el.rect.h < 6) continue;
          // smallest real control wins; labelled text beats an unlabelled box
          const score = el.rect.w * el.rect.h * (CONTROL.test(el.role) ? 1 : 4) * (el.label ? 1 : 1.5);
          if (score < bestScore) {
            bestScore = score;
            best = el;
          }
        }
        return best;
      };
      const words = [...hint.matchAll(/[「『“"']([^」』”"']{1,40})[」』”"']/g)].map((m) => m[1].replace(/\|/g, " ").trim()).filter(Boolean);
      if (words.length) {
        const r = await readWindow(ctx.pid, win.window_id, { query: words.join("|"), max_elements: 400 });
        const hit = pick(r.state, r.pid);
        if (hit) return hit;
      }
      const r = await readWindow(ctx.pid, win.window_id, { max_elements: 1200 });
      return pick(r.state, r.pid);
    } catch (e) {
      bridge.post({ type: "log", message: `snap failed: ${String(e).slice(0, 160)}` });
      return null;
    }
  };

  /** Remember an element under a fresh id the tutor can use. */
  const register = (el: UIElement) => {
    const id = `e${elements.current.size + 1}`;
    elements.current.set(id, el);
    return id;
  };

  const findUI = async (query: string) => {
    const ctx = contextRef.current;
    if (!ctx.cua) throw new Error("UI elements can't be read on this Mac (no accessibility driver). Use screenshot coordinates.");
    if (!ctx.pid) throw new Error("Don't know which app the learner is in; use screenshot coordinates.");
    const shot = shotRef.current;
    const win = (await windowsOf(ctx.pid)).find((w: any) => w.bounds.width > 120);
    if (!win) throw new Error(`${ctx.app ?? "That app"} has no visible window.`);
    const { state, pid } = await readWindow(ctx.pid, win.window_id, { query, max_elements: 60 });
    elements.current.clear();
    const toImg = (v: number, axis: "x" | "y") =>
      Math.round((v * (axis === "x" ? shot?.imageW ?? window.innerWidth : shot?.imageH ?? window.innerHeight)) / (axis === "x" ? window.innerWidth : window.innerHeight));
    const lines: string[] = [];
    for (const e of state.elements ?? []) {
      if (e.role === "AXWindow" || e.role === "AXWebArea") continue;
      const el = toElement(e, pid, win.window_id);
      if (!el || (!el.label && !CONTROL.test(el.role))) continue;
      const { rect, label } = el;
      const id = register(el);
      lines.push(`${id} ${el.role} "${label}" at (${toImg(rect.x, "x")},${toImg(rect.y, "y")} ${toImg(rect.w, "x")}×${toImg(rect.h, "y")})`);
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

  /**
   * Right before acting: is the screen still the one the tutor's last screenshot showed?
   * Returns why not (the learner switched app/tab, or the area around the target changed), or null.
   * Takes a fresh screenshot either way, so the tutor's next view is current.
   */
  const screenChanged = async (at: { x: number; y: number } | null) => {
    const before = shotRef.current;
    const was = shotCtx.current;
    await look();
    const now = shotRef.current!;
    const is = shotCtx.current;
    const where = (c: ScreenContext) => `${c.app ?? "an unknown app"}${c.windowTitle ? ` ("${c.windowTitle}")` : ""}`;
    if (was.pid !== is.pid || (was.windowTitle ?? "") !== (is.windowTitle ?? "")) return `the learner is now in ${where(is)}, not ${where(was)}`;
    if (before && at) {
      let diff = 0, n = 0;
      for (const dy of [-36, 0, 36])
        for (const dx of [-36, 0, 36]) {
          diff += Math.abs(before.lumAt(at.x + dx, at.y + dy) - now.lumAt(at.x + dx, at.y + dy));
          n++;
        }
      if (diff / n > 0.08) return "the screen around the target looks different from your last screenshot";
    }
    return null;
  };

  /** Show what Claude is about to do and wait for the learner's yes ("全部允许" covers what the learner asked for). */
  const approve = (x: number, y: number, label: string) => {
    if (trustAllRef.current && helpAsked.current) return Promise.resolve(true);
    setActivity("等你确认…");
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => done(false), 60_000);
      const done = (v: boolean) => {
        clearTimeout(timer);
        setAsk(null);
        resolve(v);
      };
      setAsk({ x, y, label, resolve: done });
    });
  };

  const markStep = (n: number, status: StepState["status"], title?: string) =>
    setSteps((ss) => {
      const out = [...ss];
      while (out.length < n) out.push({ title: `第 ${out.length + 1} 步`, status: "todo" });
      const i = n - 1;
      out[i] = { title: title?.trim() || out[i].title, status };
      // Starting a step means the earlier ones are behind us.
      if (status === "doing") for (let j = 0; j < i; j++) if (out[j].status === "todo" || out[j].status === "doing") out[j] = { ...out[j], status: "done" };
      return out;
    });

  const runTool = async (callId: string, name: string, args: Record<string, unknown>) => {
    type C = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
    const reply = (content: C[], isError = false) => bridge.post({ type: "core", payload: { type: "tool.result", callId, content, isError } });
    const text = (t: string) => reply([{ type: "text", text: t }]);
    try {
      if (!session.current || phaseRef.current !== "running") return reply([{ type: "text", text: "The learner closed the lesson." }], true);
      const num = (k: string) => Number(args[k]) || 0;
      const scale = () => {
        const shot = shotRef.current;
        if (!shot) throw new Error("No screenshot yet; call look first.");
        return { shot, sx: window.innerWidth / shot.imageW, sy: window.innerHeight / shot.imageH };
      };

      if (name === "progress") {
        const n = Math.max(1, Math.round(num("step")) || 1);
        const status = String(args.status ?? "doing");
        const title = typeof args.title === "string" ? args.title : undefined;
        if (status === "finished") {
          markStep(n, "done", title);
          setSteps((ss) => ss.map((s) => (s.status === "skipped" ? s : { ...s, status: "done" })));
          clearScreen();
          setPhase("finished");
          return text("Marked the tutorial as finished. Congratulate the learner in one short line.");
        }
        markStep(n, status === "done" || status === "skipped" ? status : "doing", title);
        return text(`Step ${n}: ${status}.`);
      }
      if (name === "find_ui") {
        setActivity("找一下…");
        return text(await findUI(String(args.query ?? "")));
      }
      if (name === "look") {
        setActivity("看一眼…");
        return reply((await look()).content);
      }
      if (name === "scroll") {
        const { sx, sy } = scale();
        setActivity(num("dy") >= 0 ? "往下翻…" : "往上翻…");
        clearScreen(); // everything drawn was pinned to the old scroll position
        await bridge.scroll(num("x") * sx, num("y") * sy, num("dy") * sy);
        await new Promise((r) => setTimeout(r, 450)); // let momentum settle
        return reply([{ type: "text", text: "Scrolled; earlier drawings were cleared." }, ...(await look()).content]);
      }
      if (name === "open_url") {
        const url = String(args.url ?? "").trim();
        if (!/^https?:\/\//i.test(url)) throw new Error("open_url takes an http(s) address.");
        let host = url;
        try {
          host = new URL(url).host;
        } catch {}
        const r = panelRef.current?.getBoundingClientRect();
        const ok = await approve(r ? r.x + 24 : window.innerWidth / 2, r ? r.bottom + 20 : 120, `打开 ${host}`);
        if (!ok) {
          setActivity(undefined);
          return text("The learner declined (or didn't answer). Don't retry; tell them the address so they can open it themselves.");
        }
        setActivity("打开网页…");
        clearScreen();
        await bridge.openURL(url);
        await new Promise((r) => setTimeout(r, 2500));
        elements.current.clear();
        return reply([{ type: "text", text: `Opened ${url}.` }, ...(await look()).content]);
      }
      if (name === "click" || name === "type") {
        const { sx, sy } = scale();
        let el = element(args.element);
        const hasPoint = args.x !== undefined && args.y !== undefined;
        if (name === "click" && !el && !hasPoint) throw new Error("click needs an element id or x/y");
        // A pixel guess snaps to the real control under it (exact frame, and a token for background delivery).
        if (!el && hasPoint) el = await snapAt({ x: num("x") * sx, y: num("y") * sy }, String(args.label ?? args.text ?? ""));
        const x = el ? el.rect.x + el.rect.w / 2 : hasPoint ? num("x") * sx : window.innerWidth / 2;
        const y = el ? el.rect.y + el.rect.h / 2 : hasPoint ? num("y") * sy : window.innerHeight / 2;
        const label = name === "click" ? String(args.label ?? "点这里") : `输入「${String(args.text ?? "").slice(0, 40)}」${args.submit ? " 并回车" : ""}`;
        if (!(await approve(x, y, label))) {
          setActivity(undefined);
          return text("The learner declined (or didn't answer). Don't retry; point at it with guide_step and let them do it.");
        }
        // Never act on a screen that moved on: the learner may have switched apps, tabs or pages meanwhile.
        const moved = await screenChanged(el || hasPoint ? { x, y } : null);
        if (moved) {
          setActivity(undefined);
          bridge.post({ type: "log", message: `refused ${name}: ${moved}` });
          return reply([
            { type: "text", text: `Did NOT ${name}: ${moved}. Don't act now. If they left the tutorial's app or page, ask them in one short line to come back, then look again and find the target afresh (find_ui) before any action.` },
            ...(await look()).content,
          ]);
        }
        setActivity(name === "click" ? "点一下…" : "输入中…");
        clearScreen(); // the screen is about to change under the drawings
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
            await bridge.click(x, y);
            if (name === "type") await bridge.type(String(args.text ?? ""), Boolean(args.submit));
            how = " (with the real mouse/keyboard)";
          }
        } else if (name === "click") await bridge.click(x, y);
        else {
          // Into whatever has focus. Accessibility insertion first (exact, IME-proof); real keystrokes if that can't.
          const ctx = contextRef.current;
          let done = false;
          if (ctx.cua && ctx.pid) {
            try {
              const r = await bridge.cua("type_text", { pid: ctx.pid, text: String(args.text ?? "") });
              done = !cuaNoEffect(r);
              if (done && args.submit) await bridge.cua("press_key", { pid: ctx.pid, key: "return" });
            } catch {
              done = false;
            }
          }
          if (!done) await bridge.type(String(args.text ?? ""), Boolean(args.submit));
          how = done ? " (into the focused field)" : " (with the real keyboard)";
        }
        // Element ids stay: Cua refuses a token whose element is gone, and we fall back to pixels then.
        await new Promise((r) => setTimeout(r, 900)); // let the app react
        return reply([{ type: "text", text: (name === "click" ? "Clicked" : "Typed") + how + "." }, ...(await look()).content]);
      }
      if (name === "sketch") {
        const { shot } = scale();
        if (args.clear) clearScreen();
        const els = ((Array.isArray(args.elements) ? args.elements : []) as Record<string, unknown>[]).map((e) => {
          const el = element(e.element);
          return { ...(e as El), target: el?.rect } as El;
        });
        if (!els.length) throw new Error("sketch needs at least one element");
        setActivity("画一下…");
        board.current?.add(els, { imageW: shot.imageW, imageH: shot.imageH, lumAt: shot.lumAt });
        return text(`Drew ${els.length} element${els.length === 1 ? "" : "s"} on the screen.`);
      }
      if (name === "guide_step") return reply(await guideStep(args, num, scale));
      reply([{ type: "text", text: `Unknown tool ${name}` }], true);
    } catch (e) {
      setActivity(undefined);
      const message = e instanceof Error ? e.message : String(e);
      bridge.post({ type: "log", message: `tool ${name} failed: ${message}` });
      reply([{ type: "text", text: message }], true);
    }
  };

  /** One step on screen; resolves with what the learner did. */
  const guideStep = async (
    args: Record<string, unknown>,
    num: (k: string) => number,
    scale: () => { shot: Shot; sx: number; sy: number },
  ) => {
    const { shot, sx, sy } = scale();
    const action = (["click", "double_click", "right_click", "type", "drag", "key"].includes(String(args.action)) ? String(args.action) : "click") as StepAction;
    const label = String(args.label ?? "点这里");
    const n = Math.max(1, Math.round(num("n")) || 1);
    let el = element(args.element);
    const hasPoint = args.x !== undefined && args.y !== undefined;
    if (!el && !hasPoint && action !== "key") throw new Error("guide_step needs an element id or x/y (only action \"key\" can go without a target)");
    // A pixel guess snaps to the real control under it, so the loop fits the actual button.
    let snapped = "";
    if (!el && hasPoint) {
      el = await snapAt({ x: num("x") * sx, y: num("y") * sy }, label);
      if (el) snapped = ` (snapped to ${el.role} "${el.label}", id ${register(el)})`;
    }
    const rect = el ? el.rect : hasPoint ? { x: num("x") * sx - 22, y: num("y") * sy - 22, w: 44, h: 44 } : null;
    let to: Rect | null = null;
    if (action === "drag") {
      const toEl = element(args.to_element);
      if (toEl) to = toEl.rect;
      else if (args.to_x !== undefined && args.to_y !== undefined) to = { x: num("to_x") * sx - 22, y: num("to_y") * sy - 22, w: 44, h: 44 };
      else throw new Error("A drag step needs where to drop it: to_element or to_x/to_y.");
    }
    if (args.step !== undefined) markStep(Math.max(1, Math.round(num("step"))), "doing");
    helpAsked.current = false;
    typedKeys.current = 0;
    stepTarget.current = rect ? { rect, action } : null;
    clearScreen(); // only this step on screen
    if (rect) {
      guide.current?.add(
        {
          n: String(n),
          kind: "circle",
          x: (rect.x + rect.w / 2) / sx,
          y: (rect.y + rect.h / 2) / sy,
          w: rect.w / sx,
          h: rect.h / sy,
          label,
          to: to ? { x: (to.x + to.w / 2) / sx, y: (to.y + to.h / 2) / sy, w: to.w / sx, h: to.h / sy } : undefined,
        },
        guideCtx(shot),
      );
    }
    setActivity(undefined);
    setWaiting(true);
    bridge.post({ type: "watchUser", on: true });
    const wait = () =>
      new Promise<Outcome>((resolve) => {
        const timer = setTimeout(() => resolve({ kind: "timeout" }), STEP_WAIT_MS);
        stepWait.current = (o) => {
          clearTimeout(timer);
          resolve(o);
        };
      });
    let outcome = await wait();
    // Scrolling to look around is fine as long as the target stayed put; if it moved, the tutor re-points.
    while (outcome.kind === "scroll" && rect) {
      const before = shotRef.current;
      await look();
      const now = shotRef.current!;
      let diff = 0, k = 0;
      for (const fy of [0.2, 0.5, 0.8])
        for (const fx of [0.2, 0.5, 0.8]) {
          const px = rect.x + rect.w * fx, py = rect.y + rect.h * fy;
          diff += Math.abs((before?.lumAt(px, py) ?? 0) - now.lumAt(px, py));
          k++;
        }
      if (diff / k > 0.06) break;
      outcome = await wait();
    }
    stepWait.current = null;
    stepTarget.current = null;
    setWaiting(false);
    bridge.post({ type: "watchUser", on: false });
    bridge.post({ type: "log", message: `step ${n} (${action}${el ? `, ${el.role}` : rect ? ", pixels" : ""}): ${outcome.kind}${"keys" in outcome ? ` ${outcome.keys}` : ""}` });
    if (outcome.kind === "cancel") throw new Error("The learner closed the lesson.");
    if (outcome.kind === "timeout") {
      return [{ type: "text" as const, text: `The learner hasn't done step ${n} yet (3 min). Encourage them in a sentence or ask if they're stuck, then call guide_step again.` }];
    }
    if (outcome.kind === "question") {
      freshSay.current = true;
      return [{ type: "text" as const, text: `The learner asked (instead of doing step ${n}): "${outcome.text}". Answer in a sentence or two, then show the step again with guide_step (or adapt it if the question shows the plan doesn't fit their screen).` }];
    }
    if (outcome.kind === "doit") {
      helpAsked.current = true;
      setAsked(undefined);
      freshSay.current = true;
      return [{ type: "text" as const, text: `The learner pressed "帮我做" (do it for me) on step ${n}${snapped}. Do this step for them now with click / type / open_url (each action is approved by them), then mark it done and continue with the next step.` }];
    }
    if (outcome.kind === "skip") {
      setAsked(undefined);
      freshSay.current = true;
      if (args.step !== undefined) markStep(Math.max(1, Math.round(num("step"))), "skipped");
      return [{ type: "text" as const, text: `The learner skipped step ${n}. Mark it skipped with progress and go on to the next step.` }];
    }
    setActivity("看一眼…");
    setAsked(undefined);
    freshSay.current = true;

    const img = (p: Pt) => `(${Math.round(p.x / sx)},${Math.round(p.y / sy)})`;
    const onTarget = (p: Pt) => !!rect && inRect(rect, p, 14);
    const where = rect ? `; the target was at ${img({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 })}` : "";
    let hit = false;
    let result: string;
    switch (outcome.kind) {
      case "return":
        hit = true;
        result = `The learner pressed Return (step ${n}).`;
        break;
      case "click": {
        const count = outcome.count ?? 1;
        const what = count >= 2 ? "double-clicked" : "clicked";
        hit = onTarget(outcome) && (action !== "double_click" || count >= 2);
        result = onTarget(outcome)
          ? `The learner ${what} the target (step ${n})${action === "double_click" && count < 2 ? ", but only once: a double-click was needed" : ""}.`
          : `The learner ${what} somewhere else, at ${img(outcome)} in screenshot pixels${where}. Look at what happened, then gently point them to the right place.`;
        break;
      }
      case "rightclick":
        hit = onTarget(outcome);
        result = hit ? `The learner right-clicked the target (step ${n}); a context menu is probably open.` : `The learner right-clicked at ${img(outcome)}${where}. Look at what opened.`;
        break;
      case "drag": {
        const fromOk = onTarget(outcome.from);
        const toOk = !!to && inRect(to, outcome.to, 24);
        hit = action === "drag" ? fromOk && toOk : false;
        result = `The learner dragged from ${img(outcome.from)} to ${img(outcome.to)}${action === "drag" ? (hit ? " — from the target to the drop spot, as asked" : fromOk ? ", but dropped it somewhere else" : ", but didn't start on the target") : ""}. Check the screenshot whether that did the step.`;
        break;
      }
      case "keys":
        hit = action === "key" || action === "type";
        result = `The learner pressed ${outcome.keys} (step ${n}). Check the screenshot whether that did the step.`;
        break;
      default:
        result = `The learner scrolled and the target moved (step ${n}). Point at it again where it is now.`;
    }
    if (typedKeys.current > 0) result += ` (They typed ${typedKeys.current} key${typedKeys.current === 1 ? "" : "s"} during this step.)`;
    if (hit && rect) guide.current?.tick(); // they got it: a check mark, gone with the next look
    await new Promise((r) => setTimeout(r, hit ? 700 : 450)); // let the app react
    clearScreen();
    elements.current.clear();
    if (hit && outcome.kind !== "drag") result += " Check the screenshot that it worked, then continue.";
    return [{ type: "text" as const, text: result }, ...(await look()).content];
  };

  // ---------- core events ----------

  const onCore = (m: CoreToShell) => {
    if (m.type === "log") return console.info("[core]", m.message);
    if (m.type === "ready") return;
    if (m.type === "tool.call") return void runTool(m.callId, m.name, m.args);
    if (m.sessionId && m.sessionId !== session.current) return;
    switch (m.type) {
      case "delta":
        if (m.turnId !== turnRef.current) return;
        setActivity(undefined);
        if (freshSay.current) {
          freshSay.current = false;
          setSay(m.text.replace(/^\s+/, ""));
        } else setSay((s) => s + m.text);
        break;
      case "turn.done":
        if (m.turnId === turnRef.current) {
          setBusy(false);
          setActivity(undefined);
        }
        break;
      case "error":
        if (m.turnId && m.turnId !== turnRef.current) return;
        setBusy(false);
        setActivity(undefined);
        setError({ message: m.message });
        break;
    }
  };

  // ---------- demo: `bun run dev` → /?demo (a running lesson) or /?demo=consent, to judge the visuals without the app ----------

  const runDemo = async () => {
    // ?demo[=consent|ask|noboard]&tick  (more scenes: drop a screenshot in public/demo and add it here; don't ship third-party screenshots)
    const q = new URLSearchParams(location.search);
    const scenes = {
      code: { src: "./demo/dark.png", lesson: "new-folder.md", done: 1, target: { x: 224, y: 404, w: 110, h: 26 }, label: "点这里", say: "在屏幕最上面的菜单栏里点 **文件**，然后选 **新建文件夹**。", board: true },
    };
    const sc = scenes[(q.get("bg") ?? "code") as keyof typeof scenes] ?? scenes.code;
    if (location.search.includes("record")) {
      // ?demo=record: the review sheet after a made-up recording on the demo screenshot
      document.body.style.background = `url(${sc.src}) center / 100% 100% no-repeat`;
      const shot = sc.src;
      setRec({
        initial: [
          { kind: "click", app: "Code", at: { x: 213, y: 396 }, count: 1, element: { role: "AXStaticText", label: "normalize", frame: { x: 171, y: 386, w: 84, h: 20 } }, shot },
          { kind: "click", app: "Code", at: { x: 213, y: 396 }, count: 2, element: { role: "AXStaticText", label: "normalize", frame: { x: 171, y: 386, w: 84, h: 20 } }, shot },
          { kind: "click", app: "Code", at: { x: 120, y: 18 }, element: { role: "AXTextField", label: "搜索", frame: { x: 12, y: 6, w: 220, h: 24 } }, shot },
          { kind: "typed", app: "Code", element: { role: "AXTextField", label: "搜索", value: "fetchUser", frame: { x: 12, y: 6, w: 220, h: 24 } }, shot },
          { kind: "submit", app: "Code" },
          { kind: "drag", app: "Finder", at: { x: 240, y: 420 }, to: { x: 640, y: 640 }, element: { role: "AXImage", label: "报告.pdf" }, toElement: { role: "AXImage", label: "归档", frame: { x: 600, y: 610, w: 90, h: 70 } }, shot },
          { kind: "keys", app: "Finder", keys: "⇧⌘N", shot },
        ].filter((e) => !q.has("only") || e.kind === q.get("only")) as RecEvent[],
      });
      return;
    }
    const src = sc.src;
    document.body.style.background = `url(${src}) center / 100% 100% no-repeat`;
    const W = window.innerWidth, H = window.innerHeight;
    const img = new Image();
    await new Promise<void>((ok, fail) => {
      img.onload = () => ok();
      img.onerror = () => fail(new Error("demo image"));
      img.src = src;
    });
    const { lumAt, busyIn } = samplers(img);
    const sample = await (await fetch(`./lessons/${sc.lesson}`)).text();
    const l = parseLesson(sample, "example.com");
    lessonRef.current = l;
    setLesson(l);
    if (location.search.includes("consent")) {
      setSteps(l.steps.map((title) => ({ title, status: "todo" })));
      setPhase("consent");
      return;
    }
    setSteps(l.steps.map((title, i) => ({ title, status: i < sc.done ? "done" : i === sc.done ? "doing" : "todo" })));
    setPhase("running");
    setSay(sc.say);
    setWaiting(true);
    const shot = { images: [], imageW: W, imageH: H, lumAt, busyIn };
    guide.current!.setOrigin(W * 0.5, H * 0.8);
    const target = sc.target;
    const drop = q.has("drag") ? { x: 760, y: 620, w: 160, h: 40 } : undefined; // ?demo&drag: a drag step
    guide.current!.add({ n: "2", kind: "circle", x: target.x + target.w / 2, y: target.y + target.h / 2, w: target.w, h: target.h, label: drop ? "拖到这里" : sc.label, to: drop }, guideCtx(shot));
    if (sc.board && !location.search.includes("noboard")) board.current!.add(
      [
        { type: "text", x: 600, y: 452, text: "新文件夹会出现在这里", color: "claude" },
        { type: "arrow", points: [[594, 466], [346, 424]], bend: -0.15 },
      ],
      { imageW: W, imageH: H, lumAt },
    );
    if (q.has("tick")) {
      await new Promise((r) => setTimeout(r, 3200));
      guide.current!.tick();
    }
    if (location.search.includes("ask")) {
      await new Promise((r) => setTimeout(r, 1500));
      setTrustAll(true);
      setAsk({ x: target.x + target.w / 2, y: target.y + target.h / 2, label: `点「${sc.label.replace(/^点/, "")}」`, resolve: () => {} });
    }
  };

  useEffect(() => {
    guide.current = new Guide(guideLayer.current!);
    board.current = new Board(boardLayer.current!);
    board.current.fly = (p) => guide.current!.fly(p);
    const onLayout = () => reportRects.current();
    guide.current.onLayout = onLayout;
    board.current.onLayout = onLayout;
    // Labels and drawings can be dragged: the overlay takes the whole mouse while they move.
    const onDrag = (active: boolean) => {
      dragging.current = active;
      if (active) bridge.post({ type: "interactive", mode: "all" });
      else reportRects.current();
    };
    guide.current.onDrag = onDrag;
    board.current.onDrag = onDrag;
    if (!bridge.available && location.search.includes("demo")) void runDemo().catch((e) => console.log("[demo] failed", String(e), e?.stack));
    const onOwnUI = (p: Pt) =>
      [panelRef.current, askEl.current].some((el) => {
        const r = el?.getBoundingClientRect();
        return !!r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
      });
    const off = bridge.subscribe((m) => {
      switch (m.type) {
        case "lesson.open":
          return onLessonOpen(m);
        case "lesson.error":
          return console.warn("[lesson]", m.message);
        case "context":
          contextRef.current = m.context;
          return;
        case "user.click": {
          // Clicks on our own panel or approval bubble don't count as doing the step.
          if (onOwnUI(m)) return;
          // A typing step: clicking into the field is how they start, not the end of the step (Return is).
          const t = stepTarget.current;
          if (t?.action === "type" && inRect(t.rect, m, 14)) return;
          if (stepWait.current) bridge.post({ type: "log", message: `step: user clicked at ${Math.round(m.x)},${Math.round(m.y)}` });
          return stepWait.current?.({ kind: "click", x: m.x, y: m.y, count: m.count });
        }
        case "user.rightclick":
          if (onOwnUI(m)) return;
          return stepWait.current?.({ kind: "rightclick", x: m.x, y: m.y });
        case "user.drag":
          if (onOwnUI(m.from)) return;
          return stepWait.current?.({ kind: "drag", from: m.from, to: m.to });
        case "user.return":
          return stepWait.current?.({ kind: "return" });
        case "user.keys": {
          const t = stepTarget.current;
          // While typing: Tab moves on (the field is done); editing shortcuts are part of typing.
          if (t?.action === "type") {
            if (/^⇧?Tab$/.test(m.keys)) return stepWait.current?.({ kind: "return" });
            if (/^⌘[ACVXZ]$|^⇧⌘Z$|^⌘(←|→|Delete)$/.test(m.keys)) return;
          }
          return stepWait.current?.({ kind: "keys", keys: m.keys });
        }
        case "user.typed":
          if (stepWait.current) typedKeys.current += m.count;
          return;
        case "user.scroll":
          return stepWait.current?.({ kind: "scroll" });
        case "record.state":
          if (!m.on) return; // the recorder itself handles the stop
          if (phaseRef.current !== "idle") close();
          applyScreen({ cursor: m.cursor ?? { x: 0, y: 0 }, insets: m.insets, origin: m.origin, context: m.context });
          clearScreen();
          setRec({});
          return;
        case "focus.ok":
          return;
        case "core":
          return onCore(m.payload);
      }
    });
    // ⌃-click is a right-click on macOS; never show a context menu over the screen.
    const noMenu = (e: Event) => e.preventDefault();
    document.addEventListener("contextmenu", noMenu);
    bridge.post({ type: "ready" });
    return () => {
      off();
      document.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  // ---------- where the overlay takes the mouse ----------

  useLayoutEffect(() => {
    if (phase === "idle") {
      reportRects.current = () => {};
      if (!rec) bridge.post({ type: "interactive", mode: "none" }); // the recorder reports its own areas
      return;
    }
    const el = panelRef.current;
    if (!el) return;
    const report = () => {
      if (dragging.current) return;
      const rects: Rect[] = [];
      for (const n of [panelRef.current, askEl.current]) {
        const r = n?.getBoundingClientRect();
        if (r) rects.push({ x: r.x, y: r.y, w: r.width, h: r.height });
      }
      rects.push(...(guide.current?.hitRects() ?? []), ...(board.current?.hitRects() ?? []));
      bridge.post({ type: "interactive", mode: "rects", rects });
    };
    reportRects.current = () => requestAnimationFrame(report);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phase, ask, rec]);

  /** Try a just-recorded tutorial right away, as a learner would. */
  const tryRecorded = (markdown: string) => {
    setRec(null);
    bridge.post({ type: "focus", on: false });
    onLessonOpen({
      type: "lesson.open",
      text: markdown,
      source: "你刚录的",
      trusted: true,
      cursor: cursor.current,
      origin: originRef.current,
      insets: insetsRef.current,
      context: contextRef.current,
    });
  };

  return (
    <>
      <div ref={boardLayer} className="board-layer" />
      {rec && phase === "idle" && <Recorder initial={rec.initial} onClose={() => setRec(null)} onTry={tryRecorded} />}
      <div ref={guideLayer} className="guide-layer" />

      {ask && (
        <>
          <div className="act-target" style={{ left: ask.x, top: ask.y }} />
          <div
            ref={askEl}
            className="act-ask"
            style={{
              left: Math.min(Math.max(ask.x + 22, 12), window.innerWidth - 360),
              top: Math.min(Math.max(ask.y + 22, insetsRef.current.top + 12), window.innerHeight - insetsRef.current.bottom - 60),
            }}
          >
            <span className="act-label">{ask.label}</span>
            <button className="act-yes" onClick={() => ask.resolve(true)}>
              确认
            </button>
            <button
              className="act-all"
              onClick={() => {
                setTrustAll(true);
                ask.resolve(true);
              }}
              title="这个教程里，你让它帮忙时直接点击、输入、打开网页，不再逐个确认（不会碰密码和付款）"
            >
              全部允许
            </button>
            <button className="act-no" onClick={() => ask.resolve(false)} aria-label="不要">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </>
      )}

      {lesson && phase !== "idle" && (
        <Panel
          ref={panelRef}
          phase={phase}
          lesson={lesson}
          steps={steps}
          say={say}
          asked={asked}
          activity={activity}
          busy={busy}
          waiting={waiting}
          error={error}
          trustAll={trustAll}
          onTrustAll={setTrustAll}
          onStart={() => void start()}
          onClose={close}
          onDoIt={() => stepWait.current?.({ kind: "doit" })}
          onSkip={() => stepWait.current?.({ kind: "skip" })}
          onAsk={onAsk}
          onWantKeyboard={() => bridge.post({ type: "focus", on: true })}
          onOpenSettings={() => bridge.post({ type: "openPermissionSettings" })}
          onDrag={(active) => {
            dragging.current = active;
            if (active) bridge.post({ type: "interactive", mode: "all" });
            else reportRects.current();
          }}
          onMoved={() => reportRects.current()}
        />
      )}
    </>
  );
}
