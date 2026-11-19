// heycanvas as an MCP server: the tutor (Claude Code for now; our own cloud agent later) gets eyes and hands on the screen.
// Minimal Streamable-HTTP MCP: JSON-RPC over POST, plain JSON responses, no SSE stream.
// Tool calls are relayed to the shell/web UI, which do the actual looking, scrolling and drawing.
import { randomBytes } from "node:crypto";

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<{ content: ToolContent[]; isError?: boolean }>;

const COORDS = "x/y are pixels in the most recent screenshot (Image 1 of the user's message, or the latest look/scroll result; they're all the same size).";

const ELEMENT = "An element id from find_ui (e.g. \"e3\"): exact, and for native apps it works in the background. Use it instead of x/y when you have one.";

const SNAP = "x/y snap to the real control under that point when heycanvas can read the app's UI (the result says what it snapped to), so a good look at the screenshot is usually enough; use find_ui when you can't see the target or two look alike.";

export const TOOLS = [
  {
    name: "find_ui",
    description:
      "Find buttons, links, text fields, menu items etc. in the app the user is in, by reading its accessibility tree (exact, unlike guessing from pixels). " +
      "query: case-insensitive text to match, `a|b` for either (e.g. \"Grocery\", \"search|搜索\"). " +
      "Reads the frontmost window (or the sheet/dialog in front). Returns elements like `e3 AXButton \"Grocery\" at (x,y w×h)` (screenshot pixels). Pass the id to click / type / guide_step / sketch. Ids expire on the next find_ui or once the learner acts on a step.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "look",
    description: "Take a fresh screenshot of the learner's screen. Use it when the screen may have changed.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "scroll",
    description:
      `Scroll whatever is under the point (x, y) by dy pixels (positive = down, negative = up), like the user's trackpad would. ${COORDS} ` +
      "Your earlier marks are cleared (they'd be in the wrong place). Returns a fresh screenshot; use its coordinates from then on. " +
      "Use it to keep explaining content that continues off-screen. Scroll in screen-sized steps or less.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number", description: "Point over the scrollable area" },
        y: { type: "number" },
        dy: { type: "number", description: "Pixels to scroll; positive = down" },
      },
      required: ["x", "y", "dy"],
      additionalProperties: false,
    },
  },
  {
    name: "click",
    description:
      `Click at (x, y) for the user, e.g. a button or link they asked you to open. ${COORDS} ${SNAP} ` +
      "heycanvas shows the learner where you'll click and waits for their approval. Only when they asked you to do it. " +
      "Returns a fresh screenshot after the click, or says the user declined. Say what you're about to click before calling.",
    inputSchema: {
      type: "object",
      properties: {
        element: { type: "string", description: ELEMENT },
        x: { type: "number" },
        y: { type: "number" },
        label: { type: "string", description: "What this click does, 2-6 words / up to 8 Chinese characters" },
      },
      required: ["label"],
      additionalProperties: false,
    },
  },
  {
    name: "type",
    description:
      "Type text into a field: give the field (element, or x/y of it) and heycanvas puts the text there; without either, into whatever is focused. " +
      "Optionally press Return after. The user approves first. Never type passwords, card numbers or other secrets. Returns a fresh screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        element: { type: "string", description: "The field to type into (from find_ui)." },
        x: { type: "number", description: "Or the field's position in the screenshot" },
        y: { type: "number" },
        text: { type: "string" },
        submit: { type: "boolean", description: "Press Return after typing" },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "sketch",
    description:
      "Draw on the user's screen like a teacher at a whiteboard. The whole screen is your canvas (Excalidraw style, hand-drawn strokes, handwriting). " +
      "Use it to explain: an arrow from a short note to the thing it explains, circle or box what matters, highlight words, cross something out, " +
      "connect two things on screen, or sketch a small diagram (flow, comparison, triangle, where the cuts are on a cow) in an empty part of the screen. " +
      "Coordinates are screenshot pixels (Image 1). Elements are drawn in order, stroke by stroke, with your pointer moving along, so order them as you'd explain. " +
      "Element types: rect/ellipse/diamond/triangle {x,y,w,h}; highlight {x,y,w,h} (translucent marker over text); line/arrow {points:[[x,y],[x,y],...], bend?: -0.4..0.4 (2 points; default arrows bow gently), heads?: end|both|none}; " +
      "text {x,y,text,size?,align?} (x,y = top-left; size 16-30, default 22; \\n for line breaks); path {d} (SVG path, for anything else). " +
      "rect/ellipse/highlight can take element: a find_ui id instead of x/y/w/h. Optional on any: color (claude=blue (the pointer's colour) default for shapes, ink=black/white default for text, red, blue, yellow, orange), fill (none|solid|hachure), dashed, width (1-4). " +
      "Colors adapt to light/dark screens automatically. " +
      "Composition: keep words short (a few words per note, the details go in your reply); put notes in empty or calm areas, never on top of what you're explaining; arrows go from the note to the target and stop just short of it. " +
      "Prefer one clear picture over many marks: 1-4 notes with arrows, or one small diagram (under ~15 elements). " +
      "A new sketch adds to what's there; clear:true wipes your earlier drawings first. The user can drag a sketch away by its words.",
    inputSchema: {
      type: "object",
      properties: {
        elements: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["rect", "ellipse", "diamond", "triangle", "highlight", "line", "arrow", "text", "path"] },
              x: { type: "number" },
              y: { type: "number" },
              w: { type: "number" },
              h: { type: "number" },
              points: { type: "array", items: { type: "array", items: { type: "number" } } },
              bend: { type: "number" },
              heads: { type: "string", enum: ["end", "both", "none"] },
              text: { type: "string" },
              size: { type: "number" },
              align: { type: "string", enum: ["left", "center"] },
              d: { type: "string" },
              element: { type: "string" },
              color: { type: "string", enum: ["claude", "ink", "red", "blue", "yellow", "orange"] },
              fill: { type: "string", enum: ["none", "solid", "hachure"] },
              dashed: { type: "boolean" },
              width: { type: "number" },
            },
            required: ["type"],
          },
        },
        clear: { type: "boolean" },
      },
      required: ["elements"],
      additionalProperties: false,
    },
  },
  {
    name: "progress",
    description:
      "Update the learner's progress panel. Call progress(step, \"doing\") when you start a step and progress(step, \"done\") when it's done " +
      "(or \"skipped\"). title: a short name for the step (needed when the tutorial had no numbered steps, or to rename one). " +
      "When the whole tutorial is complete, call it with status \"finished\" (step can be the last one).",
    inputSchema: {
      type: "object",
      properties: {
        step: { type: "integer", minimum: 1, maximum: 30 },
        status: { type: "string", enum: ["doing", "done", "skipped", "finished"] },
        title: { type: "string", description: "Up to ~16 Chinese characters / 6 words" },
      },
      required: ["step", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "open_url",
    description:
      "Open an http(s) web page in the learner's default browser (the tutorial's start page, or a link a step names). " +
      "The learner sees the address and approves it first. Returns a fresh screenshot once the page has had a moment to load.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "guide_step",
    description:
      "The core of teaching: show ONE step on screen (a hand-drawn loop round the target + a short handwritten note) " +
      "and wait for the learner to do it. heycanvas watches clicks, double- and right-clicks, drags, Return, shortcuts, typing (counted, never read) and scrolling. " +
      "Returns what they did, plus a fresh screenshot: did it on the target; clicked/dragged somewhere else (with where); pressed Return or Tab (typing steps); " +
      "pressed a shortcut (e.g. ⌘N); scrolled so the target moved (point again); asked you a question (answer in a sentence or two, then call guide_step again); " +
      "asked you to do it for them (do it now with click/type/open_url); or skipped the step (move on). " +
      "Waits up to ~3 minutes; if they haven't acted, you'll be told so: encourage them or ask if they're stuck, then call again. " +
      `Your earlier drawings are cleared first. Target with element (from find_ui) or x/y. ${COORDS} ${SNAP}`,
    inputSchema: {
      type: "object",
      properties: {
        n: { type: "integer", minimum: 1, description: "Running count of guide_step calls in this lesson" },
        label: { type: "string", description: "Short instruction written next to the target, 2-6 words / up to 8 Chinese characters, e.g. \"点「保存」\". Put the control's on-screen name in 「」: it helps find the exact control." },
        step: { type: "integer", minimum: 1, description: "Which tutorial step this belongs to (as in progress)" },
        element: { type: "string", description: ELEMENT },
        x: { type: "number" },
        y: { type: "number" },
        action: {
          type: "string",
          enum: ["click", "double_click", "right_click", "type", "drag", "key"],
          description:
            "What they should do: click (default); double_click; right_click; type (into the target field, done on Return/Tab); " +
            "drag (from the target to to_element / to_x,to_y); key (a keyboard shortcut, say which in the label, e.g. \"按 ⌘N\"; target optional).",
        },
        to_element: { type: "string", description: "drag: where to drop it (element id)" },
        to_x: { type: "number", description: "drag: where to drop it (screenshot pixels)" },
        to_y: { type: "number" },
      },
      required: ["n", "label"],
      additionalProperties: false,
    },
  },
];

type Rpc = { jsonrpc: "2.0"; id?: number | string | null; method: string; params?: any };

export function startMcpServer(run: ToolRunner): { url: string; stop: () => void } {
  const token = randomBytes(16).toString("hex");
  const path = `/mcp/${token}`;

  async function handle(msg: Rpc): Promise<object | null> {
    const reply = (result: object) => ({ jsonrpc: "2.0", id: msg.id ?? null, result });
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
    switch (msg.method) {
      case "initialize":
        return reply({
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "heycanvas", version: "0.1.0" },
          instructions: "Tools to look at, point at, draw on and (with approval) operate the learner's screen, to teach a tutorial step by step.",
        });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call": {
        const name = msg.params?.name as string;
        if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `unknown tool ${name}`);
        try {
          return reply(await run(name, msg.params?.arguments ?? {}));
        } catch (e) {
          return reply({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
        }
      }
      default:
        if (msg.id === undefined) return null; // notification
        return fail(-32601, `method not found: ${msg.method}`);
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255, // guide_step holds its request open while the learner works (up to ~3 min)
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== path) return new Response("not found", { status: 404 });
      if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      let body: Rpc | Rpc[];
      try {
        body = await req.json();
      } catch {
        return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, { status: 400 });
      }
      const msgs: Rpc[] = Array.isArray(body) ? body : [body];
      const out = (await Promise.all(msgs.map(handle))).filter((x): x is object => x !== null);
      if (!out.length) return new Response(null, { status: 202 });
      return Response.json(Array.isArray(body) ? out : out[0]);
    },
  });

  return { url: `http://127.0.0.1:${server.port}${path}`, stop: () => server.stop(true) };
}
