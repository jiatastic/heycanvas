import "@fontsource-variable/inter";
import "./style.css";
import { DOWNLOAD_URL } from "./config";
import { esc, lessonFrom, renderLesson } from "./render";
import { appLink, decodeLesson, fetchLesson, isHttps, type Where } from "./share";

/**
 * /t — a tutorial anyone can read, with no install. The app is the upgrade, not the gate:
 * "在我的 Mac 上一步步带我做" opens it in heycanvas; if nothing happens, we offer the download.
 */

const page = document.getElementById("page")!;

function fail(message: string) {
  page.innerHTML = `<h1 class="title">打不开这个教程</h1><p class="err">${esc(message)}</p><p class="muted">检查一下链接是不是完整复制了。想自己写一个？<a href="/new/">写一个教程</a></p>`;
}

async function load(): Promise<{ text: string; where: Where; source: string }> {
  const code = location.hash.slice(1);
  if (code) {
    const text = await decodeLesson(code).catch(() => {
      throw new Error("链接不完整或已经损坏。");
    });
    return { text, where: { code }, source: "这个教程就在链接里" };
  }
  const src = new URLSearchParams(location.search).get("src");
  if (src) {
    if (!isHttps(src)) throw new Error("只支持 https 地址的教程。");
    return { text: await fetchLesson(src), where: { src }, source: `来自 ${new URL(src).host}` };
  }
  throw new Error("这个链接里没有教程。");
}

function cta(where: Where): HTMLElement {
  const box = document.createElement("section");
  box.className = "cta";
  box.innerHTML = `
    <div class="cta-text">
      <b>想要有人带着做？</b>
      <span>heycanvas 会在你自己的 Mac 屏幕上指出每个按钮、等你点，卡住了可以问它。</span>
    </div>
    <div class="cta-actions">
      <a class="btn primary" id="open" href="${esc(appLink(where))}">在我的 Mac 上一步步带我做</a>
    </div>
    <p class="cta-hint" id="hint" hidden></p>`;
  const hint = box.querySelector<HTMLElement>("#hint")!;
  const notInstalled = () => {
    hint.hidden = false;
    hint.innerHTML = DOWNLOAD_URL
      ? `没反应？可能还没装 heycanvas。<a href="${esc(DOWNLOAD_URL)}">下载 Mac App</a>，装好后回到这里再点一次。`
      : `没反应？可能还没装 heycanvas。Mac App 还在内测，找发链接给你的人要安装包；装好后回到这里再点一次。`;
  };
  box.querySelector("#open")!.addEventListener("click", () => {
    // If the app opened, this page loses focus. Still here after a moment: probably not installed.
    let left = false;
    const away = () => (left = true);
    window.addEventListener("blur", away, { once: true });
    document.addEventListener("visibilitychange", away, { once: true });
    setTimeout(() => {
      if (!left && document.hasFocus()) notInstalled();
    }, 1800);
  });
  return box;
}

load()
  .then(({ text, where, source }) => {
    const l = lessonFrom(text, source);
    document.title = `${l.title} · heycanvas`;
    page.innerHTML = renderLesson(l, { source });
    const box = cta(where);
    (page.querySelector(".chips") ?? page.querySelector(".title"))!.after(box);
    document.getElementById("winNote")!.textContent = source;
    const foot = document.createElement("p");
    foot.className = "foot muted";
    foot.innerHTML = `这个教程由作者编写，heycanvas 不审核内容。heycanvas 只会在你同意后操作，永远不碰密码和付款。 · <a href="/new/">自己写一个</a>`;
    page.append(foot);
  })
  .catch((e) => fail(e instanceof Error ? e.message : String(e)));
