import { bridge } from "./bridge";
import type { Rect, Shot } from "./capture";
import type { ScreenContext } from "./protocol";

/**
 * Reading other apps' controls through Cua Driver (accessibility), in overlay CSS px: the tutor's eyes for buttons
 * and fields (find_ui), and the snap that turns a pixel guess into the real control under it.
 */

export type Pt = { x: number; y: number };
/** An element found by find_ui or a snap: Cua token + where it is on this display (CSS px). */
export type UIElement = { token: string; pid: number; windowId: number; role: string; label: string; rect: Rect };

/** Accessibility roles worth pointing at: the snap prefers these over containers. */
export const CONTROL = /Button|Link|TextField|TextArea|SearchField|MenuItem|MenuBarItem|CheckBox|RadioButton|PopUp|ComboBox|Tab|Disclosure|Slider|Switch|Toggle|Cell|Row|Image|StaticText|Incrementor|ColorWell|DateField/;
/** Never a pointing target: windows, whole pages, layout containers. */
export const CONTAINER = /AXWindow|AXWebArea|AXApplication|AXScrollArea|AXSplitGroup|AXSheet|AXLayoutArea|AXBrowser|AXOutline|AXTable|AXList$|AXGroup|AXToolbar|AXTabGroup|AXSplitter|AXMenuBar$|AXMenu$/;

export const inRect = (r: Rect, p: Pt, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;

/** Cua says when an action probably did nothing (e.g. background clicks in some web views). */
export const cuaNoEffect = (r: unknown) => /no effect|not delivered|suspected_noop|refused/i.test(JSON.stringify(r ?? ""));

/** The app's on-screen windows, frontmost first (Cua: the highest z_index is in front). */
export async function windowsOf(pid: number) {
  const wins = (await bridge.cua("list_windows", { pid })).windows ?? [];
  return wins
    .filter((w: any) => w.is_on_screen !== false && (w.bounds?.width ?? 0) > 30 && (w.bounds?.height ?? 0) > 16)
    .sort((a: any, b: any) => (b.z_index ?? 0) - (a.z_index ?? 0));
}

/**
 * Read a window's elements. Sandboxed Open/Save panels are drawn for the app by a panel service with its own pid:
 * Cua refuses with the real owner, and we read that instead (actions then go to that pid too).
 */
export async function readWindow(pid: number, windowId: number, extra: Record<string, unknown>): Promise<{ state: any; pid: number }> {
  const args = { window_id: windowId, include_screenshot: false, tree_format: "elements", ...extra };
  try {
    return { state: await bridge.cua("get_window_state", { pid, ...args }), pid };
  } catch (e) {
    const owner = /owner_pid\D{0,6}(\d+)/.exec(String(e))?.[1];
    if (!owner) throw e;
    return { state: await bridge.cua("get_window_state", { pid: Number(owner), ...args }), pid: Number(owner) };
  }
}

/** A Cua element as a UIElement in overlay CSS px (`origin`: this display's top-left), or null when it's off this display or too small. */
export function toElement(e: any, pid: number, windowId: number, origin: Pt): UIElement | null {
  const f = e.frame;
  if (!f || f.w < 2 || f.h < 2) return null;
  const rect = { x: f.x - origin.x, y: f.y - origin.y, w: f.w, h: f.h };
  if (rect.x + rect.w < 0 || rect.y + rect.h < 0 || rect.x > window.innerWidth || rect.y > window.innerHeight) return null;
  const label = String(e.label ?? e.value ?? "").replace(/\s+/g, " ").slice(0, 60);
  return { token: e.element_token, pid, windowId, role: String(e.role ?? ""), label, rect };
}

/**
 * The real control under a point (overlay px): the tutor's pixel guess snaps to the button's actual frame, and to an
 * element token so acting on it works in the background. Tries the words in the label first (「保存」), then the whole
 * window. null when nothing fits (menu bar, canvases, web views without accessibility): pixels it is.
 */
export async function snapAt(p: Pt, hint: string, ctx: ScreenContext, origin: Pt): Promise<UIElement | null> {
  if (!ctx.cua || !ctx.pid) return null;
  try {
    const g = { x: p.x + origin.x, y: p.y + origin.y };
    const win = (await windowsOf(ctx.pid)).find((w: any) => inRect({ x: w.bounds.x, y: w.bounds.y, w: w.bounds.width, h: w.bounds.height }, g));
    if (!win) return null;
    const pick = (state: any, pid: number) => {
      let best: UIElement | null = null;
      let bestScore = Infinity;
      for (const e of state.elements ?? []) {
        const el = toElement(e, pid, win.window_id, origin);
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
    const words = quoted(hint);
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
}

/** The names a step's label quotes (「保存」, “Save”): what to look for first when snapping. */
export function quoted(hint: string): string[] {
  return [...hint.matchAll(/[「『“"']([^」』”"']{1,40})[」』”"']/g)].map((m) => m[1].replace(/\|/g, " ").trim()).filter(Boolean);
}

/**
 * find_ui: the front window's controls matching `query`, each registered under a short id ("e1"…), listed for the
 * tutor in screenshot pixels.
 */
export async function findUI(query: string, ctx: ScreenContext, origin: Pt, shot: Shot | null, register: (el: UIElement) => string): Promise<string> {
  if (!ctx.cua) throw new Error("UI elements can't be read on this Mac (no accessibility driver). Use screenshot coordinates.");
  if (!ctx.pid) throw new Error("Don't know which app the learner is in; use screenshot coordinates.");
  const win = (await windowsOf(ctx.pid)).find((w: any) => w.bounds.width > 120);
  if (!win) throw new Error(`${ctx.app ?? "That app"} has no visible window.`);
  const { state, pid } = await readWindow(ctx.pid, win.window_id, { query, max_elements: 60 });
  const toImg = (v: number, axis: "x" | "y") =>
    Math.round((v * (axis === "x" ? shot?.imageW ?? window.innerWidth : shot?.imageH ?? window.innerHeight)) / (axis === "x" ? window.innerWidth : window.innerHeight));
  const lines: string[] = [];
  for (const e of state.elements ?? []) {
    if (e.role === "AXWindow" || e.role === "AXWebArea") continue;
    const el = toElement(e, pid, win.window_id, origin);
    if (!el || (!el.label && !CONTROL.test(el.role))) continue;
    const { rect, label } = el;
    const id = register(el);
    lines.push(`${id} ${el.role} "${label}" at (${toImg(rect.x, "x")},${toImg(rect.y, "y")} ${toImg(rect.w, "x")}×${toImg(rect.h, "y")})`);
    if (lines.length >= 30) break;
  }
  if (!lines.length) return `No elements match "${query}" in ${ctx.app ?? "the app"} (${state.total_element_count ?? 0} elements total). Try another word, or use screenshot coordinates.`;
  return `${ctx.app ?? "App"}: ${lines.length} element(s) for "${query}" (coordinates in screenshot pixels):\n${lines.join("\n")}`;
}
