import rough from "roughjs";
import type { Insets } from "../protocol";

const SVG = "http://www.w3.org/2000/svg";

type SoundKind = "sketch" | "pop" | "sparkle" | "chime";

let audioCtx: AudioContext | null = null;

function playSound(kind: SoundKind) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  try {
    const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const ctx = audioCtx;
    const t = ctx.currentTime;

    const tone = (freq: number, start: number, dur: number, vol: number, type: OscillatorType = "sine", slideTo?: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + dur);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(vol, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    };

    if (kind === "sketch") {
      tone(320, t, 0.08, 0.035, "triangle", 420);
    } else if (kind === "pop") {
      tone(440, t, 0.11, 0.06, "sine", 660);
    } else if (kind === "sparkle") {
      tone(587.33, t, 0.14, 0.055, "sine");
      tone(880, t + 0.075, 0.2, 0.06, "sine");
    } else {
      tone(523.25, t, 0.16, 0.05, "sine");
      tone(659.25, t + 0.08, 0.18, 0.055, "sine");
      tone(783.99, t + 0.16, 0.28, 0.06, "sine");
    }
  } catch {}
}

function animateRoughNode(node: SVGGElement, delayMs = 0, durationMs = 520) {
  node.querySelectorAll("path").forEach((p, idx) => {
    p.setAttribute("pathLength", "1");
    p.classList.add("ob-stroke");
    p.style.setProperty("--ob-delay", `${delayMs + idx * 90}ms`);
    p.style.setProperty("--ob-dur", `${durationMs}ms`);
  });
}

function roughArrow(svg: SVGSVGElement, pts: [number, number][], color: string, width: number, delayMs: number): SVGGElement {
  const g = document.createElementNS(SVG, "g");
  const rc = rough.svg(svg);
  const curve = rc.curve(pts, { stroke: color, strokeWidth: width, roughness: 1.35, bowing: 1.2, seed: 11 });
  animateRoughNode(curve, delayMs, 560);
  g.append(curve);

  const a = pts[pts.length - 2];
  const b = pts[pts.length - 1];
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const head = 17;
  for (const side of [-1, 1]) {
    const r = ang + Math.PI + side * 0.52;
    const tip = rc.line(b[0], b[1], b[0] + Math.cos(r) * head, b[1] + Math.sin(r) * head, {
      stroke: color,
      strokeWidth: width,
      roughness: 0.7,
      seed: 19 + side,
    });
    animateRoughNode(tip, delayMs + 420, 180);
    g.append(tip);
  }
  return g;
}

export type OnboardingHooks = {
  onWake: () => void;
  onRequestScreenRecording: () => void;
  onToggleLaunchAtLogin: () => void;
  onDone: () => void;
  onRectsChange: () => void;
};

export class OnboardingStage {
  private readonly root = document.createElement("div");
  private readonly svg = document.createElementNS(SVG, "svg");
  private readonly inkLayer = document.createElementNS(SVG, "g");
  private readonly fxLayer = document.createElementNS(SVG, "g");
  private readonly uiLayer = document.createElement("div");
  private readonly observer: ResizeObserver;

  private step: number | null = null;
  private advancing = false;
  private screenRecording = false;
  private launchAtLogin = false;
  private topInset = 28;
  private bottomInset = 0;
  private menuX: number | null = null;
  private targetPos: [number, number] = [0, 0];

  constructor(private readonly hooks: OnboardingHooks) {
    this.root.className = "ob-stage";
    this.svg.classList.add("ob-svg");
    this.svg.append(this.inkLayer, this.fxLayer);
    this.uiLayer.className = "ob-ui";
    this.root.append(this.svg, this.uiLayer);
    document.body.append(this.root);

    this.uiLayer.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.uiLayer.addEventListener("mousedown", (e) => e.preventDefault());
    this.uiLayer.addEventListener("click", (e) => {
      const act = (e.target as Element).closest<HTMLElement>("[data-ob]")?.dataset.ob;
      if (!act) return;
      if (act === "skip" || act === "done") this.finish();
      else if (act === "wake") this.hooks.onWake();
      else if (act === "screen") this.hooks.onRequestScreenRecording();
      else if (act === "login") this.hooks.onToggleLaunchAtLogin();
    });

    this.observer = new ResizeObserver(() => {
      if (this.step !== null) this.hooks.onRectsChange();
    });
    this.observer.observe(this.uiLayer);
    addEventListener("resize", () => {
      if (this.step !== null) this.renderStep();
    });
  }

  get active() {
    return this.step !== null;
  }

  get currentStep() {
    return this.step;
  }

  hitRects(): { x: number; y: number; w: number; h: number }[] {
    if (this.step === null) return [];
    const rects: { x: number; y: number; w: number; h: number }[] = [];
    this.uiLayer.querySelectorAll<HTMLElement>("[data-ob-hit]").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) rects.push({ x: r.x - 6, y: r.y - 6, w: r.width + 12, h: r.height + 12 });
    });
    return rects;
  }

  start(screenRecording: boolean, launchAtLogin: boolean, insets?: Insets, menuX?: number) {
    this.setInsets(insets);
    this.menuX = menuX ?? null;
    this.screenRecording = screenRecording;
    this.launchAtLogin = launchAtLogin;
    this.advancing = false;
    this.step = 0;
    this.root.classList.add("show");
    this.renderStep();
    playSound("sketch");
  }

  setInsets(insets?: Insets) {
    if (!insets) return;
    if (insets.top != null) this.topInset = insets.top;
    if (insets.bottom != null) this.bottomInset = insets.bottom;
    this.root.style.setProperty("--ob-top", `${this.topInset}px`);
    this.root.style.setProperty("--ob-bottom", `${this.bottomInset}px`);
  }

  updateStatus(screenRecording: boolean, launchAtLogin: boolean) {
    this.screenRecording = screenRecording;
    this.launchAtLogin = launchAtLogin;
    if (this.step === 3) this.renderStep();
  }

  onEnterDraw() {
    if (this.step !== 0) return;
    playSound("pop");
    this.advance(1, 140);
  }

  onStrokeFinished(at?: [number, number]) {
    if (this.step !== 1 || this.advancing) return;
    playSound("sparkle");
    const [cx, cy] = at ?? this.targetPos;
    this.burstSparkles(cx, cy);
    this.drawCheckmark(this.targetPos[0] + 108, this.targetPos[1] - 58);
    this.advance(2, 520);
  }

  onEnterPass() {
    if (this.step === 1 && !this.advancing) {
      this.step = 0;
      this.renderStep();
      return;
    }
    if (this.step !== 2) return;
    playSound("chime");
    this.advance(3, 220);
  }

  onCloseMode() {
    if (this.step !== null && this.step > 0) this.finish();
  }

  finish() {
    if (this.step === null) return;
    this.step = null;
    this.advancing = false;
    this.root.classList.remove("show");
    this.inkLayer.replaceChildren();
    this.fxLayer.replaceChildren();
    this.uiLayer.replaceChildren();
    this.hooks.onDone();
  }

  private advance(next: number, delayMs: number) {
    if (this.advancing || this.step === null || next <= this.step) return;
    this.advancing = true;
    const wait = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : delayMs;
    window.setTimeout(() => {
      this.advancing = false;
      if (this.step === null) return;
      this.step = next;
      this.renderStep();
    }, wait);
  }

  private burstSparkles(cx: number, cy: number) {
    this.fxLayer.replaceChildren();
    const rc = rough.svg(this.svg);
    const colors = ["#1f3fd1", "#eab308", "#d92b1f", "#16a34a"];
    for (let i = 0; i < 8; i++) {
      const ang = (Math.PI * 2 * i) / 8 + 0.25;
      const r0 = 26;
      const r1 = 56 + (i % 2) * 14;
      const ray = rc.line(
        cx + Math.cos(ang) * r0,
        cy + Math.sin(ang) * r0,
        cx + Math.cos(ang) * r1,
        cy + Math.sin(ang) * r1,
        { stroke: colors[i % colors.length], strokeWidth: 3.2, roughness: 0.9, seed: 40 + i },
      );
      ray.classList.add("ob-spark");
      this.fxLayer.append(ray);
    }
  }

  private drawCheckmark(x: number, y: number) {
    const rc = rough.svg(this.svg);
    const check = rc.linearPath(
      [
        [x - 16, y + 2],
        [x - 4, y + 15],
        [x + 22, y - 16],
      ],
      { stroke: "#16a34a", strokeWidth: 4.5, roughness: 0.9, seed: 77 },
    );
    animateRoughNode(check, 0, 260);
    this.inkLayer.append(check);
  }

  private renderStep() {
    const vw = innerWidth;
    const vh = innerHeight;
    this.inkLayer.replaceChildren();
    this.fxLayer.replaceChildren();
    this.uiLayer.replaceChildren();
    this.root.style.setProperty("--ob-top", `${this.topInset}px`);
    this.root.style.setProperty("--ob-bottom", `${this.bottomInset}px`);

    if (this.step === 0) {
      const targetMenuX = this.menuX ?? Math.min(vw - 110, Math.max(vw * 0.72, vw - 220));
      const arrowStart: [number, number] = [targetMenuX - 110, this.topInset + 104];
      const arrowMid: [number, number] = [targetMenuX - 36, this.topInset + 64];
      const arrowEnd: [number, number] = [targetMenuX, this.topInset + 10];
      this.inkLayer.append(roughArrow(this.svg, [arrowStart, arrowMid, arrowEnd], "#1f3fd1", 3.6, 120));

      const callout = document.createElement("div");
      callout.className = "ob-callout";
      callout.style.left = `${Math.max(24, targetMenuX - 330)}px`;
      callout.style.top = `${this.topInset + 92}px`;
      callout.textContent = "hey! i live up here";

      const hero = document.createElement("div");
      hero.className = "ob-hero";
      hero.setAttribute("data-ob-hit", "1");
      hero.innerHTML =
        `<div class="ob-hand-title">your whole screen is paper now.</div>` +
        `<div class="ob-wake-row">` +
        `<span class="ob-hand-sub">double-tap</span>` +
        `<button class="ob-keycap-pair" data-ob="wake" title="Double-tap Option or click here">` +
        `<kbd class="ob-keycap tap-1"><span>option</span><b>⌥</b></kbd>` +
        `<span class="ob-times">×2</span>` +
        `</button>` +
        `<span class="ob-hand-sub">to grab the pen</span>` +
        `</div>` +
        `<div class="ob-quiet-row">or press <b>⌥D</b> · <button class="ob-skip" data-ob="skip">skip</button></div>`;

      this.uiLayer.append(callout, hero);
    } else if (this.step === 1) {
      const cx = vw * 0.5;
      const cy = Math.max(this.topInset + 210, vh * 0.46);
      this.targetPos = [cx, cy];

      const rc = rough.svg(this.svg);
      const target = rc.ellipse(cx, cy, 290, 142, {
        stroke: "#d92b1f",
        strokeWidth: 3.4,
        roughness: 1.6,
        bowing: 1.4,
        strokeLineDash: [10, 8],
        seed: 5,
      });
      animateRoughNode(target, 60, 620);
      this.inkLayer.append(target);

      const label = document.createElement("div");
      label.className = "ob-target-label";
      label.style.left = `${cx}px`;
      label.style.top = `${cy}px`;
      label.innerHTML = `scribble right here`;

      const whisper = document.createElement("div");
      whisper.className = "ob-whisper";
      whisper.setAttribute("data-ob-hit", "1");
      whisper.innerHTML =
        `<span>draw anything on your screen</span>` +
        `<i>try <b>K</b> laser · <b>1–4</b> ink</i>` +
        `<button class="ob-skip" data-ob="skip">skip</button>`;

      this.uiLayer.append(label, whisper);
    } else if (this.step === 2) {
      const whisper = document.createElement("div");
      whisper.className = "ob-whisper ob-whisper-esc";
      whisper.setAttribute("data-ob-hit", "1");
      whisper.innerHTML =
        `<span class="ob-ok-tag">nice!</span>` +
        `<span class="ob-hand-inline">now hit</span>` +
        `<kbd class="ob-keycap sm tap-1"><b>esc</b></kbd>` +
        `<span class="ob-hand-inline">your drawing stays, your Mac unlocks</span>` +
        `<button class="ob-skip" data-ob="skip">skip</button>`;

      this.uiLayer.append(whisper);
    } else if (this.step === 3) {
      const pillX = vw * 0.5;
      const pillY = this.topInset + 56;
      this.inkLayer.append(
        roughArrow(
          this.svg,
          [
            [pillX + 150, pillY + 62],
            [pillX + 86, pillY + 38],
            [pillX + 14, pillY + 8],
          ],
          "#1f3fd1",
          3.2,
          140,
        ),
      );

      const pillNote = document.createElement("div");
      pillNote.className = "ob-callout ob-pill-note";
      pillNote.style.left = `${Math.max(16, Math.min(vw - 270, pillX + 152))}px`;
      pillNote.style.top = `${pillY + 54}px`;
      pillNote.textContent = "hold ⌥ anytime to doodle again";

      const srBtn = this.screenRecording
        ? `<span class="ob-pill-ok">✓ ready</span>`
        : `<button class="ob-pill-btn" data-ob="screen">allow…</button>`;
      const loginBtn = this.launchAtLogin
        ? `<button class="ob-pill-btn on" data-ob="login">✓ on</button>`
        : `<button class="ob-pill-btn" data-ob="login">turn on</button>`;

      const card = document.createElement("div");
      card.className = "ob-paper-card";
      card.setAttribute("data-ob-hit", "1");
      card.innerHTML =
        `<div class="ob-paper-head">` +
        `<div class="ob-paper-title">you're ready. go circle something.</div>` +
        `<div class="ob-paper-sub">switch apps or tabs anytime — your ink hides and comes back automatically.</div>` +
        `</div>` +
        `<div class="ob-paper-opts">` +
        `<div class="ob-opt"><div><b>Screen Recording</b><span>optional · Freeze (F), Export (⌘S), Zoom (⌃3)</span></div>${srBtn}</div>` +
        `<div class="ob-opt"><div><b>Launch at Login</b><span>always ready when you double-tap ⌥</span></div>${loginBtn}</div>` +
        `</div>` +
        `<div class="ob-paper-foot">` +
        `<span class="ob-shortcuts"><b>F</b> freeze to board · <b>⌃1</b> halo · <b>⌃2</b> spotlight · <b>⌃3</b> zoom</span>` +
        `<button class="ob-go" data-ob="done">let's go →</button>` +
        `</div>`;

      this.uiLayer.append(pillNote, card);
    }

    this.hooks.onRectsChange();
  }
}
