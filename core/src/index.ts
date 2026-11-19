import { ClaudeSession, setTutorMcp } from "./claude";
import { startMcpServer, type ToolContent } from "./mcp";
import type { CoreToShell, ShellToCore } from "@heycanvas/shared/protocol";

const VERSION = "0.1.0";
const sessions = new Map<string, ClaudeSession>();

function send(msg: CoreToShell) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function log(message: string) {
  send({ type: "log", message });
}

function openSession(sessionId: string): ClaudeSession | null {
  const existing = sessions.get(sessionId);
  if (existing) return existing;
  try {
    const s = new ClaudeSession(sessionId, {
      onDelta: (turnId, text) => send({ type: "delta", sessionId, turnId, text }),
      onDone: (turnId) => send({ type: "turn.done", sessionId, turnId }),
      onError: (turnId, message) => send({ type: "error", sessionId, turnId, message }),
      log,
    });
    sessions.set(sessionId, s);
    return s;
  } catch (e) {
    send({ type: "error", sessionId, message: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

// ---------- heycanvas MCP: the tutor's eyes and hands on the screen ----------
const pendingTools = new Map<string, (r: { content: ToolContent[]; isError?: boolean }) => void>();
let callSeq = 0;
const mcp = startMcpServer((name, args) => {
  const callId = `t${++callSeq}`;
  return new Promise((resolve) => {
    // guide_step waits for the learner (~3 min); approvals wait up to 60s.
    const limit = name === "guide_step" ? 200_000 : name === "click" || name === "type" || name === "open_url" ? 90_000 : 30_000;
    const timer = setTimeout(() => {
      pendingTools.delete(callId);
      resolve({ content: [{ type: "text", text: "heycanvas didn't answer in time (the lesson may have been closed)." }], isError: true });
    }, limit);
    pendingTools.set(callId, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    send({ type: "tool.call", callId, name, args });
  });
});
setTutorMcp(mcp.url);

function handle(msg: ShellToCore) {
  switch (msg.type) {
    case "tool.result": {
      const done = pendingTools.get(msg.callId);
      pendingTools.delete(msg.callId);
      done?.({ content: msg.content, isError: msg.isError });
      break;
    }
    case "session.open":
      openSession(msg.sessionId);
      break;
    case "ask": {
      const s = openSession(msg.sessionId);
      if (!s) {
        send({ type: "error", sessionId: msg.sessionId, turnId: msg.turnId, message: "无法启动 Claude Code" });
        return;
      }
      s.ask(msg.turnId, msg.question, msg.images, msg.context);
      break;
    }
    case "cancel":
      sessions.get(msg.sessionId)?.cancel();
      break;
    case "session.close":
      sessions.get(msg.sessionId)?.close();
      sessions.delete(msg.sessionId);
      break;
  }
}

function shutdown() {
  mcp.stop();
  for (const s of sessions.values()) s.close();
  sessions.clear();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

send({ type: "ready", version: VERSION });

// Bun exposes stdin as an async iterator of lines via `console`.
for await (const line of console) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  try {
    handle(JSON.parse(trimmed) as ShellToCore);
  } catch (e) {
    log(`bad message: ${e instanceof Error ? e.message : String(e)}`);
  }
}
// stdin closed: the shell is gone.
shutdown();
