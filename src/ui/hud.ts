import './ui.css';
import type { HudData, RoadQuery, RoadSpline, WorldSampler } from '../core/types';

/**
 * In-game HUD: canvas speedometer, circular minimap, clock, drift score and
 * toast queue. Everything is procedural — no external assets or fonts.
 *
 * The minimap road network is rasterised once into an offscreen canvas in
 * world space, then cropped around the player each frame (north-up).
 */

const ACCENT = '#ff6a3d';
const ACCENT_2 = '#4dd8ff';
const TAU = Math.PI * 2;
const GAUGE_START = (150 * Math.PI) / 180;
const GAUGE_SWEEP = (240 * Math.PI) / 180;
const GAUGE_MAX_KPH = 240;
const GAUGE_INTERVAL_MS = 33;
const MAP_INTERVAL_MS = 40;
const TEXT_INTERVAL_MS = 200;
const MAP_VIEW_METERS = 700;
const MAP_WORLD_RES = 2048;
const HINT_MS = 10_000;
const TOAST_HOLD_MS = 1320;
const TOAST_OUT_MS = 280;

const FONT_STACK =
  '"SF Pro Display", "Segoe UI", system-ui, -apple-system, sans-serif';

interface GaugeMetrics {
  w: number;
  h: number;
  cx: number;
  cy: number;
  r: number;
  s: number;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function formatClock(timeOfDay: number): string {
  const safe = Number.isFinite(timeOfDay) ? timeOfDay : 0;
  const wrapped = ((safe % 24) + 24) % 24;
  const hours = Math.floor(wrapped);
  const minutes = Math.floor((wrapped - hours) * 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export class HUD {
  private visible = false;
  private readonly reducedMotion =
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches;

  private lastUpdate = 0;
  private lastGaugeDraw = 0;
  private lastMapDraw = 0;
  private lastTextUpdate = 0;
  private lastResizeCheck = 0;
  private needleKph = 0;
  private shownRpm = 0;

  private hintStart = 0;
  private hintFaded = false;

  private toastQueue: string[] = [];
  private toastEl: HTMLElement | null = null;
  private toastTimer = 0;
  private toastOutTimer = 0;

  private lastClock = '';
  private lastFps = '';
  private lastSurface = '';
  private lastDistance = '';
  private lastDriftScore = '';
  private drifting = false;

  // DOM
  private readonly hintEl: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly surfaceEl: HTMLElement;
  private readonly distanceEl: HTMLElement;
  private readonly driftEl: HTMLElement;
  private readonly driftScoreEl: HTMLElement;
  private readonly toastHost: HTMLElement;
  private readonly gaugeCanvas: HTMLCanvasElement;
  private readonly mapCanvas: HTMLCanvasElement;

  // Speedometer state
  private gaugeCtx: CanvasRenderingContext2D | null = null;
  private gaugeStatic: HTMLCanvasElement | null = null;
  private gaugeDpr = 1;
  private gauge: GaugeMetrics = { w: 260, h: 260, cx: 130, cy: 116, r: 96, s: 1 };
  private rpmGradient: CanvasGradient | null = null;
  private boostGradient: CanvasGradient | null = null;
  private fontSpeed = '';
  private fontUnit = '';
  private fontGear = '';
  private fontBoost = '';

  // Minimap state
  private mapCtx: CanvasRenderingContext2D | null = null;
  private mapDpr = 1;
  private mapW = 220;
  private mapH = 220;
  private mapImage: HTMLCanvasElement | null = null;
  private mapChrome: HTMLCanvasElement | null = null;
  private mapScale = 0;
  private mapWorldSize = 0;
  private mapSplineCount = -1;

  constructor(
    private root: HTMLElement,
    private roads: RoadQuery,
    private world: WorldSampler,
  ) {
    this.root.classList.add('hd-root');
    this.root.innerHTML = `
      <div class="hd-corner hd-tl">
        <div class="hd-brand">
          <span class="hd-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 26 26" focusable="false">
              <circle cx="13" cy="13" r="9" fill="none" stroke="currentColor" stroke-width="1.2" opacity="0.45"/>
              <path d="M5.5 10.5h15" stroke="currentColor" stroke-width="1.4" opacity="0.6"/>
              <path d="M7.5 16h11" stroke="#ff6a3d" stroke-width="1.8" stroke-linecap="round"/>
              <circle cx="13" cy="13" r="2.4" fill="#ff6a3d"/>
            </svg>
          </span>
          <span class="hd-brand-text"><span>HORIZON</span><b>DRIVE</b></span>
        </div>
        <div class="hd-hint">
          <div class="hd-hint-row"><kbd>WASD</kbd><span>DRIVE</span><kbd>SPACE</kbd><span>DRIFT</span></div>
          <div class="hd-hint-row"><kbd>SHIFT</kbd><span>BOOST</span><kbd>C</kbd><span>CAMERA</span><kbd>M</kbd><span>MUTE</span></div>
          <div class="hd-hint-row"><kbd>R</kbd><span>RESET</span><kbd>T</kbd><span>SPRINT</span><kbd>ESC</kbd><span>PAUSE</span></div>
        </div>
      </div>

      <div class="hd-corner hd-tr">
        <div class="hd-clockbox">
          <div class="hd-clock-label">LOCAL TIME</div>
          <div class="hd-clock">00:00</div>
          <div class="hd-clock-meta">
            <span class="hd-fps">60 FPS</span>
            <span class="hd-sep"></span>
            <span class="hd-surface" data-surface="asphalt">ASPHALT</span>
          </div>
        </div>
      </div>

      <div class="hd-corner hd-bl">
        <div class="hd-map">
          <canvas class="hd-map-canvas" width="440" height="440"></canvas>
        </div>
        <div class="hd-distance">
          <span class="hd-distance-label">DISTANCE</span>
          <span class="hd-distance-value">0.0 <i>KM</i></span>
        </div>
      </div>

      <div class="hd-corner hd-br">
        <div class="hd-speedo">
          <canvas class="hd-speedo-canvas" width="520" height="520"></canvas>
        </div>
      </div>

      <div class="hd-drift" aria-hidden="true">
        <span class="hd-drift-tag">DRIFT</span>
        <span class="hd-drift-score">0</span>
      </div>

      <div class="hd-toasts" role="status" aria-live="polite"></div>
    `;

    this.hintEl = this.must('.hd-hint');
    this.clockEl = this.must('.hd-clock');
    this.fpsEl = this.must('.hd-fps');
    this.surfaceEl = this.must('.hd-surface');
    this.distanceEl = this.must('.hd-distance-value');
    this.driftEl = this.must('.hd-drift');
    this.driftScoreEl = this.must('.hd-drift-score');
    this.toastHost = this.must('.hd-toasts');
    this.gaugeCanvas = this.must<HTMLCanvasElement>('.hd-speedo-canvas');
    this.mapCanvas = this.must<HTMLCanvasElement>('.hd-map-canvas');

    this.gaugeCtx = this.gaugeCanvas.getContext('2d');
    this.mapCtx = this.mapCanvas.getContext('2d');
    this.ensureGauge();
    this.ensureMap();
  }

  private must<T extends Element = HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`HUD: missing ${selector}`);
    return el;
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) {
      this.root.classList.toggle('visible', visible);
      return;
    }
    this.visible = visible;
    this.root.classList.toggle('visible', visible);
    if (visible) {
      this.hintStart = performance.now();
      this.hintFaded = false;
      this.hintEl.classList.remove('hd-faded');
      this.lastUpdate = performance.now();
      this.lastGaugeDraw = 0;
      this.lastMapDraw = 0;
      this.lastTextUpdate = 0;
      this.lastResizeCheck = 0;
      this.ensureGauge();
      this.ensureMap();
      this.pumpToasts();
    } else {
      this.clearToasts();
    }
  }

  update(data: HudData): void {
    if (!this.visible) return;
    const now = performance.now();
    const dt = this.lastUpdate === 0 ? 1 / 60 : Math.min(0.1, (now - this.lastUpdate) / 1000);
    this.lastUpdate = now;

    const telemetry = data.telemetry;
    const speedKph = Number.isFinite(telemetry.speedKph) ? Math.abs(telemetry.speedKph) : 0;
    const targetKph = Math.min(GAUGE_MAX_KPH, speedKph);
    const targetRpm = clamp01(Number.isFinite(telemetry.rpm) ? telemetry.rpm : 0);
    if (this.reducedMotion) {
      this.needleKph = targetKph;
      this.shownRpm = targetRpm;
    } else {
      this.needleKph += (targetKph - this.needleKph) * Math.min(1, dt * 7.5);
      this.shownRpm += (targetRpm - this.shownRpm) * Math.min(1, dt * 9);
    }

    if (now - this.lastResizeCheck >= 1000) {
      this.lastResizeCheck = now;
      this.ensureGauge();
      this.ensureMap();
    }

    if (!this.hintFaded && now - this.hintStart >= HINT_MS) {
      this.hintFaded = true;
      this.hintEl.classList.add('hd-faded');
    }

    if (telemetry.drifting !== this.drifting) {
      this.drifting = telemetry.drifting;
      this.driftEl.classList.toggle('hd-active', this.drifting);
    }

    if (now - this.lastTextUpdate >= TEXT_INTERVAL_MS) {
      this.lastTextUpdate = now;
      this.updateTexts(data);
    }

    if (now - this.lastGaugeDraw >= GAUGE_INTERVAL_MS) {
      this.lastGaugeDraw = now;
      this.drawGauge(speedKph, telemetry.gear, telemetry.boost, telemetry.boosting);
    }

    if (now - this.lastMapDraw >= MAP_INTERVAL_MS) {
      this.lastMapDraw = now;
      const px = Number.isFinite(telemetry.position.x) ? telemetry.position.x : 0;
      const pz = Number.isFinite(telemetry.position.z) ? telemetry.position.z : 0;
      const fx = Number.isFinite(telemetry.forward.x) ? telemetry.forward.x : 0;
      const fz = Number.isFinite(telemetry.forward.z) ? telemetry.forward.z : 1;
      this.drawMinimap(px, pz, fx, fz, telemetry.drifting);
    }
  }

  toast(message: string): void {
    const text = message.trim();
    if (!text || !this.visible) return;
    this.toastQueue.push(text);
    this.pumpToasts();
  }

  private updateTexts(data: HudData): void {
    const clock = formatClock(data.timeOfDay);
    if (clock !== this.lastClock) {
      this.lastClock = clock;
      this.clockEl.textContent = clock;
    }

    const fps = `${Math.max(1, Math.round(Number.isFinite(data.fps) ? data.fps : 60))} FPS`;
    if (fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsEl.textContent = fps;
    }

    const surface = data.telemetry.surface;
    if (surface !== this.lastSurface) {
      this.lastSurface = surface;
      this.surfaceEl.textContent = surface.toUpperCase();
      this.surfaceEl.dataset.surface = surface;
    }

    const distance = (Number.isFinite(data.distanceKm) ? data.distanceKm : 0).toFixed(1);
    if (distance !== this.lastDistance) {
      this.lastDistance = distance;
      this.distanceEl.innerHTML = `${distance} <i>KM</i>`;
    }

    if (this.drifting) {
      const rawScore = Number.isFinite(data.driftScore) ? data.driftScore : 0;
      const score = Math.max(0, Math.round(rawScore)).toLocaleString('en-US');
      if (score !== this.lastDriftScore) {
        this.lastDriftScore = score;
        this.driftScoreEl.textContent = score;
      }
    }
  }

  // ── Speedometer ────────────────────────────────────────────────────────

  private ensureGauge(): void {
    const canvas = this.gaugeCanvas;
    const cssW = canvas.clientWidth || 260;
    const cssH = canvas.clientHeight || 260;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width === bw && canvas.height === bh && this.gaugeStatic) return;

    canvas.width = bw;
    canvas.height = bh;
    this.gaugeCtx = canvas.getContext('2d');
    this.gaugeDpr = dpr;
    const size = Math.min(cssW, cssH);
    const s = size / 260;
    this.gauge = {
      w: cssW,
      h: cssH,
      cx: cssW / 2,
      cy: cssH * 0.445,
      r: size * 0.369,
      s,
    };
    this.fontSpeed = `800 ${42 * s}px ${FONT_STACK}`;
    this.fontUnit = `600 ${8.5 * s}px ${FONT_STACK}`;
    this.fontGear = `800 ${12.5 * s}px ${FONT_STACK}`;
    this.fontBoost = `600 ${7.5 * s}px ${FONT_STACK}`;
    this.buildGaugeStatic();
  }

  private buildGaugeStatic(): void {
    const ctx = this.gaugeCtx;
    const { w, h, cx, cy, r, s } = this.gauge;
    if (!ctx) return;

    const canvas = document.createElement('canvas');
    canvas.width = this.gaugeCanvas.width;
    canvas.height = this.gaugeCanvas.height;
    const c = canvas.getContext('2d');
    if (!c) return;
    c.setTransform(this.gaugeDpr, 0, 0, this.gaugeDpr, 0, 0);
    c.clearRect(0, 0, w, h);

    // Decorative outer ring.
    c.beginPath();
    c.arc(cx, cy, r + 13 * s, 0, TAU);
    c.strokeStyle = 'rgba(244, 247, 255, 0.045)';
    c.lineWidth = 1;
    c.stroke();

    // Base arc.
    c.beginPath();
    c.arc(cx, cy, r, GAUGE_START, GAUGE_START + GAUGE_SWEEP);
    c.strokeStyle = 'rgba(244, 247, 255, 0.09)';
    c.lineWidth = 2.2 * s;
    c.lineCap = 'round';
    c.stroke();

    // Redline arc.
    c.beginPath();
    c.arc(cx, cy, r, GAUGE_START + GAUGE_SWEEP * 0.86, GAUGE_START + GAUGE_SWEEP);
    c.strokeStyle = 'rgba(255, 106, 61, 0.42)';
    c.lineWidth = 3.4 * s;
    c.stroke();

    // Tick marks.
    c.lineCap = 'round';
    for (let i = 0; i <= 48; i += 1) {
      const angle = GAUGE_START + (i / 48) * GAUGE_SWEEP;
      const major = i % 4 === 0;
      const half = i % 2 === 0;
      const outer = r - 4 * s;
      const inner = outer - (major ? 11 * s : half ? 7 * s : 4 * s);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      c.beginPath();
      c.moveTo(cx + cos * outer, cy + sin * outer);
      c.lineTo(cx + cos * inner, cy + sin * inner);
      c.strokeStyle = major
        ? 'rgba(244, 247, 255, 0.62)'
        : half
          ? 'rgba(244, 247, 255, 0.26)'
          : 'rgba(244, 247, 255, 0.13)';
      c.lineWidth = major ? 1.6 * s : 1 * s;
      c.stroke();
    }

    // Scale labels every 40 km/h.
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `600 ${8 * s}px ${FONT_STACK}`;
    for (let i = 0; i <= 48; i += 8) {
      const angle = GAUGE_START + (i / 48) * GAUGE_SWEEP;
      const radius = r - 23 * s;
      const value = Math.round((i / 48) * GAUGE_MAX_KPH);
      c.fillStyle = value >= 200 ? 'rgba(255, 138, 92, 0.85)' : 'rgba(244, 247, 255, 0.38)';
      c.fillText(String(value), cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }

    this.gaugeStatic = canvas;

    // Gradients are tied to the context; rebuild whenever the canvas resizes.
    const rpm = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
    rpm.addColorStop(0, ACCENT_2);
    rpm.addColorStop(0.55, '#9fe8ff');
    rpm.addColorStop(0.82, ACCENT);
    rpm.addColorStop(1, '#ff3d2e');
    this.rpmGradient = rpm;

    const boost = ctx.createLinearGradient(cx - 56 * s, cy, cx + 56 * s, cy);
    boost.addColorStop(0, ACCENT_2);
    boost.addColorStop(0.55, '#8fe6ff');
    boost.addColorStop(1, ACCENT);
    this.boostGradient = boost;
  }

  private drawGauge(
    speedKph: number,
    gear: number,
    boost: number,
    boosting: boolean,
  ): void {
    const ctx = this.gaugeCtx;
    if (!ctx) return;
    const { cx, cy, r, s } = this.gauge;
    const dpr = this.gaugeDpr;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.gaugeCanvas.width, this.gaugeCanvas.height);
    if (this.gaugeStatic) ctx.drawImage(this.gaugeStatic, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // RPM arc.
    const rpmClamped = clamp01(this.shownRpm);
    if (rpmClamped > 0.002 && this.rpmGradient) {
      ctx.beginPath();
      ctx.arc(cx, cy, r + 7 * s, GAUGE_START, GAUGE_START + GAUGE_SWEEP * rpmClamped);
      ctx.strokeStyle = this.rpmGradient;
      ctx.lineWidth = 3.2 * s;
      ctx.lineCap = 'round';
      ctx.stroke();
      if (rpmClamped > 0.86) {
        ctx.save();
        ctx.shadowColor = ACCENT;
        ctx.shadowBlur = 12 * s;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Boost bar.
    const barW = 112 * s;
    const barH = 4 * s;
    const barX = cx - barW / 2;
    const barY = cy + 118 * s;
    roundRect(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fillStyle = 'rgba(244, 247, 255, 0.09)';
    ctx.fill();
    const boostClamped = clamp01(Number.isFinite(boost) ? boost : 0);
    if (boostClamped > 0.004 && this.boostGradient) {
      ctx.save();
      if (boosting) {
        ctx.shadowColor = ACCENT;
        ctx.shadowBlur = 10 * s;
      }
      roundRect(ctx, barX, barY, Math.max(barH, barW * boostClamped), barH, barH / 2);
      ctx.fillStyle = this.boostGradient;
      ctx.fill();
      ctx.restore();
    }
    ctx.font = this.fontBoost;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = boosting ? 'rgba(255, 138, 92, 0.9)' : 'rgba(244, 247, 255, 0.38)';
    ctx.fillText('BOOST', cx, cy + 111 * s);

    // Needle.
    const needleAngle = GAUGE_START + GAUGE_SWEEP * clamp01(this.needleKph / GAUGE_MAX_KPH);
    const needleLen = r - 18 * s;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(needleAngle);
    ctx.beginPath();
    ctx.moveTo(-7 * s, 0);
    ctx.lineTo(needleLen, 0);
    ctx.lineTo(-7 * s, 2.8 * s);
    ctx.lineTo(-7 * s, -2.8 * s);
    ctx.closePath();
    ctx.fillStyle = ACCENT;
    ctx.shadowColor = 'rgba(255, 106, 61, 0.85)';
    ctx.shadowBlur = 12 * s;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(2 * s, 0);
    ctx.lineTo(needleLen - 6 * s, 0);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.lineWidth = 1 * s;
    ctx.stroke();
    ctx.restore();

    // Hub.
    ctx.beginPath();
    ctx.arc(cx, cy, 8 * s, 0, TAU);
    ctx.fillStyle = '#080c14';
    ctx.fill();
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 2.8 * s, 0, TAU);
    ctx.fillStyle = ACCENT;
    ctx.fill();

    // Digital speed.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = this.fontSpeed;
    ctx.fillStyle = '#f4f7ff';
    ctx.shadowColor = 'rgba(255, 106, 61, 0.32)';
    ctx.shadowBlur = 16 * s;
    ctx.fillText(String(Math.round(Math.abs(speedKph))), cx, cy + 58 * s);
    ctx.shadowBlur = 0;
    ctx.font = this.fontUnit;
    ctx.fillStyle = 'rgba(244, 247, 255, 0.42)';
    ctx.fillText('KM/H', cx, cy + 73 * s);

    // Gear badge.
    const safeGear = Number.isFinite(gear) ? Math.floor(gear) : 0;
    const gearLabel = safeGear < 0 ? 'R' : safeGear === 0 ? 'N' : String(Math.min(6, safeGear));
    const gw = 42 * s;
    const gh = 20 * s;
    const gx = cx - gw / 2;
    const gy = cy + 82 * s;
    roundRect(ctx, gx, gy, gw, gh, 5 * s);
    ctx.fillStyle = 'rgba(8, 12, 20, 0.6)';
    ctx.fill();
    ctx.strokeStyle = gear < 0 ? 'rgba(255, 106, 61, 0.7)' : 'rgba(244, 247, 255, 0.16)';
    ctx.lineWidth = 1 * s;
    ctx.stroke();
    ctx.font = this.fontGear;
    ctx.fillStyle = gear < 0 ? ACCENT : '#f4f7ff';
    ctx.textBaseline = 'middle';
    ctx.fillText(gearLabel, cx, gy + gh / 2 + 0.5 * s);
    ctx.textBaseline = 'alphabetic';
  }

  // ── Minimap ────────────────────────────────────────────────────────────

  private ensureMap(): void {
    const canvas = this.mapCanvas;
    const cssW = canvas.clientWidth || 220;
    const cssH = canvas.clientHeight || 220;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width === bw && canvas.height === bh && this.mapChrome) return;

    canvas.width = bw;
    canvas.height = bh;
    this.mapCtx = canvas.getContext('2d');
    this.mapDpr = dpr;
    this.mapW = cssW;
    this.mapH = cssH;
    this.buildMapChrome();
    this.mapSplineCount = -1;
  }

  private rebuildMapImage(): void {
    const size = Math.max(1, this.world.size || 4000);
    if (this.mapImage && this.mapWorldSize === size && this.mapSplineCount === this.roads.splines.length) {
      return;
    }
    const res = MAP_WORLD_RES;
    const canvas = document.createElement('canvas');
    canvas.width = res;
    canvas.height = res;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scale = res / size;
    this.mapScale = scale;
    this.mapWorldSize = size;
    this.mapSplineCount = this.roads.splines.length;

    const bg = ctx.createRadialGradient(res / 2, res / 2, 0, res / 2, res / 2, res * 0.72);
    bg.addColorStop(0, '#0b1220');
    bg.addColorStop(0.65, '#080d17');
    bg.addColorStop(1, '#05080f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, res, res);

    // World-space grid: 100 m minor, 500 m major.
    const half = size / 2;
    ctx.lineWidth = 1;
    for (let m = -half; m <= half; m += 100) {
      const p = (m + half) * scale;
      const major = Math.round(m) % 500 === 0;
      ctx.strokeStyle = major ? 'rgba(120, 190, 220, 0.075)' : 'rgba(140, 190, 220, 0.03)';
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, res);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(res, p);
      ctx.stroke();
    }

    for (const spline of this.roads.splines) {
      this.paintRoad(ctx, spline, scale);
    }

    this.mapImage = canvas;
  }

  private paintRoad(ctx: CanvasRenderingContext2D, spline: RoadSpline, scale: number): void {
    const points =
      spline.samples.length >= 2
        ? spline.samples.map((sample) => sample.point)
        : spline.curve.getPoints(120);
    if (points.length < 2) return;

    const offset = this.mapWorldSize / 2;
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i];
      const x = (p.x + offset) * scale;
      const y = (p.z + offset) * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (spline.closed) ctx.closePath();

    const widthPx = Math.max(2, spline.width * scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    ctx.lineWidth = widthPx + 4;
    ctx.strokeStyle = 'rgba(77, 216, 255, 0.10)';
    ctx.stroke();

    ctx.lineWidth = widthPx + 1.6;
    ctx.strokeStyle = 'rgba(3, 6, 12, 0.85)';
    ctx.stroke();

    ctx.lineWidth = widthPx;
    ctx.strokeStyle = 'rgba(196, 218, 240, 0.66)';
    ctx.stroke();

    ctx.lineWidth = Math.max(0.9, widthPx * 0.13);
    ctx.strokeStyle = 'rgba(255, 106, 61, 0.55)';
    ctx.setLineDash([7, 9]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private buildMapChrome(): void {
    const canvas = document.createElement('canvas');
    canvas.width = this.mapCanvas.width;
    canvas.height = this.mapCanvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { mapW: w, mapH: h } = this;
    const dpr = this.mapDpr;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Inner vignette so the map reads as a lens.
    const vignette = ctx.createRadialGradient(cx, cy, radius * 0.55, cx, cy, radius);
    vignette.addColorStop(0, 'rgba(4, 7, 12, 0)');
    vignette.addColorStop(1, 'rgba(4, 7, 12, 0.62)');
    ctx.fillStyle = vignette;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    // Rim.
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 1.5, 0, TAU);
    ctx.strokeStyle = 'rgba(244, 247, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 7, 0, TAU);
    ctx.strokeStyle = 'rgba(244, 247, 255, 0.05)';
    ctx.stroke();

    // Tick ring.
    for (let i = 0; i < 72; i += 1) {
      const angle = (i / 72) * TAU - Math.PI / 2;
      const major = i % 6 === 0;
      const outer = radius - 4;
      const inner = outer - (major ? 6 : 3);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
      ctx.lineTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
      ctx.strokeStyle = major ? 'rgba(244, 247, 255, 0.34)' : 'rgba(244, 247, 255, 0.11)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // North marker.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 9px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(244, 247, 255, 0.85)';
    ctx.fillText('N', cx, 15);
    ctx.beginPath();
    ctx.moveTo(cx, 21);
    ctx.lineTo(cx - 3, 26);
    ctx.lineTo(cx + 3, 26);
    ctx.closePath();
    ctx.fillStyle = ACCENT;
    ctx.fill();

    // Scale bar.
    const barW = Math.round(w * 0.28);
    const barY = h - 20;
    const barX = cx - barW / 2;
    ctx.strokeStyle = 'rgba(244, 247, 255, 0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(barX, barY);
    ctx.lineTo(barX + barW, barY);
    ctx.moveTo(barX, barY - 3);
    ctx.lineTo(barX, barY + 2);
    ctx.moveTo(barX + barW, barY - 3);
    ctx.lineTo(barX + barW, barY + 2);
    ctx.stroke();
    const metres = Math.round((MAP_VIEW_METERS * barW) / w / 10) * 10;
    ctx.font = `600 7.5px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(244, 247, 255, 0.55)';
    ctx.fillText(`${metres} M`, cx, barY - 8);

    this.mapChrome = canvas;
  }

  private drawMinimap(px: number, pz: number, fx: number, fz: number, drifting: boolean): void {
    const ctx = this.mapCtx;
    if (!ctx) return;
    this.rebuildMapImage();
    const image = this.mapImage;
    if (!image) return;

    const { mapW: w, mapH: h, mapDpr: dpr } = this;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) / 2;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 2, 0, TAU);
    ctx.clip();
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);

    const crop = MAP_VIEW_METERS * this.mapScale;
    const offset = this.mapWorldSize / 2;
    const sx = (px + offset) * this.mapScale - crop / 2;
    const sy = (pz + offset) * this.mapScale - crop / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, sx, sy, crop, crop, 0, 0, w, h);

    // Player arrow. North is world -Z, so screen up is -Z.
    const heading = Math.atan2(fx, -fz);
    ctx.save();
    ctx.translate(cx, cy);
    if (drifting) {
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, TAU);
      ctx.strokeStyle = 'rgba(255, 106, 61, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.rotate(heading);
    ctx.shadowColor = 'rgba(77, 216, 255, 0.9)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fillStyle = '#f4f7ff';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = ACCENT_2;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    ctx.restore();

    if (this.mapChrome) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.drawImage(this.mapChrome, 0, 0, w, h);
    }
  }

  // ── Toasts ─────────────────────────────────────────────────────────────

  private pumpToasts(): void {
    if (this.toastEl || this.toastQueue.length === 0 || !this.visible) return;
    const text = this.toastQueue.shift();
    if (!text) return;
    const el = document.createElement('div');
    el.className = 'hd-toast';
    el.textContent = text;
    this.toastHost.appendChild(el);
    this.toastEl = el;
    requestAnimationFrame(() => el.classList.add('hd-in'));

    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('hd-in');
      this.toastOutTimer = window.setTimeout(() => {
        el.remove();
        this.toastEl = null;
        this.pumpToasts();
      }, TOAST_OUT_MS);
    }, TOAST_HOLD_MS);
  }

  private clearToasts(): void {
    window.clearTimeout(this.toastTimer);
    window.clearTimeout(this.toastOutTimer);
    this.toastTimer = 0;
    this.toastOutTimer = 0;
    this.toastQueue.length = 0;
    if (this.toastEl) {
      this.toastEl.remove();
      this.toastEl = null;
    }
    this.toastHost.textContent = '';
  }
}
