export type HitRect = { x: number; y: number; w: number; h: number };
export type Insets = { top?: number; bottom?: number; left?: number; right?: number };
type Mode = "off" | "draw" | "pass";

export type NativeToWeb =
  | { type: "draw"; mode: Mode; insets?: Insets; active?: boolean }
  | { type: "display.active"; active: boolean; insets?: Insets }
  | { type: "tool.sync"; tool: string; color: string; weight: number }
  | { type: "draw.hold"; on: boolean }
  | { type: "draw.magnify"; m: number; x: number; y: number }
  | { type: "context.change"; key: string }
  | { type: "onboarding.show"; screenRecording: boolean; launchAtLogin: boolean; insets?: Insets; menuX?: number }
  | { type: "onboarding.status"; screenRecording: boolean; launchAtLogin: boolean }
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
  | { type: "onboarding.done" }
  | { type: "onboarding.requestScreenRecording" }
  | { type: "onboarding.toggleLaunchAtLogin" }
  | { type: "capture"; reqId: string }
  | { type: "pasteboard.read"; reqId: string }
  | { type: "pasteboard.write"; text?: string; image?: string }
  | { type: "board.save"; json: string }
  | { type: "board.load" }
  | { type: "file.save"; reqId: string; name: string; dataUrl: string }
  | { type: "openPermissionSettings" }
  | { type: "log"; message: string };
