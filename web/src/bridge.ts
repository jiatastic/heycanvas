import type { NativeToWeb, WebToNative } from "./protocol";

declare global {
  interface Window {
    __native?: (m: NativeToWeb) => void;
    webkit?: { messageHandlers?: { native?: { postMessage(m: unknown): void } } };
    // WebView2 (future Windows shell)
    chrome?: {
      webview?: {
        postMessage(m: unknown): void;
        addEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
      };
    };
  }
}

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly permission = false,
  ) {
    super(message);
  }
}

type Listener = (m: NativeToWeb) => void;
const listeners = new Set<Listener>();
const pending = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>();

export const newId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

function receive(m: NativeToWeb) {
  if (m.type === "capture.result") {
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.ok) p.resolve(m.dataUrl);
    else p.reject(new CaptureError(m.error, m.permission));
    return;
  }
  if (m.type === "cua.result") {
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.ok) p.resolve(m.text);
    else p.reject(new Error(m.text.trim().slice(0, 300) || "Cua Driver failed"));
    return;
  }
  if (m.type === "scroll.result" || m.type === "click.result" || m.type === "type.result" || m.type === "open.result") {
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.ok) p.resolve("");
    else p.reject(new Error(m.error ?? "操作失败"));
    return;
  }
  listeners.forEach((l) => l(m));
}

window.__native = receive;
window.chrome?.webview?.addEventListener("message", (e) => receive(e.data as NativeToWeb));

type Act =
  | { type: "scroll"; x: number; y: number; dy: number }
  | { type: "click"; x: number; y: number }
  | { type: "type"; text: string; submit: boolean }
  | { type: "openURL"; url: string };

function act(a: Act): Promise<void> {
  if (!bridge.available) return Promise.reject(new Error("不在 heycanvas app 里运行"));
  const reqId = newId();
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve: () => resolve(), reject });
    bridge.post({ ...a, reqId } as WebToNative);
    setTimeout(() => {
      if (pending.delete(reqId)) reject(new Error("操作超时"));
    }, 8_000);
  });
}

export const bridge = {
  available: Boolean(window.webkit?.messageHandlers?.native || window.chrome?.webview),

  post(m: WebToNative) {
    const mac = window.webkit?.messageHandlers?.native;
    if (mac) return mac.postMessage(m);
    const win = window.chrome?.webview;
    if (win) return win.postMessage(m);
    console.debug("[bridge:no-native]", m);
  },

  subscribe(l: Listener) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },

  /** Scroll the app under (x, y) CSS px; resolves when the scroll events have been sent. */
  scroll: (x: number, y: number, dy: number) => act({ type: "scroll", x, y, dy }),
  /** Click at (x, y) CSS px (after the user approved). */
  click: (x: number, y: number) => act({ type: "click", x, y }),
  /** Type into the focused app (after the user approved). */
  type: (text: string, submit: boolean) => act({ type: "type", text, submit }),
  /** Open a link in the user's browser (after the user approved). */
  openURL: (url: string) => act({ type: "openURL", url }),

  /** Call a Cua Driver tool; resolves with its parsed JSON output. */
  cua(tool: string, args: Record<string, unknown>): Promise<any> {
    if (!bridge.available) return Promise.reject(new Error("不在 heycanvas app 里运行"));
    const reqId = newId();
    return new Promise((resolve, reject) => {
      pending.set(reqId, {
        resolve: (text) => {
          try {
            resolve(JSON.parse(text));
          } catch {
            resolve({ text });
          }
        },
        reject,
      });
      bridge.post({ type: "cua", reqId, tool, args: { ...args, session: "heycanvas" } });
      setTimeout(() => {
        if (pending.delete(reqId)) reject(new Error("Cua Driver didn't answer in time"));
      }, 15_000);
    });
  },

  /** Ask the shell for a screenshot of this display, without our overlay. */
  capture(): Promise<string> {
    if (!bridge.available) return Promise.reject(new CaptureError("不在 heycanvas app 里运行，无法截图"));
    const reqId = newId();
    return new Promise((resolve, reject) => {
      pending.set(reqId, { resolve, reject });
      bridge.post({ type: "capture", reqId });
      setTimeout(() => {
        if (pending.delete(reqId)) reject(new CaptureError("截图超时"));
      }, 10_000);
    });
  },
};
