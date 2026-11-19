import DOMPurify from "dompurify";
import { marked } from "marked";
import { forwardRef, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Lesson } from "@heycanvas/shared/lesson";

export type StepState = { title: string; status: "todo" | "doing" | "done" | "skipped" };

export type PanelProps = {
  phase: "consent" | "running" | "finished";
  lesson: Lesson;
  steps: StepState[];
  /** Claude's words for the current step (Markdown). */
  say: string;
  /** What Claude's hands are doing right now ("找一下…"). */
  activity?: string;
  /** The learner's last question, echoed above the answer. */
  asked?: string;
  busy: boolean;
  /** A step is on screen, waiting for the learner. */
  waiting: boolean;
  error?: { message: string; permission?: boolean };
  /** "全部允许": when the learner asks for help, act without confirming each click. */
  trustAll: boolean;
  onTrustAll: (on: boolean) => void;
  onStart: () => void;
  onClose: () => void;
  onDoIt: () => void;
  onSkip: () => void;
  onAsk: (text: string) => void;
  onWantKeyboard: () => void;
  onOpenSettings: () => void;
  onDrag: (active: boolean) => void;
  onMoved: () => void;
};

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

function Markdown({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true }) as string), [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

const X = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
    <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
const Up = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <path d="M6 10V2.5M2.5 5.5L6 2l3.5 3.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Check = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
    <path d="M2 5.2l2 2L8 3" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * The learner's companion panel (DESIGN.md "Lesson panel"): what this tutorial is, where they are in it,
 * what to do now, and the three ways out of a step (do it yourself, let heycanvas do it, skip). Draggable by its header.
 */
export const Panel = forwardRef<HTMLDivElement, PanelProps>(function Panel(p, ref) {
  const [text, setText] = useState("");
  /** The yellow light: fold the panel down to its title bar. */
  const [folded, setFolded] = useState(false);
  const pos = useRef<{ x: number; y: number } | null>(null);
  const [, force] = useState(0);
  const done = p.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  const current = p.steps.findIndex((s) => s.status === "doing");
  const host = (() => {
    try {
      return p.lesson.start ? new URL(p.lesson.start).host : null;
    } catch {
      return null;
    }
  })();

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const q = text.trim();
    if (!q) return;
    setText("");
    p.onAsk(q);
  };

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const head = e.currentTarget;
    const panel = head.closest(".panel") as HTMLElement;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    const r = panel.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
    panel.classList.add("dragging");
    p.onDrag(true);
    const move = (ev: PointerEvent) => {
      pos.current = {
        x: Math.min(Math.max(start.left + ev.clientX - start.x, 8), window.innerWidth - r.width - 8),
        y: Math.min(Math.max(start.top + ev.clientY - start.y, 8), window.innerHeight - 60),
      };
      panel.style.left = `${pos.current.x}px`;
      panel.style.top = `${pos.current.y}px`;
      panel.style.right = "auto";
    };
    const up = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      panel.classList.remove("dragging");
      p.onDrag(false);
      p.onMoved();
      force((n) => n + 1);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
  };

  // keep the current step in view in a long list
  const stepsRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = stepsRef.current;
    const el = list?.querySelector<HTMLElement>(".doing");
    // the step before it stays visible above, for context
    const top = (el?.previousElementSibling as HTMLElement | null) ?? el;
    if (list && top) list.scrollTop = Math.max(0, top.offsetTop - list.offsetTop - 2);
  }, [current]);

  const style = pos.current ? { left: pos.current.x, top: pos.current.y, right: "auto" } : undefined;

  return (
    <div ref={ref} className={`panel ${p.phase}${folded ? " folded" : ""}`} style={style}>
      <div className="panel-head" onPointerDown={startDrag}>
        <span className="lights">
          <button className="light red" onClick={p.onClose} aria-label={p.phase === "consent" ? "不用了" : "结束教程"} title="结束">
            <X />
          </button>
          <button className="light yellow" onClick={() => setFolded((f) => !f)} aria-label={folded ? "展开" : "收起"} title={folded ? "展开" : "收起"}>
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden>
              <path d="M1.5 4h5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
          <i className="light green" aria-hidden />
        </span>
        <span className="brand">heycanvas</span>
        <span className="panel-src">{p.lesson.trusted ? "内置示例" : `来自 ${p.lesson.source}`}</span>
      </div>
      {!folded && (
      <>

      <div className="panel-title">{p.lesson.title}</div>

      {p.phase === "consent" ? (
        <div className="consent">
          <div className="meta">
            {p.lesson.author && <span>作者 {p.lesson.author}</span>}
            {p.steps.length > 0 && <span>{p.steps.length} 步</span>}
            {host && <span>会先打开 {host}</span>}
          </div>
          {p.steps.length > 0 && (
            <ol className="plan">
              {p.steps.map((s, i) => (
                <li key={i}>{s.title}</li>
              ))}
            </ol>
          )}
          <p className="fine">heycanvas 会看你的屏幕，一步步指给你看，你自己动手。卡住时可以让它帮你做。</p>
          <label className="allow">
            <input type="checkbox" checked={p.trustAll} onChange={(e) => p.onTrustAll(e.target.checked)} />
            <span className="switch" aria-hidden />
            <span>
              <b>全部允许</b>
              <small>让它帮忙时直接点击、输入、打开网页，不用每次确认。密码和付款永远不碰。</small>
            </span>
          </label>
          <div className="actions">
            <button className="primary" onClick={p.onStart}>
              开始
            </button>
            <button className="quiet" onClick={p.onClose}>
              不用了
            </button>
          </div>
        </div>
      ) : (
        <>
          {p.steps.length > 0 && (
            <>
              <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={p.steps.length} aria-valuenow={done}>
                <i style={{ width: `${(p.phase === "finished" ? 1 : done / p.steps.length) * 100}%` }} />
              </div>
              <ol className="steps" ref={stepsRef}>
                {p.steps.map((s, i) => (
                  <li key={i} className={s.status}>
                    <span className="dot">{s.status === "done" ? <Check /> : i + 1}</span>
                    <span className="t">{s.title}</span>
                  </li>
                ))}
              </ol>
            </>
          )}

          <div className="say">
            {p.asked && <div className="asked">你问：{p.asked}</div>}
            {p.error ? (
              <div className="err">
                {p.error.message}
                {p.error.permission && (
                  <button className="link" onClick={p.onOpenSettings}>
                    打开系统设置
                  </button>
                )}
              </div>
            ) : p.say ? (
              <Markdown text={p.say} />
            ) : (
              p.busy && <div className="thinking">{current >= 0 ? "看一下你的屏幕…" : "准备第一步…"}</div>
            )}
            {p.activity && !p.error && p.say && <div className="thinking activity">{p.activity}</div>}
          </div>

          {p.phase === "finished" ? (
            <div className="actions">
              <button className="primary" onClick={p.onClose}>
                完成
              </button>
            </div>
          ) : (
            <>
              {p.waiting && (
                <div className="actions">
                  <button className="soft" onClick={p.onDoIt} title="让 heycanvas 替你做这一步（每个动作你都会先确认）">
                    帮我做这步
                  </button>
                  <button className="quiet" onClick={p.onSkip}>
                    跳过
                  </button>
                </div>
              )}
              {p.trustAll && (
                <div className="trusted">
                  <i className="trusted-dot" />
                  已全部允许
                  <button className="link" onClick={() => p.onTrustAll(false)}>
                    改回逐个确认
                  </button>
                </div>
              )}
              <form className="row" onSubmit={submit}>
                <textarea
                  rows={1}
                  value={text}
                  placeholder={p.waiting || !p.busy ? "卡住了？问我…" : "等一下，正在看…"}
                  disabled={p.busy && !p.waiting}
                  onPointerDown={p.onWantKeyboard}
                  onFocus={p.onWantKeyboard}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
                  }}
                />
                <button className="send" type="submit" disabled={!text.trim()} aria-label="发送">
                  <Up />
                </button>
              </form>
            </>
          )}
        </>
      )}
      </>
      )}
    </div>
  );
});
