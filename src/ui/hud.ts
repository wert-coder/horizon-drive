import './ui.css';
import type { HudData, RoadQuery, RoadSpline, WorldSampler } from '../core/types';
import { clampVehicleId, specOf } from '../shared/vehicle-specs';

/**
 * Horizon Drive — in-game HUD.
 *
 * AAA-style telemetry layer drawn with a mix of DOM glass panels and two
 * lightweight canvases:
 *  - bottom-right: circular speedometer cluster (speed sweep, RPM bar,
 *    cyan boost arc, gear badge, chassis damage strip)
 *  - bottom-left: circular north-up minimap (roads rasterised once into an
 *    offscreen world-space canvas, cropped around the player each frame)
 *  - top-left: brand, location/time pill (clock + period + surface + FPS) and
 *    fading controls hint
 *  - top-right: drift score panel that lights up while drifting
 *  - bottom-centre: toast queue
 *  - full-screen crash flash + subtle HUD kick via `crash(intensity)`
 *
 * Everything is procedural — no external assets, fonts or network calls.
 */

const ACCENT = '#ff6a3d';
const ACCENT_2 = '#4dd8ff';
const ACCENT_WARM = '#ff8a5c';
const TEXT = '#f5f7fc';
const TAU = Math.PI * 2;

/** 270° sweep from bottom-left to bottom-right, leaving the base for the gear. */
const GAUGE_START = (135 * Math.PI) / 180;
const GAUGE_SWEEP = (270 * Math.PI) / 180;
const GAUGE_MAX_KPH = 240;
const REDLINE_FRACTION = 0.86;
const TICK_COUNT = 48;
const LABEL_EVERY = 8;

const GAUGE_INTERVAL_MS = 33;
const MAP_INTERVAL_MS = 40;
const TEXT_INTERVAL_MS = 180;
const MAP_VIEW_METERS = 700;
const MAP_WORLD_RES = 2048;
/** Coarse terrain raster resolution for the minimap relief basemap. */
const MAP_RELIEF_RES = 160;
/** Nice scale-bar lengths in metres (picked to suit the map width). */
const MAP_SCALE_STEPS = [50, 100, 150, 200, 250, 300, 400, 500];
const HINT_MS = 12_000;
const DRIFT_LINGER_MS = 1500;
const TOAST_HOLD_MS = 1500;
const TOAST_OUT_MS = 300;
const CRASH_FX_MS = 680;

const FONT_STACK =
  '"SF Pro Display", "Helvetica Neue", "Segoe UI", system-ui, -apple-system, sans-serif';

/** Dynamic minimap source used by the endless procedural highway. */
export interface EndlessMapSource {
  /** World x,z pairs of the centreline around the player. */
  fillMapPolyline(out: number[], range: number): void;
  /** World x,z,dir triples of live traffic. */
  fillMapTraffic(out: number[]): void;
}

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

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function smooth01(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixChannel(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function formatClock(timeOfDay: number): string {
  const safe = finiteOr(timeOfDay, 0);
  const wrapped = ((safe % 24) + 24) % 24;
  const hours = Math.floor(wrapped);
  const minutes = Math.floor((wrapped - hours) * 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Short cinematic label for the time of day, used beside the clock. */
function periodLabel(timeOfDay: number): string {
  const wrapped = ((finiteOr(timeOfDay, 0) % 24) + 24) % 24;
  if (wrapped < 5) return 'NIGHT';
  if (wrapped < 7.5) return 'DAWN';
  if (wrapped < 11) return 'MORNING';
  if (wrapped < 15) return 'MIDDAY';
  if (wrapped < 18) return 'AFTERNOON';
  if (wrapped < 20.5) return 'GOLDEN HOUR';
  if (wrapped < 22.5) return 'DUSK';
  return 'NIGHT';
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

const MARK_SVG = `
  <svg viewBox="0 0 28 28" focusable="false">
    <circle cx="14" cy="14" r="11.5" fill="none" stroke="currentColor" stroke-width="1.1" opacity="0.32"/>
    <circle cx="14" cy="14" r="8" fill="none" stroke="currentColor" stroke-width="0.9" opacity="0.14"/>
    <path d="M5 16.5h18" stroke="currentColor" stroke-width="1.3" opacity="0.55"/>
    <path d="M9 19.5h10" stroke="${ACCENT}" stroke-width="1.7" stroke-linecap="round"/>
    <circle cx="14" cy="13.5" r="3.1" fill="${ACCENT}"/>
  </svg>
`;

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
  /** Active speedometer scale (km/h), driven by the vehicle spec. */
  private gaugeMaxKph = GAUGE_MAX_KPH;
  private gaugeVehicleId = 'gt';

  private hintStart = 0;
  private hintFaded = false;

  private toastQueue: string[] = [];
  private toastEl: HTMLElement | null = null;
  private toastTimer = 0;
  private toastOutTimer = 0;

  private lastClock = '';
  private lastPeriod = '';
  private lastFps = '';
  private lastSurface = '';
  private lastDistance = '';
  private lastDriftScore = '';
  private lastDamagePct = -1;
  private lastHpKey = '';
  private lastStageKey = '';
  private lastWarnKey = '';
  private lastSlipPct = -1;
  private drifting = false;
  private boosting = false;
  private driftHideAt = 0;
  private crashTimer = 0;
  private hitDirTimer = 0;

  // DOM
  private readonly hintEl: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly periodEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly surfaceEl: HTMLElement;
  private readonly surfaceLabelEl: HTMLElement;
  private readonly distanceEl: HTMLElement;
  private readonly driftEl: HTMLElement;
  private readonly driftScoreEl: HTMLElement;
  private readonly driftBarEl: HTMLElement;
  private readonly damageEl: HTMLElement;
  private readonly damageValueEl: HTMLElement;
  private readonly damageBarEl: HTMLElement;
  private readonly healthValueEl: HTMLElement;
  private readonly healthBarEl: HTMLElement;
  private readonly warnLampEls: Record<string, HTMLElement>;
  private readonly hitDirEl: HTMLElement;
  private readonly hitDirTextEl: HTMLElement;
  private readonly toastHost: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly gaugeCanvas: HTMLCanvasElement;
  private readonly mapCanvas: HTMLCanvasElement;
  private readonly mapEl: HTMLElement;

  // Speedometer state
  private gaugeCtx: CanvasRenderingContext2D | null = null;
  private gaugeStatic: HTMLCanvasElement | null = null;
  private gaugeDpr = 1;
  private gauge: GaugeMetrics = { w: 300, h: 300, cx: 150, cy: 150, r: 102, s: 1 };
  private speedGradient: CanvasGradient | null = null;
  private rpmGradient: CanvasGradient | null = null;
  private boostGradient: CanvasGradient | null = null;
  private fontSpeed = '';
  private fontUnit = '';
  private fontGear = '';
  private fontMicro = '';

  // Minimap state
  private mapCtx: CanvasRenderingContext2D | null = null;
  private mapDpr = 1;
  private mapW = 210;
  private mapH = 210;
  private mapImage: HTMLCanvasElement | null = null;
  private mapChrome: HTMLCanvasElement | null = null;
  private mapScale = 0;
  private mapWorldSize = 0;
  private mapSplineCount = -1;
  private mapScaleMetres = 0;
  private mapScaleBarPx = 0;
  private mapFocusX = 0;
  private mapFocusZ = 0;
  private endlessMap: EndlessMapSource | null = null;
  private readonly endlessRoad: number[] = [];
  private readonly endlessTraffic: number[] = [];

  constructor(
    private root: HTMLElement,
    private roads: RoadQuery,
    private world: WorldSampler,
  ) {
    this.root.classList.add('hd-root');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.innerHTML = `
      <div class="hd-vignette" aria-hidden="true"></div>

      <header class="hd-corner hd-tl">
        <div class="hd-brand">
          <span class="hd-brand-mark" aria-hidden="true">${MARK_SVG}</span>
          <span class="hd-brand-text"><b>HORIZON</b><span>DRIVE</span></span>
        </div>

        <div class="hd-status">
          <span class="hd-clock-wrap">
            <svg class="hd-status-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.25"/>
              <path d="M8 4.6V8l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="hd-clock">00:00</span>
            <span class="hd-period">DAY</span>
          </span>
          <span class="hd-status-divider" aria-hidden="true"></span>
          <span class="hd-surface" data-surface="asphalt">
            <i class="hd-surface-dot" aria-hidden="true"></i>
            <span class="hd-surface-label">ASPHALT</span>
          </span>
          <span class="hd-status-divider hd-status-divider-fps" aria-hidden="true"></span>
          <span class="hd-fps">60 FPS</span>
        </div>

        <div class="hd-hint">
          <div class="hd-hint-row"><kbd>WASD</kbd><span>DRIVE</span><kbd>X</kbd><span>DRIFT</span><kbd>SHIFT</kbd><span>BOOST</span><kbd>SPACE</kbd><span>HORN</span></div>
          <div class="hd-hint-row"><kbd>C</kbd><span>CAMERA</span><kbd>T</kbd><span>SPRINT</span><kbd>R</kbd><span>RESET</span><kbd>ESC</kbd><span>PAUSE</span></div>
        </div>
      </header>

      <aside class="hd-drift" aria-hidden="true">
        <div class="hd-drift-head">
          <span class="hd-drift-tag">DRIFT</span>
          <span class="hd-drift-unit">SCORE</span>
        </div>
        <div class="hd-drift-score">0</div>
        <div class="hd-drift-bar"><i></i></div>
      </aside>

      <div class="hd-corner hd-bl">
        <div class="hd-map">
          <span class="hd-map-mode" aria-hidden="true">ENDLESS</span>
          <canvas class="hd-map-canvas" width="440" height="440"></canvas>
        </div>
        <div class="hd-distance">
          <span class="hd-distance-label">DISTANCE</span>
          <span class="hd-distance-value">0.0 <i>KM</i></span>
        </div>
      </div>

      <div class="hd-corner hd-br">
        <div class="hd-damage" aria-hidden="true">
          <div class="hd-damage-top">
            <span class="hd-damage-label">CHASSIS</span>
            <span class="hd-damage-value">0%</span>
          </div>
          <div class="hd-damage-track"><i></i></div>
          <div class="hd-health-top">
            <span class="hd-health-label">INTEGRITY</span>
            <span class="hd-health-value">100 / 100 HP</span>
          </div>
          <div class="hd-health-track"><i></i></div>
          <div class="hd-warn" aria-hidden="true">
            <span class="hd-warn-lamp" data-warn="engine">ENG</span>
            <span class="hd-warn-lamp" data-warn="oil">OIL</span>
            <span class="hd-warn-lamp" data-warn="temp">TEMP</span>
          </div>
        </div>
        <div class="hd-speedo">
          <canvas class="hd-speedo-canvas" width="600" height="600"></canvas>
        </div>
      </div>

      <div class="hd-hitdir" aria-hidden="true">
        <i class="hd-hitdir-arrow"></i>
        <span class="hd-hitdir-text"></span>
      </div>
      <div class="hd-toasts" role="status" aria-live="polite"></div>
      <div class="hd-flash" aria-hidden="true"></div>
    `;

    this.hintEl = this.must('.hd-hint');
    this.clockEl = this.must('.hd-clock');
    this.periodEl = this.must('.hd-period');
    this.fpsEl = this.must('.hd-fps');
    this.surfaceEl = this.must('.hd-surface');
    this.surfaceLabelEl = this.must('.hd-surface-label');
    this.distanceEl = this.must('.hd-distance-value');
    this.driftEl = this.must('.hd-drift');
    this.driftScoreEl = this.must('.hd-drift-score');
    this.driftBarEl = this.must('.hd-drift-bar i');
    this.damageEl = this.must('.hd-damage');
    this.damageValueEl = this.must('.hd-damage-value');
    this.damageBarEl = this.must('.hd-damage-track i');
    this.healthValueEl = this.must('.hd-health-value');
    this.healthBarEl = this.must('.hd-health-track i');
    this.warnLampEls = {
      engine: this.must('.hd-warn-lamp[data-warn="engine"]'),
      oil: this.must('.hd-warn-lamp[data-warn="oil"]'),
      temp: this.must('.hd-warn-lamp[data-warn="temp"]'),
    };
    this.hitDirEl = this.must('.hd-hitdir');
    this.hitDirTextEl = this.must('.hd-hitdir-text');
    this.toastHost = this.must('.hd-toasts');
    this.flashEl = this.must('.hd-flash');
    this.gaugeCanvas = this.must<HTMLCanvasElement>('.hd-speedo-canvas');
    this.mapCanvas = this.must<HTMLCanvasElement>('.hd-map-canvas');
    this.mapEl = this.must<HTMLElement>('.hd-map');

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

  /**
   * Switch the minimap between the static world raster and a live local
   * ribbon. Passing null restores the static map on the next frame.
   */
  setEndlessMap(source: EndlessMapSource | null): void {
    this.endlessMap = source;
    this.mapEl.classList.toggle('is-endless', source !== null);
    if (!source) this.mapSplineCount = -1;
  }

  /** QA readback: scale-bar accuracy and basemap/relief presence. */
  getMapDebug(): {
    viewMetres: number;
    scaleMetres: number;
    scaleBarPx: number;
    mapWidth: number;
    relief: boolean;
    endless: boolean;
    focusX: number;
    focusZ: number;
  } {
    return {
      viewMetres: MAP_VIEW_METERS,
      scaleMetres: this.mapScaleMetres,
      scaleBarPx: +this.mapScaleBarPx.toFixed(2),
      mapWidth: +this.mapW.toFixed(1),
      relief: this.mapImage !== null,
      endless: this.endlessMap !== null,
      focusX: +this.mapFocusX.toFixed(1),
      focusZ: +this.mapFocusZ.toFixed(1),
    };
  }

  setVisible(visible: boolean): void {
    // `#hud` ships aria-hidden in index.html; only expose the live layer while
    // it is actually on screen so the toast live region can be announced.
    this.root.setAttribute('aria-hidden', visible ? 'false' : 'true');
    if (this.visible === visible) {
      this.root.classList.toggle('visible', visible);
      return;
    }
    this.visible = visible;
    this.root.classList.toggle('visible', visible);
    this.damageEl.classList.toggle('hd-visible', visible);
    if (visible) {
      this.hintStart = performance.now();
      this.hintFaded = false;
      this.hintEl.classList.remove('hd-faded');
      this.lastUpdate = performance.now();
      this.lastGaugeDraw = 0;
      this.lastMapDraw = 0;
      this.lastTextUpdate = 0;
      this.lastResizeCheck = 0;
      this.lastHpKey = '';
      this.lastStageKey = '';
      this.lastWarnKey = '';
      this.lastDamagePct = -1;
      this.ensureGauge();
      this.ensureMap();
      this.pumpToasts();
    } else {
      this.clearToasts();
      this.resetCrashFx();
      this.clearHitDir();
      this.setStage('');
      this.drifting = false;
      this.boosting = false;
      this.root.classList.remove('hd-boosting');
      this.driftHideAt = 0;
      this.driftEl.classList.remove('hd-active', 'hd-hot');
    }
  }

  update(data: HudData): void {
    if (!this.visible || !data || !data.telemetry) return;
    const now = performance.now();
    const dt = this.lastUpdate === 0 ? 1 / 60 : Math.min(0.1, (now - this.lastUpdate) / 1000);
    this.lastUpdate = now;

    const telemetry = data.telemetry;
    const vehicleId = clampVehicleId(telemetry.vehicleId, 'gt');
    if (vehicleId !== this.gaugeVehicleId) {
      this.gaugeVehicleId = vehicleId;
      const max = specOf(vehicleId).hudMaxKph;
      if (Number.isFinite(max) && max >= 100) {
        this.gaugeMaxKph = max;
        this.gaugeStatic = null;
        this.ensureGauge();
      }
    }
    const speedKph = Math.abs(finiteOr(telemetry.speedKph, 0));
    const targetKph = Math.min(this.gaugeMaxKph, speedKph);
    const targetRpm = clamp01(finiteOr(telemetry.rpm, 0));
    const boost = clamp01(finiteOr(telemetry.boost, 0));
    const boosting = telemetry.boosting === true;
    const driftingNow = telemetry.drifting === true;

    if (boosting !== this.boosting) {
      this.boosting = boosting;
      this.root.classList.toggle('hd-boosting', boosting);
    }

    if (this.reducedMotion) {
      this.needleKph = targetKph;
      this.shownRpm = targetRpm;
    } else {
      this.needleKph += (targetKph - this.needleKph) * Math.min(1, dt * 8);
      this.shownRpm += (targetRpm - this.shownRpm) * Math.min(1, dt * 10);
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

    // Drift panel: lights up while drifting, lingers briefly so the score
    // reads after the slide finishes.
    if (driftingNow) {
      this.driftHideAt = 0;
      if (!this.drifting) {
        this.drifting = true;
        this.driftEl.classList.add('hd-active');
      }
    } else if (this.drifting && this.driftHideAt === 0) {
      this.driftHideAt = now + DRIFT_LINGER_MS;
    }
    if (this.driftHideAt !== 0 && now >= this.driftHideAt) {
      this.driftHideAt = 0;
      this.drifting = false;
      this.driftEl.classList.remove('hd-active', 'hd-hot');
    }

    const slipPct = Math.round(clamp01(finiteOr(telemetry.slip, 0)) * 100);
    if (slipPct !== this.lastSlipPct) {
      this.lastSlipPct = slipPct;
      this.driftBarEl.style.transform = `scaleX(${(slipPct / 100).toFixed(2)})`;
    }
    // Kept outside the change guard so re-entering a drift at the same slip
    // value still restores the "hot" glow removed when the panel hid.
    this.driftEl.classList.toggle('hd-hot', slipPct >= 60);

    if (now - this.lastTextUpdate >= TEXT_INTERVAL_MS) {
      this.lastTextUpdate = now;
      this.updateTexts(data);
    }

    if (now - this.lastGaugeDraw >= GAUGE_INTERVAL_MS) {
      this.lastGaugeDraw = now;
      this.drawGauge(speedKph, telemetry.gear, boost, boosting);
    }

    if (now - this.lastMapDraw >= MAP_INTERVAL_MS) {
      this.lastMapDraw = now;
      const px = finiteOr(telemetry.position?.x, 0);
      const pz = finiteOr(telemetry.position?.z, 0);
      const fx = finiteOr(telemetry.forward?.x, 0);
      const fz = finiteOr(telemetry.forward?.z, 1);
      this.drawMinimap(px, pz, fx, fz, this.drifting);
    }
  }

  toast(message: string): void {
    const text = message.trim();
    if (!text || !this.visible) return;
    this.toastQueue.push(text);
    this.pumpToasts();
  }

  /**
   * Replace whatever toast is showing/queued and show this one right away.
   * Used for live mode switches (camera cycle) so rapid presses update one
   * toast instead of building a backlog.
   */
  toastInstant(message: string): void {
    const text = message.trim();
    if (!text || !this.visible) return;
    this.clearToasts();
    this.toastQueue.push(text);
    this.pumpToasts();
  }

  /**
   * Impact feedback. `intensity` is 0..1 and scales the screen-edge flash and
   * the HUD kick. Optional `hpLoss` + `direction`/`side` drive the directional
   * damage popup and heavy-hit flash. Repeated calls restart the FX.
   */
  crash(
    intensity: number,
    hpLoss = 0,
    direction?: string,
    side?: 'left' | 'right',
  ): void {
    if (!this.visible) return;
    const amount = clamp01(finiteOr(intensity, 0.5));
    const loss = Number.isFinite(hpLoss) ? Math.max(0, hpLoss) : 0;
    if (amount < 0.02) return;
    const lossBoost = clamp01(loss / 40);

    window.clearTimeout(this.crashTimer);

    this.flashEl.style.setProperty('--hd-crash', clamp01(amount * 0.72 + lossBoost * 0.45).toFixed(3));
    this.flashEl.classList.remove('hd-impact');
    // Restart the CSS animations.
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('hd-impact');

    this.damageEl.classList.remove('hd-hit');
    void this.damageEl.offsetWidth;
    this.damageEl.classList.add('hd-hit');

    if (direction) this.showHitDirection(direction, side, loss);

    if (!this.reducedMotion) {
      this.root.style.setProperty('--hd-shake', (0.35 + amount * 0.65).toFixed(3));
      this.root.classList.remove('hd-shake');
      void this.root.offsetWidth;
      this.root.classList.add('hd-shake');
    }

    this.crashTimer = window.setTimeout(() => this.resetCrashFx(), CRASH_FX_MS);
  }

  /** Directional damage popup around the centre reticle. */
  private showHitDirection(
    direction: string,
    side: 'left' | 'right' | undefined,
    hpLoss: number,
  ): void {
    let dir = 'front';
    const s = side === 'left' ? 'left' : side === 'right' ? 'right' : '';
    switch (direction) {
      case 'rear':
        dir = 'rear';
        break;
      case 'side':
        dir = s || 'left';
        break;
      case 'front-corner':
        dir = s ? `front-${s}` : 'front';
        break;
      case 'rear-corner':
        dir = s ? `rear-${s}` : 'rear';
        break;
      default:
        dir = 'front';
        break;
    }
    this.clearHitDir();
    this.hitDirTextEl.textContent =
      hpLoss >= 0.5 ? `-${Math.max(1, Math.round(hpLoss))} HP` : 'IMPACT';
    this.hitDirEl.dataset.dir = dir;
    this.hitDirEl.classList.add('hd-show', `hd-dir-${dir}`);
    const timer = window.setTimeout(() => this.clearHitDir(), 1150);
    this.hitDirTimer = timer;
  }

  private clearHitDir(): void {
    if (this.hitDirTimer) {
      window.clearTimeout(this.hitDirTimer);
      this.hitDirTimer = 0;
    }
    this.hitDirEl.classList.remove(
      'hd-show',
      'hd-dir-front',
      'hd-dir-rear',
      'hd-dir-left',
      'hd-dir-right',
      'hd-dir-front-left',
      'hd-dir-front-right',
      'hd-dir-rear-left',
      'hd-dir-rear-right',
    );
    this.hitDirEl.removeAttribute('data-dir');
  }

  /** Apply a damage-stage class to the HUD root and vitals card. */
  private setStage(stage: string): void {
    if (stage === this.lastStageKey) return;
    const stages = ['light', 'moderate', 'heavy', 'critical', 'wrecked'];
    for (const s of stages) {
      this.root.classList.remove(`hd-state-${s}`);
      this.damageEl.classList.remove(`hd-stage-${s}`);
    }
    this.lastStageKey = stage;
    if (stage && stages.includes(stage)) {
      this.root.classList.add(`hd-state-${stage}`);
      this.damageEl.classList.add(`hd-stage-${stage}`);
    }
  }

  private resetCrashFx(): void {
    window.clearTimeout(this.crashTimer);
    this.crashTimer = 0;
    this.flashEl.classList.remove('hd-impact');
    this.root.classList.remove('hd-shake');
    this.damageEl.classList.remove('hd-hit');
  }

  private updateTexts(data: HudData): void {
    const clock = formatClock(data.timeOfDay);
    if (clock !== this.lastClock) {
      this.lastClock = clock;
      this.clockEl.textContent = clock;
    }

    const period = periodLabel(data.timeOfDay);
    if (period !== this.lastPeriod) {
      this.lastPeriod = period;
      this.periodEl.textContent = period;
    }

    const fps = `${Math.max(1, Math.round(finiteOr(data.fps, 60)))} FPS`;
    if (fps !== this.lastFps) {
      this.lastFps = fps;
      this.fpsEl.textContent = fps;
    }

    const surfaceRaw = data.telemetry.surface;
    const surface = typeof surfaceRaw === 'string' && surfaceRaw.length > 0 ? surfaceRaw : 'asphalt';
    if (surface !== this.lastSurface) {
      this.lastSurface = surface;
      this.surfaceEl.dataset.surface = surface;
      this.surfaceLabelEl.textContent = surface.toUpperCase();
    }

    const distance = finiteOr(data.distanceKm, 0).toFixed(1);
    if (distance !== this.lastDistance) {
      this.lastDistance = distance;
      this.distanceEl.innerHTML = `${distance} <i>KM</i>`;
    }

    if (this.drifting) {
      const rawScore = finiteOr(data.driftScore, 0);
      const score = Math.max(0, Math.round(rawScore)).toLocaleString('en-US');
      if (score !== this.lastDriftScore) {
        this.lastDriftScore = score;
        this.driftScoreEl.textContent = score;
      }
    }

    // Vehicle damage strip + integrity + warning lamps.
    const telemetry = data.telemetry;
    const rawDamage = telemetry.damage;
    const vehicleId = clampVehicleId(telemetry.vehicleId, 'gt');
    const spec = specOf(vehicleId);
    const maxHp = Math.max(1, finiteOr(telemetry.maxHp, spec.maxHp));
    const hp = Math.max(
      0,
      Math.min(maxHp, finiteOr(telemetry.hp, maxHp * (1 - clamp01(finiteOr(rawDamage, 0))))),
    );
    const wrecked = data.wrecked === true || telemetry.wrecked === true || hp <= 0;
    const damage = wrecked ? 1 : Math.max(0, Math.min(1, 1 - hp / maxHp));
    const pct = Math.round(damage * 100);
    if (pct !== this.lastDamagePct) {
      this.lastDamagePct = pct;
      this.damageValueEl.textContent = `${pct}%`;
      this.damageBarEl.style.width = `${pct}%`;
      this.damageEl.classList.toggle('hd-critical', pct >= 65);
      this.damageEl.classList.toggle('hd-damaged', pct > 2);
    }
    const hpShown = Math.max(0, Math.ceil(hp - 1e-6));
    const hpKey = `${hpShown}/${Math.round(maxHp)}`;
    if (hpKey !== this.lastHpKey) {
      this.lastHpKey = hpKey;
      this.healthValueEl.textContent = `${hpShown} / ${Math.round(maxHp)} HP`;
      const frac = Math.max(0, Math.min(1, hp / maxHp));
      this.healthBarEl.style.width = `${(frac * 100).toFixed(1)}%`;
    }
    const stageRaw = typeof telemetry.damageStage === 'string' ? telemetry.damageStage : '';
    const stage = wrecked
      ? 'wrecked'
      : stageRaw === 'light' ||
          stageRaw === 'moderate' ||
          stageRaw === 'heavy' ||
          stageRaw === 'critical'
        ? stageRaw
        : damage >= 0.75
          ? 'critical'
          : damage >= 0.5
            ? 'heavy'
            : damage >= 0.25
              ? 'moderate'
              : damage > 0
                ? 'light'
                : 'healthy';
    this.setStage(stage === 'healthy' ? '' : stage);
    this.damageEl.classList.toggle('hd-hp-warn', damage >= 0.5);
    this.damageEl.classList.toggle('hd-hp-crit', damage >= 0.75 || wrecked);
    this.damageEl.classList.toggle('hd-wrecked', wrecked);
    const warnKey = `${stage === 'heavy' || stage === 'critical' || stage === 'wrecked' ? 'E' : ''}${stage === 'critical' || stage === 'wrecked' ? 'T' : ''}${stage === 'wrecked' ? 'O' : ''}`;
    if (warnKey !== this.lastWarnKey) {
      this.lastWarnKey = warnKey;
      this.warnLampEls.engine.classList.toggle('hd-lit', warnKey.includes('E'));
      this.warnLampEls.temp.classList.toggle('hd-lit', warnKey.includes('T'));
      this.warnLampEls.oil.classList.toggle('hd-lit', warnKey.includes('O'));
    }
  }

  // ── Speedometer ────────────────────────────────────────────────────────

  private ensureGauge(): void {
    const canvas = this.gaugeCanvas;
    const cssW = canvas.clientWidth || 300;
    const cssH = canvas.clientHeight || 300;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width === bw && canvas.height === bh && this.gaugeStatic) return;

    canvas.width = bw;
    canvas.height = bh;
    this.gaugeCtx = canvas.getContext('2d');
    this.gaugeDpr = dpr;
    const size = Math.min(cssW, cssH);
    const s = size / 300;
    this.gauge = {
      w: cssW,
      h: cssH,
      cx: cssW / 2,
      cy: cssH / 2,
      r: size * 0.34,
      s,
    };
    this.fontSpeed = `800 ${58 * s}px ${FONT_STACK}`;
    this.fontUnit = `700 ${8.5 * s}px ${FONT_STACK}`;
    this.fontGear = `800 ${13 * s}px ${FONT_STACK}`;
    this.fontMicro = `700 ${7.2 * s}px ${FONT_STACK}`;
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

    // Outer hairline rings.
    c.beginPath();
    c.arc(cx, cy, r + 17 * s, 0, TAU);
    c.strokeStyle = 'rgba(245, 247, 252, 0.055)';
    c.lineWidth = 1;
    c.stroke();

    c.beginPath();
    c.arc(cx, cy, r - 40 * s, 0, TAU);
    c.strokeStyle = 'rgba(245, 247, 252, 0.035)';
    c.lineWidth = 1;
    c.stroke();

    // Speed track.
    c.beginPath();
    c.arc(cx, cy, r, GAUGE_START, GAUGE_START + GAUGE_SWEEP);
    c.strokeStyle = 'rgba(245, 247, 252, 0.085)';
    c.lineWidth = 3.6 * s;
    c.lineCap = 'round';
    c.stroke();

    // Redline arc.
    c.beginPath();
    c.arc(
      cx,
      cy,
      r,
      GAUGE_START + GAUGE_SWEEP * REDLINE_FRACTION,
      GAUGE_START + GAUGE_SWEEP,
    );
    c.strokeStyle = 'rgba(255, 92, 48, 0.5)';
    c.lineWidth = 4.2 * s;
    c.stroke();

    // Tick marks.
    c.lineCap = 'round';
    for (let i = 0; i <= TICK_COUNT; i += 1) {
      const angle = GAUGE_START + (i / TICK_COUNT) * GAUGE_SWEEP;
      const major = i % 4 === 0;
      const half = i % 2 === 0;
      const outer = r - 5 * s;
      const inner = outer - (major ? 12 * s : half ? 8 * s : 5 * s);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      c.beginPath();
      c.moveTo(cx + cos * outer, cy + sin * outer);
      c.lineTo(cx + cos * inner, cy + sin * inner);
      c.strokeStyle = major
        ? 'rgba(245, 247, 252, 0.56)'
        : half
          ? 'rgba(245, 247, 252, 0.24)'
          : 'rgba(245, 247, 252, 0.12)';
      c.lineWidth = major ? 1.6 * s : 1 * s;
      c.stroke();
    }

    // Scale labels every 40 km/h.
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `600 ${9 * s}px ${FONT_STACK}`;
    for (let i = 0; i <= TICK_COUNT; i += LABEL_EVERY) {
      const angle = GAUGE_START + (i / TICK_COUNT) * GAUGE_SWEEP;
      const radius = r - 27 * s;
      const value = Math.round((i / TICK_COUNT) * this.gaugeMaxKph);
      c.fillStyle =
        value >= this.gaugeMaxKph * 0.8 ? 'rgba(255, 138, 92, 0.9)' : 'rgba(245, 247, 252, 0.42)';
      c.fillText(String(value), cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }

    // Boost track (outer ring).
    c.beginPath();
    c.arc(cx, cy, r + 9 * s, GAUGE_START, GAUGE_START + GAUGE_SWEEP);
    c.strokeStyle = 'rgba(245, 247, 252, 0.06)';
    c.lineWidth = 2.4 * s;
    c.lineCap = 'round';
    c.stroke();

    this.gaugeStatic = canvas;

    // Gradients are tied to the live context; rebuild whenever the canvas resizes.
    const speed = ctx.createLinearGradient(cx - r, cy + r, cx + r, cy - r);
    speed.addColorStop(0, '#ffd0a6');
    speed.addColorStop(0.45, ACCENT_WARM);
    speed.addColorStop(0.82, ACCENT);
    speed.addColorStop(1, '#ff3d2e');
    this.speedGradient = speed;

    const rpm = ctx.createLinearGradient(cx - 46 * s, cy, cx + 46 * s, cy);
    rpm.addColorStop(0, ACCENT_2);
    rpm.addColorStop(0.5, '#9fe8ff');
    rpm.addColorStop(0.8, ACCENT);
    rpm.addColorStop(1, '#ff3d2e');
    this.rpmGradient = rpm;

    const boost = ctx.createLinearGradient(cx - 56 * s, cy, cx + 56 * s, cy);
    boost.addColorStop(0, ACCENT_2);
    boost.addColorStop(0.6, '#8fe6ff');
    boost.addColorStop(1, '#ffb46e');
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
    const frac = clamp01(this.needleKph / this.gaugeMaxKph);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.gaugeCanvas.width, this.gaugeCanvas.height);
    if (this.gaugeStatic) ctx.drawImage(this.gaugeStatic, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Ticks brighten as the needle sweeps past them.
    ctx.lineCap = 'round';
    const litTicks = Math.floor(frac * TICK_COUNT);
    for (let i = 0; i <= litTicks; i += 1) {
      const angle = GAUGE_START + (i / TICK_COUNT) * GAUGE_SWEEP;
      const major = i % 4 === 0;
      const half = i % 2 === 0;
      const outer = r - 5 * s;
      const inner = outer - (major ? 12 * s : half ? 8 * s : 5 * s);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(cx + cos * outer, cy + sin * outer);
      ctx.lineTo(cx + cos * inner, cy + sin * inner);
      ctx.strokeStyle = major
        ? 'rgba(255, 206, 170, 0.82)'
        : half
          ? 'rgba(255, 196, 156, 0.42)'
          : 'rgba(255, 190, 150, 0.24)';
      ctx.lineWidth = major ? 1.6 * s : 1 * s;
      ctx.stroke();
    }

    // Speed sweep.
    if (frac > 0.002 && this.speedGradient) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, GAUGE_START, GAUGE_START + GAUGE_SWEEP * frac);
      ctx.strokeStyle = this.speedGradient;
      ctx.lineWidth = (3.6 + 1.2 * frac) * s;
      ctx.lineCap = 'round';
      if (frac > 0.35) {
        ctx.shadowColor = frac > 0.78 ? 'rgba(255, 92, 48, 0.9)' : 'rgba(255, 190, 150, 0.55)';
        ctx.shadowBlur = (8 + 26 * frac) * s;
      }
      ctx.stroke();
      ctx.restore();

      const tipAngle = GAUGE_START + GAUGE_SWEEP * frac;
      ctx.save();
      ctx.shadowColor = ACCENT;
      ctx.shadowBlur = (10 + 16 * frac) * s;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(tipAngle) * r, cy + Math.sin(tipAngle) * r, (3.2 + 1.6 * frac) * s, 0, TAU);
      ctx.fillStyle = '#fff5ec';
      ctx.fill();
      ctx.restore();
    }

    // Boost arc (outer).
    const b = clamp01(boost);
    if (b > 0.004 && this.boostGradient) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r + 9 * s, GAUGE_START, GAUGE_START + GAUGE_SWEEP * b);
      ctx.strokeStyle = this.boostGradient;
      ctx.lineWidth = 2.4 * s;
      ctx.lineCap = 'round';
      if (boosting) {
        ctx.shadowColor = ACCENT_2;
        ctx.shadowBlur = 12 * s;
      }
      ctx.stroke();
      ctx.restore();
    }

    // RPM bar inside the top of the dial.
    const rpmClamped = clamp01(this.shownRpm);
    const barW = 92 * s;
    const barH = 3.2 * s;
    const barX = cx - barW / 2;
    const barY = cy - 54 * s;
    roundRect(ctx, barX, barY, barW, barH, barH / 2);
    ctx.fillStyle = 'rgba(245, 247, 252, 0.1)';
    ctx.fill();
    if (rpmClamped > 0.004 && this.rpmGradient) {
      ctx.save();
      if (rpmClamped > 0.86) {
        ctx.shadowColor = ACCENT;
        ctx.shadowBlur = 10 * s;
      }
      roundRect(ctx, barX, barY, Math.max(barH, barW * rpmClamped), barH, barH / 2);
      ctx.fillStyle = this.rpmGradient;
      ctx.fill();
      ctx.restore();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = this.fontMicro;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.36)';
    ctx.fillText('R P M', cx, cy - 63 * s);

    // Digital speed: digits swell and glow as the needle climbs, so the
    // readout itself feels faster rather than only reporting a bigger number.
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    ctx.font = this.fontSpeed;
    ctx.fillStyle = '#f8faff';
    ctx.shadowColor = frac > 0.7 ? 'rgba(255, 112, 58, 0.85)' : 'rgba(255, 106, 61, 0.34)';
    ctx.shadowBlur = (18 + 30 * frac * frac) * s;
    const grow = 1 + 0.085 * frac * frac;
    ctx.translate(cx, cy + 6 * s);
    ctx.scale(grow, grow);
    ctx.fillText(String(Math.round(speedKph)), 0, 0);
    ctx.restore();

    ctx.font = this.fontUnit;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.5)';
    ctx.fillText('K M / H', cx, cy + 23 * s);

    // Gear badge.
    const safeGear = Number.isFinite(gear) ? Math.floor(gear) : 0;
    const gearLabel = safeGear < 0 ? 'R' : safeGear === 0 ? 'N' : String(Math.min(6, safeGear));
    const gw = 46 * s;
    const gh = 22 * s;
    const gx = cx - gw / 2;
    const gy = cy + 38 * s;
    roundRect(ctx, gx, gy, gw, gh, 6 * s);
    ctx.fillStyle = 'rgba(7, 11, 19, 0.72)';
    ctx.fill();
    ctx.strokeStyle =
      safeGear < 0 ? 'rgba(255, 106, 61, 0.75)' : 'rgba(245, 247, 252, 0.16)';
    ctx.lineWidth = 1 * s;
    ctx.stroke();
    ctx.font = this.fontGear;
    ctx.fillStyle = safeGear < 0 ? ACCENT : '#f8faff';
    ctx.textBaseline = 'middle';
    ctx.fillText(gearLabel, cx, gy + gh / 2 + 0.8 * s);

    // Boost readout under the gear.
    ctx.font = this.fontMicro;
    const boostPct = Math.round(clamp01(boost) * 100);
    ctx.fillStyle = boosting
      ? 'rgba(77, 216, 255, 0.95)'
      : boost > 0.02
        ? 'rgba(245, 247, 252, 0.46)'
        : 'rgba(245, 247, 252, 0.24)';
    ctx.fillText(`BOOST ${boostPct}%`, cx, cy + 74 * s);
    ctx.textBaseline = 'alphabetic';
  }

  // ── Minimap ────────────────────────────────────────────────────────────

  private ensureMap(): void {
    const canvas = this.mapCanvas;
    const cssW = canvas.clientWidth || 210;
    const cssH = canvas.clientHeight || 210;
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

  /**
   * Hillshaded biome raster for the static world map. Sampled on a coarse grid
   * (reliefAt = terrain only, no road blending) then upscaled with smoothing,
   * so it stays a one-off ~30 ms build instead of touching the frame budget.
   */
  private buildReliefCanvas(size: number): HTMLCanvasElement | null {
    const n = MAP_RELIEF_RES;
    const canvas = document.createElement('canvas');
    canvas.width = n;
    canvas.height = n;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const heights = new Float32Array(n * n);
    const step = size / (n - 1);
    const half = size / 2;
    const reliefAt = this.world.reliefAt;
    for (let r = 0; r < n; r += 1) {
      const z = -half + r * step;
      for (let c = 0; c < n; c += 1) {
        const x = -half + c * step;
        heights[r * n + c] = reliefAt
          ? reliefAt.call(this.world, x, z)
          : this.world.heightAt(x, z);
      }
    }

    const image = ctx.createImageData(n, n);
    const data = image.data;
    // Light from the north-west, matching the map's upper-left readability.
    const lx = -0.5;
    const ly = 0.66;
    const lz = -0.56;
    for (let r = 0; r < n; r += 1) {
      const z = -half + r * step;
      for (let c = 0; c < n; c += 1) {
        const i = r * n + c;
        const x = -half + c * step;
        const h = heights[i];
        const hl = heights[r * n + (c > 0 ? c - 1 : c)];
        const hr = heights[r * n + (c < n - 1 ? c + 1 : c)];
        const hd = heights[(r > 0 ? r - 1 : r) * n + c];
        const hu = heights[(r < n - 1 ? r + 1 : r) * n + c];
        let nx = (hl - hr) / (2 * step);
        let nz = (hd - hu) / (2 * step);
        const len = Math.hypot(nx, 1, nz);
        nx /= len;
        nz /= len;
        const ny = 1 / len;
        const slope = 1 - ny;
        const shade = 0.6 + 0.62 * Math.max(0, nx * lx + ny * ly + nz * lz);

        // Dry pasture vs. lush grass, driven by a cheap broad sine patchwork.
        const patch =
          0.5 +
          0.5 *
            Math.sin(x * 0.0039 + z * 0.0023) *
            Math.cos(x * 0.0019 - z * 0.0031);
        let cr = mixChannel(44, 102, patch * 0.78);
        let cg = mixChannel(72, 96, patch * 0.78);
        let cb = mixChannel(48, 62, patch * 0.78);
        // Steep faces turn to rock; low basins pick up sand; high peaks snow.
        const rock = smooth01(0.24, 0.62, slope);
        cr = mixChannel(cr, 96, rock);
        cg = mixChannel(cg, 91, rock);
        cb = mixChannel(cb, 82, rock);
        const sand = 1 - smooth01(-11, -5, h);
        cr = mixChannel(cr, 128, sand * 0.9);
        cg = mixChannel(cg, 114, sand * 0.9);
        cb = mixChannel(cb, 86, sand * 0.9);
        const snow = smooth01(88, 140, h);
        cr = mixChannel(cr, 205, snow * 0.9);
        cg = mixChannel(cg, 212, snow * 0.9);
        cb = mixChannel(cb, 218, snow * 0.9);

        const o = i * 4;
        data[o] = Math.max(0, Math.min(255, cr * shade));
        data[o + 1] = Math.max(0, Math.min(255, cg * shade));
        data[o + 2] = Math.max(0, Math.min(255, cb * shade));
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  private rebuildMapImage(): void {
    const size = Math.max(1, this.world.size || 4000);
    if (
      this.mapImage &&
      this.mapWorldSize === size &&
      this.mapSplineCount === this.roads.splines.length
    ) {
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
    bg.addColorStop(0, '#0a1420');
    bg.addColorStop(0.62, '#070d16');
    bg.addColorStop(1, '#04080e');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, res, res);

    /* Terrain relief: a soft hillshaded biome raster under the road network,
       so the map reads as a place instead of a void. Built once per world. */
    const relief = this.buildReliefCanvas(size);
    if (relief) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(relief, 0, 0, res, res);
      // Navy grade keeps the terrain dark enough for bright HUD chrome.
      ctx.fillStyle = 'rgba(6, 15, 26, 0.36)';
      ctx.fillRect(0, 0, res, res);
      const edge = ctx.createRadialGradient(
        res / 2,
        res / 2,
        res * 0.3,
        res / 2,
        res / 2,
        res * 0.74,
      );
      edge.addColorStop(0, 'rgba(4, 8, 14, 0)');
      edge.addColorStop(1, 'rgba(4, 8, 14, 0.62)');
      ctx.fillStyle = edge;
      ctx.fillRect(0, 0, res, res);
    }

    // World-space grid: 100 m minor, 500 m major.
    const half = size / 2;
    ctx.lineWidth = 1;
    for (let m = -half; m <= half; m += 100) {
      const p = (m + half) * scale;
      const major = Math.round(m) % 500 === 0;
      ctx.strokeStyle = major
        ? 'rgba(120, 190, 220, 0.085)'
        : 'rgba(140, 190, 220, 0.03)';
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

    ctx.lineWidth = widthPx + 5;
    ctx.strokeStyle = 'rgba(77, 216, 255, 0.1)';
    ctx.stroke();

    ctx.lineWidth = widthPx + 1.8;
    ctx.strokeStyle = 'rgba(2, 5, 10, 0.9)';
    ctx.stroke();

    ctx.lineWidth = widthPx;
    ctx.strokeStyle = 'rgba(206, 226, 246, 0.72)';
    ctx.stroke();

    ctx.lineWidth = Math.max(0.9, widthPx * 0.14);
    ctx.strokeStyle = 'rgba(255, 122, 72, 0.62)';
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
    const vignette = ctx.createRadialGradient(cx, cy, radius * 0.48, cx, cy, radius);
    vignette.addColorStop(0, 'rgba(4, 7, 12, 0)');
    vignette.addColorStop(0.78, 'rgba(4, 7, 12, 0.25)');
    vignette.addColorStop(1, 'rgba(4, 7, 12, 0.78)');
    ctx.fillStyle = vignette;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    // Rim.
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 1.5, 0, TAU);
    ctx.strokeStyle = 'rgba(245, 247, 252, 0.2)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 8, 0, TAU);
    ctx.strokeStyle = 'rgba(245, 247, 252, 0.055)';
    ctx.lineWidth = 1;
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
      ctx.strokeStyle = major ? 'rgba(245, 247, 252, 0.36)' : 'rgba(245, 247, 252, 0.11)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // North marker.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 9px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.88)';
    ctx.fillText('N', cx, 15);
    ctx.beginPath();
    ctx.moveTo(cx, 21);
    ctx.lineTo(cx - 3, 26);
    ctx.lineTo(cx + 3, 26);
    ctx.closePath();
    ctx.fillStyle = ACCENT;
    ctx.fill();

    // Scale bar: pick a nice round distance, then derive its exact pixel
    // length from the map scale so the label and the drawn bar always agree.
    const targetW = w * 0.28;
    let metres = MAP_SCALE_STEPS[0];
    for (let i = 0; i < MAP_SCALE_STEPS.length; i += 1) {
      const candidate = MAP_SCALE_STEPS[i];
      if (candidate * (w / MAP_VIEW_METERS) <= targetW * 1.02) metres = candidate;
    }
    const barW = (metres * w) / MAP_VIEW_METERS;
    const barY = h - 19;
    const barX = cx - barW / 2;
    ctx.strokeStyle = 'rgba(245, 247, 252, 0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(barX, barY);
    ctx.lineTo(barX + barW, barY);
    ctx.moveTo(barX, barY - 3);
    ctx.lineTo(barX, barY + 2);
    ctx.moveTo(barX + barW, barY - 3);
    ctx.lineTo(barX + barW, barY + 2);
    ctx.stroke();
    ctx.font = `600 7.5px ${FONT_STACK}`;
    ctx.fillStyle = 'rgba(245, 247, 252, 0.55)';
    ctx.fillText(`${metres} M`, cx, barY - 8);
    this.mapScaleMetres = metres;
    this.mapScaleBarPx = barW;

    this.mapChrome = canvas;
  }

  private drawMinimap(px: number, pz: number, fx: number, fz: number, drifting: boolean): void {
    const ctx = this.mapCtx;
    if (!ctx) return;
    const endless = this.endlessMap;
    if (!endless) {
      this.rebuildMapImage();
      if (!this.mapImage) return;
    }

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
    ctx.fillStyle = '#070c14';
    ctx.fillRect(0, 0, w, h);

    if (endless) {
      this.drawEndlessMap(ctx, endless, px, pz, w, h);
    } else {
      const image = this.mapImage;
      if (!image) {
        ctx.restore();
        return;
      }
      const crop = MAP_VIEW_METERS * this.mapScale;
      const offset = this.mapWorldSize / 2;
      const maxS = Math.max(0, image.width - crop);
      const sx = Math.max(0, Math.min(maxS, (px + offset) * this.mapScale - crop / 2));
      const sy = Math.max(0, Math.min(maxS, (pz + offset) * this.mapScale - crop / 2));
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(image, sx, sy, crop, crop, 0, 0, w, h);
      // World position at the centre of the (clamped) crop, so the player
      // arrow slides off-centre near the world edge instead of the map
      // stretching or showing blank pixels.
      this.mapFocusX = (sx + crop / 2) / this.mapScale - offset;
      this.mapFocusZ = (sy + crop / 2) / this.mapScale - offset;
    }

    // Player arrow. North is world -Z, so screen up is -Z.
    const heading = Math.atan2(fx, -fz);
    const pxPerM = w / MAP_VIEW_METERS;
    const arrowX = cx + (px - this.mapFocusX) * pxPerM;
    const arrowY = cy + (pz - this.mapFocusZ) * pxPerM;
    ctx.save();
    ctx.translate(arrowX, arrowY);
    ctx.rotate(heading);

    // Heading cone.
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 30, -Math.PI / 2 - 0.36, -Math.PI / 2 + 0.36);
    ctx.closePath();
    ctx.fillStyle = 'rgba(77, 216, 255, 0.075)';
    ctx.fill();

    if (drifting) {
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, TAU);
      ctx.strokeStyle = 'rgba(255, 106, 61, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    ctx.shadowColor = 'rgba(77, 216, 255, 0.9)';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fillStyle = '#f8faff';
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

  /**
   * Local north-up map for the endless highway: a live road ribbon plus
   * traffic dots around the player, drawn without a world-sized raster.
   */
  private drawEndlessMap(
    ctx: CanvasRenderingContext2D,
    source: EndlessMapSource,
    px: number,
    pz: number,
    w: number,
    h: number,
  ): void {
    const cx = w / 2;
    const cy = h / 2;
    const scale = w / MAP_VIEW_METERS;
    this.mapFocusX = px;
    this.mapFocusZ = pz;

    // Soft ground grid, 100 m cells anchored to the world.
    const grid = 100 * scale;
    if (grid > 3) {
      ctx.strokeStyle = 'rgba(120, 190, 220, 0.05)';
      ctx.lineWidth = 1;
      const offX = (((cx - px * scale) % grid) + grid) % grid;
      const offZ = (((cy - pz * scale) % grid) + grid) % grid;
      ctx.beginPath();
      for (let x = offX; x < w; x += grid) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = offZ; y < h; y += grid) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();
    }

    source.fillMapPolyline(this.endlessRoad, MAP_VIEW_METERS * 0.85);
    const pts = this.endlessRoad;
    if (pts.length >= 4) {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        const x = cx + (pts[i] - px) * scale;
        const y = cy + (pts[i + 1] - pz) * scale;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      const width = Math.max(3, 20 * scale);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = width + 6;
      ctx.strokeStyle = 'rgba(77, 216, 255, 0.12)';
      ctx.stroke();
      ctx.lineWidth = width + 2;
      ctx.strokeStyle = 'rgba(2, 5, 10, 0.92)';
      ctx.stroke();
      ctx.lineWidth = width;
      ctx.strokeStyle = 'rgba(206, 226, 246, 0.74)';
      ctx.stroke();
      ctx.lineWidth = Math.max(1, width * 0.12);
      ctx.strokeStyle = 'rgba(255, 196, 102, 0.72)';
      ctx.setLineDash([6, 8]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live traffic: small warm dots (x,z,dir triples) so the ribbon stays the
    // dominant read instead of being buried under oversized markers.
    source.fillMapTraffic(this.endlessTraffic);
    const cars = this.endlessTraffic;
    if (cars.length >= 3) {
      const r2 = (Math.min(w, h) / 2 - 4) * (Math.min(w, h) / 2 - 4);
      for (let i = 0; i < cars.length; i += 3) {
        const x = cx + (cars[i] - px) * scale;
        const y = cy + (cars[i + 1] - pz) * scale;
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        ctx.fillStyle = cars[i + 2] > 0 ? 'rgba(255, 196, 122, 0.88)' : 'rgba(255, 138, 106, 0.88)';
        ctx.beginPath();
        ctx.arc(x, y, 1.35, 0, TAU);
        ctx.fill();
      }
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
