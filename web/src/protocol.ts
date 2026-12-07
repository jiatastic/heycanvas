// The messages between the Mac shell (OverlayController.swift) and the drawing (sketch/).

/** Rect in CSS px, origin top-left of the overlay. */
export type HitRect = { x: number; y: number; w: number; h: number };
type Mode = "off" | "draw" | "pass";

/** Shell -> web */
export type NativeToWeb =
  /** Draw mode (⌥D or the menu): draw takes the mouse and the keyboard, pass leaves the drawings and gives the screen back. */
  | { type: "draw"; mode: Mode; insets?: { top?: number }; active?: boolean }
  /** Active display changed in a multi-display setup: only the active display shows the toolbar. */
  | { type: "display.active"; active: boolean; insets?: { top?: number } }
  /** Tool / ink / stroke weight changed on another display. */
  | { type: "tool.sync"; tool: string; color: string; weight: number }
  /** "Use the screen" mode: ⌥ is held, so the overlay takes the mouse and you draw over the apps (until you let go). */
  | { type: "draw.hold"; on: boolean }
  /** Trackpad pinch while drawing (NSEvent.magnification), at (x, y) CSS px. */
  | { type: "draw.magnify"; m: number; x: number; y: number }
  /** Page scrolled / window moved underneath the screen layer in pass mode: shift screen drawings by (dx, dy) CSS px. */
  | { type: "draw.scroll"; dx: number; dy: number }
  /** Active app / window / browser tab / Space changed on this display: swap the screen layer for that context. */
  | { type: "context.change"; key: string }
  | { type: "capture.result"; reqId: string; ok: true; dataUrl: string }
  | { type: "capture.result"; reqId: string; ok: false; error: string; permission?: boolean }
  /** What's on the pasteboard: a picture (data URL) or text, whichever a paste should use. */
  | { type: "pasteboard.result"; reqId: string; image?: string; text?: string }
  /** The saved board (the same text ⌘C puts on the pasteboard), or "" if there is none. */
  | { type: "board.data"; json: string }
  | { type: "file.saved"; reqId: string; ok: boolean; path?: string; error?: string };

/** Web -> shell */
export type WebToNative =
  | { type: "ready" }
  /** Draw mode changed here (a key or the toolbar). */
  | { type: "draw"; mode: Mode }
  /** Share the active tool / ink / stroke weight with the other displays. */
  | { type: "tool.sync"; tool: string; color: string; weight: number }
  /** Where the drawing toolbar is, for pass mode (only it takes the mouse). */
  | { type: "draw.rects"; rects: HitRect[] }
  /** Screen-layer scroll-following anchor: enabled when follow-scroll is on and screen has shapes. */
  | { type: "draw.anchor"; active: boolean; bounds?: HitRect }
  /** A screenshot of this display, without our overlay (freeze, export). */
  | { type: "capture"; reqId: string }
  /** Read the pasteboard (⌘V) / put text or a PNG on it (⌘C, export). */
  | { type: "pasteboard.read"; reqId: string }
  | { type: "pasteboard.write"; text?: string; image?: string }
  /** Keep the board across launches (~/Library/Application Support/heycanvas/board.json) / ask for it back. */
  | { type: "board.save"; json: string }
  | { type: "board.load" }
  /** Save an exported picture (a PNG data URL) to ~/Pictures/heycanvas. */
  | { type: "file.save"; reqId: string; name: string; dataUrl: string }
  | { type: "openPermissionSettings" }
  | { type: "log"; message: string };
