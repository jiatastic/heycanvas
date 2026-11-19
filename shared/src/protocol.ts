// Messages between a platform shell (mac/, later windows/) and the core (core/).
// Transport: one JSON object per line over the core's stdin/stdout.
// The web UI builds the ShellToCore payloads; the shell only relays them.
// The shell <-> web UI messages extend these in web/src/protocol.ts.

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
  /** A lesson is about to start: start (prewarm) an agent process for this session. */
  | { type: "session.open"; sessionId: string }
  | {
      type: "ask";
      sessionId: string;
      turnId: string;
      question: string;
      images: ImagePart[];
      context?: ScreenContext;
    }
  /** Abort the in-flight turn but keep the session. */
  | { type: "cancel"; sessionId: string }
  /** Answer to a tool.call (the agent using heycanvas's MCP tools). */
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
  /** The agent called one of heycanvas's MCP tools (look / scroll / draw); the web UI runs it. */
  | { type: "tool.call"; callId: string; name: string; args: Record<string, unknown> };
