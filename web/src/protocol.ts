export type HitRect = { x: number; y: number; w: number; h: number };
type Mode = "off" | "draw" | "pass";

export type NativeToWeb =
  | { type: "draw"; mode: Mode; insets?: { top?: number }; active?: boolean }
  | { type: "display.active"; active: boolean; insets?: { top?: number } }
  | { type: "tool.sync"; tool: string; color: string; weight: number }
  | { type: "draw.hold"; on: boolean }
  | { type: "draw.magnify"; m: number; x: number; y: number }
  | { type: "context.change"; key: string }
  | { type: "capture.result"; reqId: string; ok: true; dataUrl: string }
  | { type: "capture.result"; reqId: string; ok: false; error: string; permission?: boolean }
  | { type: "pasteboard.result"; reqId: string; image?: string; text?: string }
  | { type: "board.data"; json: string }
  | { type: "file.saved"; reqId: string; ok: boolean; path?: string; error?: string };

export type WebToNative =
  | { type: "ready" }
  | { type: "draw"; mode: Mode }
  | { type: "tool.sync"; tool: string; color: string; weight: number }
  | { type: "draw.rects"; rects: HitRect[] }
  | { type: "capture"; reqId: string }
  | { type: "pasteboard.read"; reqId: string }
  | { type: "pasteboard.write"; text?: string; image?: string }
  | { type: "board.save"; json: string }
  | { type: "board.load" }
  | { type: "file.save"; reqId: string; name: string; dataUrl: string }
  | { type: "openPermissionSettings" }
  | { type: "log"; message: string };
