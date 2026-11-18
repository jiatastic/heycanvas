// Canvas as an MCP server: the agent (Claude Code, later Codex) gets eyes and hands on the screen.
// Minimal Streamable-HTTP MCP: JSON-RPC over POST, plain JSON responses, no SSE stream.
// Tool calls are relayed to the shell/web UI, which do the actual looking, scrolling and drawing.
import { randomBytes } from "node:crypto";

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<{ content: ToolContent[]; isError?: boolean }>;

const COORDS = "x/y are pixels in the most recent screenshot (Image 1 of the user's message, or the latest look/scroll result; they're all the same size).";

const ELEMENT = "An element id from find_ui (e.g. \"e3\"): exact, and for native apps it works in the background. Use it instead of x/y when you have one.";

export const TOOLS = [
  {
    name: "find_ui",
    description:
      "Find buttons, links, text fields, menu items etc. in the app the user is in, by reading its accessibility tree (exact, unlike guessing from pixels). " +
      "query: case-insensitive text to match, `a|b` for either (e.g. \"Grocery\", \"search|搜索\"). " +
      "Returns elements like `e3 AXButton \"Grocery\" at (x,y w×h)` (screenshot pixels). Pass the id to click / type / draw. Ids expire on the next find_ui or after the screen changes.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "look",
    description: "Take a fresh screenshot of the user's screen (with the user's own marks on it). Use it when the screen may have changed.",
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
      `Click at (x, y) for the user, e.g. a button or link they asked you to open. ${COORDS} ` +
      "Canvas shows the user where you'll click and waits for their approval (up to 30s). " +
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
      "Type text into whatever is focused (click the field first), optionally pressing Return after. The user approves first. " +
      "Never type passwords, card numbers or other secrets. Returns a fresh screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        element: { type: "string", description: "The field to type into (from find_ui). Without it, types into whatever is focused." },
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
      "rect/ellipse/highlight can take element: a find_ui id instead of x/y/w/h. Optional on any: color (claude=green default for shapes, ink=black/white default for text, red, blue, yellow, orange), fill (none|solid|hachure), dashed, width (1-4). " +
      "Colors adapt to light/dark screens automatically. Never use the user's pink. " +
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
    name: "guide_step",
    description:
      "Teach the user to do it themselves, one step at a time. Shows ONE step on screen (a mark on the target + a numbered tag), " +
      "then waits until the user clicks (or presses Return for a typing step). Returns whether they hit the target or clicked elsewhere " +
      "(with where), plus a fresh screenshot. Then explain the next step and call guide_step again; if they missed, gently point them " +
      "to the right place. Waits up to ~90s; if they haven't acted, you'll be told so and can encourage them and call again. " +
      `Target with element (from find_ui) or x/y. ${COORDS}`,
    inputSchema: {
      type: "object",
      properties: {
        n: { type: "integer", minimum: 1, maximum: 20, description: "Step number" },
        label: { type: "string", description: "Short instruction on the tag, 2-6 words / up to 8 Chinese characters, e.g. \"点这里\"" },
        element: { type: "string", description: ELEMENT },
        x: { type: "number" },
        y: { type: "number" },
        action: { type: "string", enum: ["click", "type"], description: "click (default) or type (wait for Return)" },
      },
      required: ["n", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "draw",
    description:
      `Sketch on the user's screen by hand to point at things, like a friend leaning over their shoulder. ${COORDS} ` +
      "Kinds: underline (x,y = left end of a line just under the text; w = length), circle (x,y = centre; w,h = size of the thing), " +
      "box (x,y = top-left; w,h), point (x,y = the spot). label: 2-6 words or up to 8 Chinese characters, in the reply's language. " +
      "In your text, refer to each mark as ①②③ matching n.",
    inputSchema: {
      type: "object",
      properties: {
        marks: {
          type: "array",
          maxItems: 6,
          items: {
            type: "object",
            properties: {
              n: { type: "integer", minimum: 1, maximum: 9 },
              kind: { type: "string", enum: ["underline", "circle", "box", "point"] },
              element: { type: "string", description: "Mark this find_ui element exactly (x/y/w/h not needed)" },
              x: { type: "number" },
              y: { type: "number" },
              w: { type: "number" },
              h: { type: "number" },
              label: { type: "string" },
            },
            required: ["n", "kind"],
            additionalProperties: false,
          },
        },
        clear: { type: "boolean", description: "Erase your previous marks first" },
      },
      required: ["marks"],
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
          serverInfo: { name: "canvas", version: "0.1.0" },
          instructions: "Tools to look at, scroll and sketch on the user's screen.",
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
    idleTimeout: 120,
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
