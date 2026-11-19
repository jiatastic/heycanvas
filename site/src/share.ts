/** The site's side of tutorial links (the format itself is shared: @heycanvas/shared/link). */
export { appLink, decodeLesson, encodeLesson, MAX_CODE, type Where } from "@heycanvas/shared/link";
import { webLink as linkOn, type Where } from "@heycanvas/shared/link";

/** The web link on this site. */
export const webLink = (w: Where) => linkOn(location.origin, w);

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
