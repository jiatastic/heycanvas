// Mirror of core/src/protocol.ts plus the shell <-> web messages.
// Keep in sync by hand (tiny surface).

export type ImagePart = {
  mediaType: "image/jpeg" | "image/png";
  /** base64, no data: prefix */
  data: string;
  /** pixel size; the model's <draw/> coordinates refer to the first image */
  width?: number;
  height?: number;
};

export type ScreenContext = {
  app?: string;
  bundleId?: string;
  windowTitle?: string;
  url?: string;
  /** Mouse pointer in Image-1 pixels, sent when the user didn't draw (pointing with the mouse instead). */
  pointer?: { x: number; y: number };
  /** The question was spoken and machine-transcribed (may contain recognition mistakes). */
  spoken?: boolean;
  /** Frontmost app's process id, and whether Cua Driver is available to read/drive it. */
  pid?: number;
  cua?: boolean;
};

export type ShellToCore =
  | { type: "session.open"; sessionId: string }
  | {
      type: "ask";
      sessionId: string;
      turnId: string;
      question: string;
      images: ImagePart[];
      context?: ScreenContext;
    }
  | { type: "cancel"; sessionId: string }
  /** Answer to a tool.call (the agent using Canvas's MCP tools). */
  | {
      type: "tool.result";
      callId: string;
      content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
      isError?: boolean;
    }
  | { type: "session.close"; sessionId: string };

export type CoreToShell =
  | { type: "ready"; version: string }
  | { type: "delta"; sessionId: string; turnId: string; text: string }
  | { type: "turn.done"; sessionId: string; turnId: string }
  | { type: "error"; sessionId?: string; turnId?: string; message: string }
  | { type: "log"; message: string }
  /** The agent called one of Canvas's MCP tools (look / scroll / draw); the web UI runs it. */
  | { type: "tool.call"; callId: string; name: string; args: Record<string, unknown> };

/** Shell (Swift / later C#) -> web */
/** Screen areas covered by system UI (menu bar / notch, Dock), in CSS px. */
export type Insets = { top: number; bottom: number; left: number; right: number };

/** Rect in CSS px, origin top-left of the overlay. */
export type HitRect = { x: number; y: number; w: number; h: number };

export type NativeToWeb =
  /** ⌃⌥ went down (alone). The overlay now takes the mouse. `cursor` in CSS px. */
  | { type: "hold.start"; context?: ScreenContext; insets?: Insets; cursor: { x: number; y: number } }
  /** ⌃⌥ released after `ms`, with what was said while holding (may be empty). */
  | { type: "hold.end"; ms: number; transcript?: string }
  /** Live speech while ⌃⌥ is held. */
  | { type: "voice.partial"; text: string }
  /** Voice mode: the user finished a sentence (screen info as of now). */
  | { type: "voice.utterance"; text: string; context?: ScreenContext; insets?: Insets; cursor: { x: number; y: number } }
  /** Teaching mode: the user clicked (CSS px in the overlay) / pressed Return while a step waits. */
  | { type: "user.click"; x: number; y: number }
  | { type: "user.return" }
  /** Claude started / stopped talking out loud. */
  | { type: "speaking"; on: boolean }
  | { type: "voice.level"; level: number }
  /** Another key was pressed during the hold: it was a shortcut, not for us. */
  | { type: "hold.cancel" }
  /** Menu bar "pen mode": toggle sticky drawing (double-tap ⌃⌥ does the same, detected in web). */
  | { type: "pen.toggle"; context?: ScreenContext; insets?: Insets; cursor: { x: number; y: number } }
  /** The overlay is now the key window; DOM focus will receive typing. */
  | { type: "focus.ok" }
  | { type: "capture.result"; reqId: string; ok: true; dataUrl: string }
  | { type: "capture.result"; reqId: string; ok: false; error: string; permission?: boolean }
  | { type: "scroll.result" | "click.result" | "type.result"; reqId: string; ok: boolean; error?: string }
  | { type: "cua.result"; reqId: string; ok: boolean; text: string }
  | { type: "core"; payload: CoreToShell };

/** Web -> shell */
export type WebToNative =
  | { type: "ready" }
  /** Where the overlay should take the mouse; everywhere else clicks go to the apps underneath. */
  | { type: "interactive"; mode: "none" | "all" | "rects"; rects?: HitRect[] }
  /** on: make the overlay key (to type). off: hand the keyboard back to the previous app. */
  | { type: "focus"; on: boolean }
  | { type: "capture"; reqId: string }
  /** Scroll whatever is under (x, y) CSS px by dy px (positive = down). */
  | { type: "scroll"; reqId: string; x: number; y: number; dy: number }
  /** Call a Cua Driver tool (`cua-driver call <tool> <args>`). */
  | { type: "cua"; reqId: string; tool: string; args: Record<string, unknown> }
  /** Click at (x, y) CSS px. Only after the user approved it. */
  | { type: "click"; reqId: string; x: number; y: number }
  /** Type into the focused app. Only after the user approved it. */
  | { type: "type"; reqId: string; text: string; submit: boolean }
  | { type: "core"; payload: ShellToCore }
  | { type: "openPermissionSettings" }
  /** Teaching mode: report the user's clicks / Return while a step waits (and only then). */
  | { type: "watchUser"; on: boolean }
  /** Voice mode on/off (always listening). */
  | { type: "voiceMode"; on: boolean }
  /** Claude is answering: pause listening so it doesn't hear itself. */
  | { type: "busy"; on: boolean }
  /** Read this sentence out loud (queued). */
  | { type: "speak"; text: string }
  | { type: "speak.stop" }
  | { type: "log"; message: string };
