import DOMPurify from "dompurify";
import { marked } from "marked";
import { parseLesson, type Lesson } from "../../web/src/lesson";

/**
 * A tutorial as a page anyone can read: title, who wrote it, how many steps, then the steps themselves.
 * Same paper-and-marker look as the app's panel (DESIGN.md). The text is someone else's: sanitized, links open
 * in a new tab, images only over https. Anything after a `<!-- tutor -->` line is for heycanvas's tutor only.
 */

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
  if (node.tagName === "IMG") {
    const src = node.getAttribute("src") ?? "";
    if (!/^https:\/\//i.test(src)) node.removeAttribute("src");
    node.setAttribute("loading", "lazy");
  }
});

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The part of the body people read (the tutor-only notes cut off). */
export function readerBody(l: Lesson): string {
  let body = l.body.split(/^\s*<!--\s*tutor\s*-->\s*$/m)[0];
  // the title is shown above; don't repeat a leading "# Title"
  body = body.replace(/^#\s+.+\n?/, "");
  return body.trim();
}

export function lessonFrom(text: string, source: string): Lesson {
  return parseLesson(text, source);
}

export function renderLesson(l: Lesson, opts: { source: string }): string {
  const host = (() => {
    try {
      return l.start ? new URL(l.start).host : null;
    } catch {
      return null;
    }
  })();
  const chips = [
    l.author ? `作者 ${esc(l.author)}` : "",
    l.steps.length ? `${l.steps.length} 步` : "",
    host ? `会先打开 ${esc(host)}` : "",
  ].filter(Boolean);
  const html = DOMPurify.sanitize(marked.parse(readerBody(l), { async: false, breaks: true }) as string);
  return `
    <p class="src">${esc(opts.source)}</p>
    <h1 class="title">${esc(l.title)}</h1>
    ${chips.length ? `<div class="chips">${chips.map((c) => `<span>${c}</span>`).join("")}</div>` : ""}
    <div class="md">${html || `<p class="muted">（这个教程没有写步骤：heycanvas 会根据目标在你的屏幕上一步步想办法。）</p>`}</div>`;
}
