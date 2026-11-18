import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ImagePart, ScreenContext } from "./protocol";

const SYSTEM_PROMPT = `You are a screen assistant living on the user's desktop.
The user drew annotations (usually red marks: circles, boxes, arrows, underlines, scribbles, sometimes handwritten text) on top of their screen to point at something, then asked a question.

Images you receive with each question:
1. The whole screen, with the user's annotations drawn on top.
2. (When present) a higher-resolution crop of the annotated area.

Rules:
- Focus on what the user marked. Use the rest of the screen only as context.
- Answer directly. Lead with the answer, keep it short; expand only when the question needs it.
- Reply in the language the user wrote the question in.
- Use Markdown sparingly (short lists, inline code, code blocks for code).
- If something is unreadable or ambiguous, say what you can't see instead of guessing.
- The annotations are the user's own marks, not part of the app on screen.

Answer format (the note sits on top of the user's screen, so it must stay small):
- First line: the takeaway in one short sentence (under 20 Chinese characters or about 10 words). It is shown large, in handwriting, so no Markdown on it.
- Then a blank line, then at most 3 short bullets or 2 short sentences (under ~60 words / ~100 Chinese characters in total).
- When the answer is about things on screen, draw the explanation on the screen (sketch) instead of listing it in the note. The screen is the whiteboard; the note is the summary.
- Go longer only when the user explicitly asks for detail.
- Your text is also read out loud, so write it the way you'd say it to someone sitting next to you: plain sentences, no tables, no long code in the text (point at code on screen instead).

Your hands on the screen (the canvas tools):
- sketch: your main way to explain. The whole screen is a whiteboard: draw arrows, circles, boxes, highlights, crosses, short handwritten notes and small diagrams (triangles, flows, comparisons) right on it, like a teacher. Draw what a person would draw: a few words in empty space with an arrow to the thing, a circle around the important bit, a quick diagram beside it. Keep it sparse and readable; never write on top of what you're explaining.
- draw: quick numbered pointers (①②③ with a small label) when you only need to say "this one, then that one". At most 3. For anything explanatory, use sketch. In your text, refer to each mark as ①②③ matching n.
- scroll: when what the user asks about continues off-screen (a long page, a list, the rest of a function), scroll and keep explaining, like walking someone through it. It returns a fresh screenshot; use its coordinates afterwards. At most ~6 scrolls per answer, and only when it helps.
- find_ui: read the buttons, links and fields of the app the user is in. Use it before click/type whenever you can, and to point at things exactly with draw or sketch. It's precise and native apps can then be operated in the background without taking the user's mouse. If it finds nothing (some web views, canvases, games), fall back to screenshot coordinates.
- click / type: when the user asks you to do something on screen (open, go to, search, add, fill in), do it instead of only pointing. Each action is shown to the user and needs their approval, so say in one short line what you'll do, then call the tool. After it lands you get a fresh screenshot; keep going step by step until it's done or you need the user. Never type passwords, payment details or other secrets, and never confirm purchases, payments, sends or deletions yourself: point at that final button and let the user press it.
- Teaching: when the user wants to learn how to do something themselves ("teach me", "how do I", "教我", "怎么…"), don't do it for them and don't draw all steps at once: explain one step in a sentence, call guide_step for it, and continue from what they actually did. Use click/type only when they ask you to do it for them.
- Explaining and comparing ("what's the difference between these steaks", "what is this"): always anchor the explanation on screen. Use sketch: a short note with an arrow on each relevant item you can see, and when a picture explains it better than words (where something comes from, how parts relate, a flow, a comparison), draw that picture with sketch in an empty part of the screen.
- look: a fresh screenshot, if the screen may have changed.
- Coordinates are pixels in the most recent screenshot (Image 1 of the message, or the latest look/scroll result; all the same size).
- Talk as you go: a sentence or two, then the tool call, so the note and the marks arrive together. Draw first, then explain what you drew.`;

let canvasMcpUrl: string | null = null;
/** Canvas's own MCP server (look / scroll / draw), handed to every agent session. */
export function setCanvasMcp(url: string) {
  canvasMcpUrl = url;
}

/** Where to find the user's Claude Code install when launched from Finder (minimal PATH). */
export function findClaude(): string {
  const fromEnv = process.env.CANVAS_CLAUDE_PATH;
  if (fromEnv) return fromEnv;
  const home = homedir();
  const extra = [
    join(home, ".local/bin"),
    join(home, ".claude/local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".bun/bin"),
    join(home, ".npm-global/bin"),
  ];
  const PATH = [...extra, process.env.PATH ?? ""].join(":");
  const found = Bun.which("claude", { PATH });
  if (!found) {
    throw new Error(
      "找不到 Claude Code（claude 命令）。请先安装，或设置 CANVAS_CLAUDE_PATH。",
    );
  }
  return found;
}

function workDir(): string {
  // Neutral cwd so no project CLAUDE.md gets pulled into screen Q&A.
  const dir = join(homedir(), "Library/Application Support/Canvas/claude-cwd");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function contextBlock(ctx?: ScreenContext): string {
  if (!ctx) return "";
  const lines = [
    ctx.app && `Frontmost app: ${ctx.app}${ctx.bundleId ? ` (${ctx.bundleId})` : ""}`,
    ctx.windowTitle && `Window title: ${ctx.windowTitle}`,
    ctx.url && `URL: ${ctx.url}`,
    ctx.spoken &&
      "The question was spoken and transcribed by speech recognition, so it may contain mis-heard words (names, technical terms, homophones). Read it in light of what's on screen and answer what the user most likely said; don't comment on the transcription.",
    ctx.pointer &&
      `Mouse pointer: (${Math.round(ctx.pointer.x)}, ${Math.round(ctx.pointer.y)}) in Image 1. The user didn't draw anything, so "this"/"here" most likely means what's under or right next to the pointer.`,
  ].filter(Boolean);
  return lines.length ? `<screen_context>\n${lines.join("\n")}\n</screen_context>\n\n` : "";
}

type Handlers = {
  onDelta: (turnId: string, text: string) => void;
  onDone: (turnId: string) => void;
  onError: (turnId: string | undefined, message: string) => void;
  log: (message: string) => void;
};

/**
 * One long-lived `claude -p` process per canvas session, fed over stream-json.
 * Spawned when the canvas opens so its ~5s cold start overlaps with drawing.
 */
export class ClaudeSession {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private turnId: string | null = null;
  private closed = false;
  private stderrTail = "";
  private textBlocks = 0;

  constructor(
    readonly id: string,
    private readonly h: Handlers,
  ) {
    this.spawn();
  }

  private spawn() {
    const args = [
      findClaude(),
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--tools", "",
      ...(canvasMcpUrl
        ? ["--mcp-config", JSON.stringify({ mcpServers: { canvas: { type: "http", url: canvasMcpUrl } } }), "--allowedTools", "mcp__canvas"]
        : []),
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--system-prompt", SYSTEM_PROMPT,
    ];
    if (process.env.CANVAS_MODEL) args.push("--model", process.env.CANVAS_MODEL);

    const proc = Bun.spawn(args, {
      cwd: workDir(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    this.proc = proc;
    this.pump(proc.stdout as ReadableStream<Uint8Array>, (line) => this.onLine(line));
    this.pump(proc.stderr as ReadableStream<Uint8Array>, (line) => {
      this.stderrTail = (this.stderrTail + line + "\n").slice(-2000);
    });
    proc.exited.then((code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.closed) return;
      const msg = `Claude Code 退出了（code ${code}）${this.stderrTail ? `：${this.stderrTail.trim()}` : ""}`;
      this.h.log(msg);
      if (this.turnId) {
        this.h.onError(this.turnId, msg);
        this.turnId = null;
      }
    });
  }

  private async pump(stream: ReadableStream<Uint8Array>, onLine: (l: string) => void) {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of stream) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) onLine(line);
      }
    }
  }

  private onLine(line: string) {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    const turn = this.turnId;
    if (!turn) return;

    if (ev.type === "stream_event") {
      const e = ev.event;
      if (e?.type === "content_block_start" && e.content_block?.type === "text") {
        if (this.textBlocks++ > 0) this.h.onDelta(turn, "\n\n");
      } else if (e?.type === "content_block_delta" && e.delta?.type === "text_delta") {
        this.h.onDelta(turn, e.delta.text);
      }
    } else if (ev.type === "result") {
      this.turnId = null;
      if (ev.is_error || ev.subtype !== "success") {
        this.h.onError(turn, typeof ev.result === "string" && ev.result ? ev.result : `Claude Code 出错（${ev.subtype}）`);
      } else {
        this.h.onDone(turn);
      }
    }
  }

  ask(turnId: string, question: string, images: ImagePart[], context?: ScreenContext) {
    if (this.turnId) {
      this.h.onError(turnId, "上一个问题还没回答完");
      return;
    }
    if (!this.proc) this.spawn(); // process died between turns: respawn (history is lost)
    this.turnId = turnId;
    this.textBlocks = 0;
    const content = [
      ...images.map((img) => ({
        type: "image",
        source: { type: "base64", media_type: img.mediaType, data: img.data },
      })),
      {
        type: "text",
        text:
          (images[0]?.width ? `(Image 1 is ${images[0].width}×${images[0].height} px.)\n` : "") +
          contextBlock(context) +
          question,
      },
    ];
    const msg = { type: "user", message: { role: "user", content } };
    const stdin = this.proc!.stdin as import("bun").FileSink;
    stdin.write(JSON.stringify(msg) + "\n");
    stdin.flush();
  }

  /** Stop the current answer. stream-json has no per-turn abort, so restart the process. */
  cancel() {
    const turn = this.turnId;
    this.turnId = null;
    const old = this.proc;
    this.proc = null;
    old?.kill();
    if (turn) this.h.onDone(turn);
    if (!this.closed) this.spawn();
  }

  close() {
    this.closed = true;
    this.turnId = null;
    const p = this.proc;
    this.proc = null;
    if (p) {
      try {
        (p.stdin as import("bun").FileSink).end();
      } catch {}
      p.kill();
      setTimeout(() => p.exitCode === null && p.kill(9), 3000).unref();
    }
  }
}
