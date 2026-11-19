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

/** Where the overlay is and what the user is in. */
export type ScreenInfo = {
  context?: ScreenContext;
  insets?: Insets;
  cursor: { x: number; y: number };
  /** This display's top-left in global coordinates (Cua element frames are global). */
  origin?: { x: number; y: number };
};

export type NativeToWeb =
  /** A tutorial was opened (heycanvas:// link, file, or a built-in sample). `source` is what to show as its origin. */
  | ({ type: "lesson.open"; source: string; text: string; trusted?: boolean } & ScreenInfo)
  /** A tutorial link couldn't be loaded. */
  | { type: "lesson.error"; message: string }
  /** The user switched apps (keeps find_ui pointed at the right app). */
  | { type: "context"; context: ScreenContext }
  /** A step is waiting and the user did something (points in CSS px in the overlay). Typing is counted, never read. */
  | { type: "user.click"; x: number; y: number; count?: number }
  | { type: "user.rightclick"; x: number; y: number }
  | { type: "user.drag"; from: { x: number; y: number }; to: { x: number; y: number } }
  | { type: "user.return" }
  | { type: "user.keys"; keys: string }
  | { type: "user.typed"; count: number }
  | { type: "user.scroll" }
  /** Recording a tutorial started (with the screen it's on) / stopped from the menu. */
  | ({ type: "record.state"; on: boolean } & Partial<ScreenInfo>)
  /** One recorded action: see RecEvent in recording.ts. */
  | ({ type: "record.event" } & Record<string, unknown>)
  | { type: "record.saved"; ok: boolean; path?: string; error?: string }
  /** The overlay is now the key window; DOM focus will receive typing. */
  | { type: "focus.ok" }
  | { type: "capture.result"; reqId: string; ok: true; dataUrl: string }
  | { type: "capture.result"; reqId: string; ok: false; error: string; permission?: boolean }
  | { type: "scroll.result" | "click.result" | "type.result" | "open.result"; reqId: string; ok: boolean; error?: string }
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
  /** Open an http(s) link in the user's browser. Only after the user approved it. */
  | { type: "openURL"; reqId: string; url: string }
  | { type: "core"; payload: ShellToCore }
  | { type: "openPermissionSettings" }
  /** Report the user's clicks / Return while a step waits (and only then). */
  | { type: "watchUser"; on: boolean }
  /** The recorder's 完成/取消 (the shell stops watching) and its 保存 (files written to ~/Documents/heycanvas 教程/<folder>). */
  | { type: "record.stop" }
  | { type: "record.save"; folder: string; files: ({ name: string; text: string } | { name: string; dataUrl: string })[] }
  | { type: "log"; message: string };
