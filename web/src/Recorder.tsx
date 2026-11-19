import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge } from "./bridge";
import { appsOf, draftSteps, illustrate, toMarkdown, type DraftStep, type RecEvent } from "./recording";

/**
 * Recording a tutorial (DESIGN.md "Recording"): a small window tab at the top while the author works
 * (正在录制 · N 步 · 完成 / 取消), then a review sheet: title, goal, the drafted steps with their circled
 * screenshots, each editable or removable; save to a folder, or try it in heycanvas right away.
 */
export function Recorder(p: { initial?: RecEvent[]; onClose: () => void; onTry: (markdown: string) => void }) {
  const [mode, setMode] = useState<"recording" | "review">(p.initial ? "review" : "recording");
  const [events, setEvents] = useState<RecEvent[]>(p.initial ?? []);
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const [steps, setSteps] = useState<DraftStep[]>([]);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [saved, setSaved] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);

  const review = (evs: RecEvent[]) => {
    setMode("review");
    const drafted = draftSteps(evs);
    setSteps(drafted);
    const apps = appsOf(evs);
    setTitle((t) => t || (apps.length ? `${apps.slice(0, 2).join(" + ")}：` : "新教程"));
    // pictures come in one by one
    drafted.forEach((s, i) =>
      void illustrate(s, i + 1)
        .then((image) => image && setSteps((ss) => ss.map((x) => (x.id === s.id ? { ...x, image } : x))))
        .catch(() => undefined),
    );
  };

  useEffect(() => {
    if (p.initial) review(p.initial);
    return bridge.subscribe((m) => {
      if (m.type === "record.event") setEvents((es) => [...es, m as unknown as RecEvent]);
      else if (m.type === "record.state" && !m.on) review(eventsRef.current);
      else if (m.type === "record.saved") {
        setSaving(false);
        setSaved(m.ok ? { ok: true, text: `已保存到 ${m.path?.replace(/^\/Users\/[^/]+/, "~")}` } : { ok: false, text: `没保存成功：${m.error}` });
      }
    });
  }, []);

  // where the overlay takes the mouse: just the tag while recording; everything while reviewing (it's a sheet)
  useLayoutEffect(() => {
    if (mode === "review") {
      bridge.post({ type: "interactive", mode: "all" });
      return;
    }
    const report = () => {
      const r = bar.current?.getBoundingClientRect();
      bridge.post({ type: "interactive", mode: "rects", rects: r ? [{ x: r.x, y: r.y, w: r.width, h: r.height }] : [] });
    };
    report();
    const ro = new ResizeObserver(report);
    if (bar.current) ro.observe(bar.current);
    return () => ro.disconnect();
  }, [mode]);

  const finish = () => {
    bridge.post({ type: "record.stop" });
    review(eventsRef.current);
  };
  const cancel = () => {
    bridge.post({ type: "record.stop" });
    bridge.post({ type: "focus", on: false });
    p.onClose();
  };
  const keyboard = () => bridge.post({ type: "focus", on: true });

  const markdown = () => toMarkdown(title, goal, steps);
  const save = () => {
    setSaving(true);
    setSaved(null);
    bridge.post({
      type: "record.save",
      folder: title.replace(/[：:]\s*$/, "") || "新教程",
      files: [
        { name: "tutorial.md", text: markdown() },
        ...steps.flatMap((s, i) => (s.image ? [{ name: `step-${i + 1}.jpg`, dataUrl: s.image }] : [])),
      ],
    });
  };

  if (mode === "recording") {
    const n = draftSteps(events).length;
    return (
      <div ref={bar} className="rec-bar">
        <i className="rec-dot" aria-hidden />
        <span className="rec-what">正在录制</span>
        <span className="rec-count">{n ? `已记下 ${n} 步` : "去做一遍吧，每一下都会记下来"}</span>
        <button className="rec-btn primary" onClick={finish}>
          完成
        </button>
        <button className="rec-btn" onClick={cancel}>
          取消
        </button>
      </div>
    );
  }

  return (
    <div className="rec-backdrop">
      <div ref={sheet} className="rec-sheet" onPointerDown={keyboard}>
        <div className="panel-head">
          <span className="lights">
            <button className="light red" onClick={cancel} aria-label="丢掉这次录制" title="丢掉">
              <svg width="7" height="7" viewBox="0 0 10 10" aria-hidden>
                <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
            <i className="light yellow" aria-hidden />
            <i className="light green" aria-hidden />
          </span>
          <span className="brand">heycanvas</span>
          <span className="panel-src">录好了 · {steps.length} 步</span>
        </div>
        <div className="rec-scroll">
        <input className="rec-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="教程标题" aria-label="教程标题" />
        <textarea
          className="rec-goal"
          rows={1}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="目标（可选）：这个教程做完以后能得到什么？"
          aria-label="目标"
        />
        {steps.length === 0 ? (
          <p className="rec-empty">这次没有记下任何操作。录制时点「完成」之前，先把要教的步骤做一遍。</p>
        ) : (
          <ol className="rec-steps">
            {steps.map((s, i) => (
              <li key={s.id}>
                <span className="rec-n">{i + 1}</span>
                <div className="rec-body">
                  <textarea
                    rows={1}
                    value={s.text}
                    onChange={(e) => setSteps((ss) => ss.map((x) => (x.id === s.id ? { ...x, text: e.target.value } : x)))}
                    aria-label={`第 ${i + 1} 步`}
                  />
                  {s.image ? <img src={s.image} alt={`第 ${i + 1} 步的截图`} /> : s.shotOf?.shot ? <div className="rec-img-wait">画圈中…</div> : null}
                </div>
                <button className="rec-del" onClick={() => setSteps((ss) => ss.filter((x) => x.id !== s.id))} aria-label={`删掉第 ${i + 1} 步`} title="删掉这一步">
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                    <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
              </li>
            ))}
          </ol>
        )}
        </div>
        <div className="rec-foot">
          {saved && <p className={saved.ok ? "rec-saved" : "err"}>{saved.text}</p>}
          <div className="actions">
            <button className="primary" disabled={!steps.length || saving} onClick={save}>
              {saving ? "保存中…" : "保存"}
            </button>
            <button className="quiet" disabled={!steps.length} onClick={() => p.onTry(markdown())}>
              在 heycanvas 里试一遍
            </button>
          </div>
          <p className="rec-note">保存到「文稿 / heycanvas 教程」：一个 tutorial.md 加每一步的截图。发布成链接的功能接上存储后就能用。</p>
        </div>
      </div>
    </div>
  );
}
