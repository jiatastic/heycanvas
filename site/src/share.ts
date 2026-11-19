/**
 * Tutorial links. A tutorial travels inside its link (no server needed): the Markdown, deflated and base64url'd,
 *   web:  https://<site>/t/#<code>                  anyone can read it in a browser
 *   app:  heycanvas://lesson?md=<code>             heycanvas teaches it on their Mac
 * or points at a Markdown file hosted anywhere over https:
 *   web:  https://<site>/t/?src=<url>              app: heycanvas://lesson?src=<url>
 * The app decodes the same format (mac/Sources/Canvas/LessonLoader.swift): raw DEFLATE (RFC 1951), base64url, no padding.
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

export type Where = { code: string } | { src: string };

export const webLink = (w: Where) =>
  "code" in w ? `${location.origin}/t/#${w.code}` : `${location.origin}/t/?src=${encodeURIComponent(w.src)}`;

export const appLink = (w: Where) =>
  "code" in w ? `heycanvas://lesson?md=${w.code}` : `heycanvas://lesson?src=${encodeURIComponent(w.src)}`;

export const isHttps = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !!u.host;
  } catch {
    return false;
  }
};

/** Fetch a hosted tutorial: https only, text only, 200 KB max (the app's limits). */
export async function fetchLesson(src: string): Promise<string> {
  if (!isHttps(src)) throw new Error("只支持 https 地址的教程。");
  const r = await fetch(src, { headers: { Accept: "text/markdown, text/plain;q=0.9, */*;q=0.1" } });
  if (!r.ok) throw new Error(`教程下载失败（HTTP ${r.status}）。`);
  if ((r.headers.get("content-type") ?? "").includes("html")) throw new Error("这个地址打开的不是文字教程（要用 .md 文件的原始地址，比如 gist 的 Raw）。");
  const text = await r.text();
  if (text.length > 200_000) throw new Error("教程文件太大了（最多 200 KB）。");
  return text;
}
