import type { NativeToWeb, WebToNative } from "./protocol";

declare global {
  interface Window {
    __native?: (m: NativeToWeb) => void;
    webkit?: { messageHandlers?: { native?: { postMessage(m: unknown): void } } };
  }
}

/** web <-> the Mac shell: `window.webkit.messageHandlers.native` out, `window.__native(msg)` in. */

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

function settle(reqId: string, f: (p: { resolve: (v: string) => void; reject: (e: Error) => void }) => void) {
  const p = pending.get(reqId);
  if (!p) return;
  pending.delete(reqId);
  f(p);
}

function receive(m: NativeToWeb) {
  if (m.type === "capture.result") return settle(m.reqId, (p) => (m.ok ? p.resolve(m.dataUrl) : p.reject(new CaptureError(m.error, m.permission))));
  if (m.type === "pasteboard.result") return settle(m.reqId, (p) => p.resolve(JSON.stringify({ image: m.image, text: m.text })));
  if (m.type === "file.saved") return settle(m.reqId, (p) => (m.ok ? p.resolve(m.path ?? "") : p.reject(new Error(m.error ?? "Couldn't save the picture"))));
  listeners.forEach((l) => l(m));
}

window.__native = receive;

/** Ask the shell for something and wait for its answer (or give up after ms). */
function request(m: WebToNative & { reqId: string }, ms: number, timeout: () => Error): Promise<string> {
  return new Promise((resolve, reject) => {
    pending.set(m.reqId, { resolve, reject });
    bridge.post(m);
    setTimeout(() => {
      if (pending.delete(m.reqId)) reject(timeout());
    }, ms);
  });
}

export const bridge = {
  available: Boolean(window.webkit?.messageHandlers?.native),

  post(m: WebToNative) {
    const mac = window.webkit?.messageHandlers?.native;
    if (mac) return mac.postMessage(m);
    console.debug("[bridge:no-native]", m);
  },

  subscribe(l: Listener) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },

  /** What a paste should use: a picture (data URL) or text. */
  async pasteboard(): Promise<{ image?: string; text?: string }> {
    if (!bridge.available) return {};
    const t = await request({ type: "pasteboard.read", reqId: newId() }, 5_000, () => new Error("Reading the clipboard took too long"));
    return JSON.parse(t);
  },

  /** Save a PNG (data URL) to ~/Pictures/heycanvas; resolves with where it went. */
  saveFile(name: string, dataUrl: string): Promise<string> {
    if (!bridge.available) return Promise.reject(new Error("Not running inside the heycanvas app"));
    return request({ type: "file.save", reqId: newId(), name, dataUrl }, 15_000, () => new Error("Saving took too long"));
  },

  /** A screenshot of this display, without our overlay. */
  capture(): Promise<string> {
    if (!bridge.available) return Promise.reject(new CaptureError("Not running inside the heycanvas app, so there is no screen to capture"));
    return request({ type: "capture", reqId: newId() }, 10_000, () => new CaptureError("Taking a screenshot took too long"));
  },
};
