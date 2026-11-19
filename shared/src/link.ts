/**
 * Tutorial links. A tutorial travels inside its link (no server needed): the Markdown, deflated and base64url'd,
 *   web:  https://<site>/t/#<code>                  anyone can read it in a browser
 *   app:  heycanvas://lesson?md=<code>             heycanvas teaches it on their Mac
 * or points at a Markdown file hosted anywhere over https:
 *   web:  https://<site>/t/?src=<url>              app: heycanvas://lesson?src=<url>
 * The app decodes the same format (mac/Sources/heycanvas/LessonLoader.swift): raw DEFLATE (RFC 1951), base64url,
 * no padding. scripts/test.sh checks the two agree.
 */

/** Big enough for a long tutorial; small enough that links still paste everywhere. */
export const MAX_CODE = 16_000;

export async function encodeLesson(md: string): Promise<string> {
  const stream = new Blob([new TextEncoder().encode(md)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function decodeLesson(code: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]+$/.test(code) || code.length > MAX_CODE * 2) throw new Error("bad code");
  let b64 = code.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(stream).text();
}

/** A tutorial carried in the link, or hosted at an https address. */
export type Where = { code: string } | { src: string };

export const webLink = (origin: string, w: Where) =>
  "code" in w ? `${origin}/t/#${w.code}` : `${origin}/t/?src=${encodeURIComponent(w.src)}`;

export const appLink = (w: Where) =>
  "code" in w ? `heycanvas://lesson?md=${w.code}` : `heycanvas://lesson?src=${encodeURIComponent(w.src)}`;
