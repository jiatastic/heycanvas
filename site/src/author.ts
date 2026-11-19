import "@fontsource-variable/inter";
import "./style.css";
import { lessonFrom, renderLesson } from "./render";
import { appLink, encodeLesson, isHttps, MAX_CODE, webLink, type Where } from "./share";
import { TEMPLATE } from "./template";

/**
 * /new — write a tutorial, see it as the learner will, get a link. Nothing is uploaded: the tutorial travels inside
 * the link. (Or paste the https address of a .md file you host yourself.) The draft stays in this browser.
 */


const DRAFT = "heycanvas.draft";
const root = document.getElementById("author")!;
root.innerHTML = `
  <section class="win edit">
    <div class="win-bar"><span class="lights" aria-hidden="true"><i class="light red"></i><i class="light yellow"></i><i class="light green"></i></span><a class="sig" href="/">heycanvas</a><span class="win-note">写教程</span></div>
    <div class="edit-in">
    <div class="edit-head">
      <h1 class="title small">写一个教程</h1>
      <p class="muted">开头写标题和作者（<code>start</code> 是可选的起始网页），然后用编号写步骤，一步一个动作，按钮名写在「」里。<code>&lt;!-- tutor --&gt;</code> 下面的内容只给 AI 看。</p>
    </div>
    <textarea id="md" spellcheck="false" aria-label="教程内容（Markdown）"></textarea>
    <details class="hosted">
      <summary>教程已经放在网上了？</summary>
      <input id="src" type="url" placeholder="https://gist.githubusercontent.com/…/raw/…/tutorial.md" aria-label="教程 .md 文件的 https 地址" />
      <p class="muted">填了这里，链接会指向这个文件（以后改文件，链接内容跟着变），上面的草稿只用来预览。</p>
    </details>
    <div class="share" id="share">
      <div class="share-row">
        <span class="share-label">分享链接</span>
        <input id="web" readonly aria-label="分享链接" />
        <button class="btn primary" id="copy">复制</button>
      </div>
      <p class="muted" id="meta"></p>
      <p class="muted"><a id="openWeb" target="_blank" rel="noopener">在新标签页看看效果</a> · <a id="openApp">直接在 heycanvas 里试一遍</a></p>
    </div>
    </div>
  </section>
  <section class="win preview">
    <div class="win-bar"><span class="lights" aria-hidden="true"><i class="light red"></i><i class="light yellow"></i><i class="light green"></i></span><a class="sig" href="/">heycanvas</a><span class="win-note">对方看到的样子</span></div>
    <div class="page" id="preview"></div>
  </section>`;

const md = root.querySelector<HTMLTextAreaElement>("#md")!;
const src = root.querySelector<HTMLInputElement>("#src")!;
const web = root.querySelector<HTMLInputElement>("#web")!;
const meta = root.querySelector<HTMLElement>("#meta")!;
const preview = root.querySelector<HTMLElement>("#preview")!;
const openWeb = root.querySelector<HTMLAnchorElement>("#openWeb")!;
const openApp = root.querySelector<HTMLAnchorElement>("#openApp")!;
const copy = root.querySelector<HTMLButtonElement>("#copy")!;

try {
  md.value = localStorage.getItem(DRAFT) || TEMPLATE;
} catch {
  md.value = TEMPLATE;
}
if (new URLSearchParams(location.search).has("example")) md.value = TEMPLATE;

let seq = 0;
async function update() {
  const mine = ++seq;
  const text = md.value;
  try {
    localStorage.setItem(DRAFT, text);
  } catch {}
  const hosted = src.value.trim();
  const l = lessonFrom(text, "");
  preview.innerHTML = renderLesson(l, { source: hosted && isHttps(hosted) ? `来自 ${new URL(hosted).host}` : "这个教程就在链接里" });

  let where: Where | null = null;
  if (hosted) {
    if (isHttps(hosted)) where = { src: hosted };
    else meta.textContent = "地址要以 https:// 开头。";
  } else {
    const code = await encodeLesson(text);
    if (mine !== seq) return;
    if (code.length > MAX_CODE) meta.textContent = `教程太长了，放不进链接（${code.length} / ${MAX_CODE}）。精简一下，或者把文件放到网上，用上面的「已经放在网上」。`;
    else where = { code };
  }
  copy.disabled = !where;
  if (!where) {
    web.value = "";
    return;
  }
  web.value = webLink(where);
  openWeb.href = web.value;
  openApp.href = appLink(where);
  meta.textContent = `${l.steps.length ? `${l.steps.length} 步` : "没有编号步骤（AI 会自己想步骤）"} · 链接 ${web.value.length} 个字符 · ${"code" in where ? "内容都在链接里，不经过任何服务器" : "内容来自你托管的文件"}`;
}

let t: number | undefined;
const later = () => {
  clearTimeout(t);
  t = window.setTimeout(update, 180);
};
md.addEventListener("input", later);
src.addEventListener("input", later);
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(web.value);
    copy.textContent = "已复制";
  } catch {
    web.select();
    copy.textContent = "按 ⌘C";
  }
  setTimeout(() => (copy.textContent = "复制"), 1600);
});
void update();
