import type { BiomeId, CarTelemetry, SpeedUnits, StuntRampMarker } from '../core/types';

/**
 * Browser GP-Inspired F1 Broadcast Telemetry HUD.
 *
 * Replaces the cluttered overlapping corner gauges with ONE unified, razor-sharp
 * motorsport broadcast layout (zero backdrop-filter over WebGL):
 *  - Top-Left:      Compact broadcast timing & split/delta strip (clock, delta,
 *                   surface · district, approaching jump callout)
 *  - Center-Bottom: Sleek F1 steering-style dash with 15-LED progressive RPM
 *                   shift lights, live steering tick, vertical Brake (red) &
 *                   Throttle (emerald) pedal bars, centered tabular Gear,
 *                   digital Speed (KM/H|MPH), ERS/Boost bar, and subtle ABS/TCS/ESC/HP row
 *  - Top-Center:    Transient Airtime / Trick banner (hidden during normal cruise)
 */

const BIOME_LABELS: Record<BiomeId, string> = {
  alpine: 'Monti Lattari · Ravello',
  canyon: 'Valle di Tramonti',
  coast: 'Amalfi Coast · SS163',
  valley: 'Valle delle Ferriere',
  town: 'Positano',
  highway: 'SS163 Amalfi Drive',
  circuit: 'Horizon Ring',
  endless: 'Endless Highway',
};

const SURFACE_LABELS: Record<string, string> = {
  asphalt: 'ASPHALT',
  dirt: 'GRAVEL',
  grass: 'TURF',
  sand: 'SAND',
};

function formatClock(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const tenth = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenth}`;
}

export class TelemetryOverlay {
  private readonly root: HTMLElement;
  private visible = false;
  private units: SpeedUnits = 'kph';

  // Top-left broadcast timing strip
  private readonly clockEl: HTMLElement;
  private readonly deltaLabelEl: HTMLElement;
  private readonly deltaValEl: HTMLElement;
  private readonly scoreValEl: HTMLElement;
  private readonly surfaceEl: HTMLElement;
  private readonly biomeEl: HTMLElement;
  private readonly rampAlertEl: HTMLElement;

  // Center-bottom F1 steering-style dash
  private readonly dashEl: HTMLElement;
  private readonly shiftLeds: HTMLElement[] = [];
  private readonly steerTickEl: HTMLElement;
  private readonly brakeFillEl: HTMLElement;
  private readonly throttleFillEl: HTMLElement;
  private readonly gearEl: HTMLElement;
  private readonly speedValEl: HTMLElement;
  private readonly speedUnitEl: HTMLElement;
  private readonly ersPctEl: HTMLElement;
  private readonly ersFillEl: HTMLElement;
  private readonly aidAbsEl: HTMLElement;
  private readonly aidTcsEl: HTMLElement;
  private readonly aidEscEl: HTMLElement;
  private readonly hpValEl: HTMLElement;
  private readonly gValEl: HTMLElement;

  // Top-center stunt/airtime banner (hidden unless airborne or landing callout)
  private readonly stuntWrapEl: HTMLElement;
  private readonly stuntTitleEl: HTMLElement;
  private readonly stuntDetailEl: HTMLElement;
  private readonly stuntTricksEl: HTMLElement;
  private readonly stuntComboEl: HTMLElement;
  private readonly stuntBarEl: HTMLElement;

  private rampMarkers: readonly StuntRampMarker[] = [];
  private lastEventId = 0;
  private toastTimer = 0;
  private runTimeSec = 0;
  private prevBestJump = 0;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'bgp-hud';
    this.root.setAttribute('aria-hidden', 'true');
    this.root.innerHTML = /* html */ `
      <!-- Top-Left Compact Broadcast Timing & Sector Delta Strip -->
      <div class="bgp-timing">
        <div class="bgp-timing-cell bgp-timing-brand">
          <span class="bgp-brand-dot" aria-hidden="true"></span>
          <span class="bgp-brand-name">HORIZON DRIVE</span>
        </div>
        <div class="bgp-timing-cell">
          <span class="bgp-k">TIME</span>
          <strong class="bgp-v" data-k="clock">00:00.0</strong>
        </div>
        <div class="bgp-timing-cell">
          <span class="bgp-k" data-k="deltaLabel">BEST AIR</span>
          <strong class="bgp-v bgp-delta" data-k="deltaVal">0m</strong>
        </div>
        <div class="bgp-timing-cell">
          <span class="bgp-k">PTS</span>
          <strong class="bgp-v bgp-cyan" data-k="score">0</strong>
        </div>
        <div class="bgp-timing-loc">
          <span data-k="surface">ASPHALT</span>
          <span class="bgp-sep">·</span>
          <span data-k="biome">Amalfi Coast</span>
        </div>
      </div>
      <div class="bgp-ramp-alert" data-k="rampAlert"></div>

      <!-- Top-Center Transient Stunt / Airtime Banner -->
      <div class="bgp-stunt" data-k="stuntWrap">
        <div class="bgp-stunt-head">
          <span class="bgp-stunt-title" data-k="stuntTitle"></span>
          <span class="bgp-stunt-combo" data-k="stuntCombo">×1</span>
        </div>
        <div class="bgp-stunt-detail" data-k="stuntDetail"></div>
        <div class="bgp-stunt-tricks" data-k="stuntTricks"></div>
        <div class="bgp-stunt-bar"><span data-k="stuntBar"></span></div>
      </div>

      <!-- Center-Bottom F1 Steering-Style Telemetry Dash -->
      <div class="bgp-dash" data-k="dash">
        <!-- Progressive 15-LED Shift Light Array -->
        <div class="bgp-leds" data-k="leds">
          <i></i><i></i><i></i><i></i><i></i>
          <i></i><i></i><i></i><i></i><i></i>
          <i></i><i></i><i></i><i></i><i></i>
        </div>

        <!-- Live Steering Input Track -->
        <div class="bgp-steer-track" aria-hidden="true">
          <span class="bgp-steer-zero"></span>
          <span class="bgp-steer-tick" data-k="steerTick"></span>
        </div>

        <!-- Main Steering Dash Body -->
        <div class="bgp-dash-body">
          <!-- Left Brake Pedal Bar -->
          <div class="bgp-pedal" title="Brake">
            <div class="bgp-pedal-track">
              <span class="bgp-pedal-fill bgp-brake-fill" data-k="brkFill"></span>
            </div>
            <span class="bgp-pedal-lbl">BRK</span>
          </div>

          <!-- Left Digital Speed Readout -->
          <div class="bgp-readout bgp-speed-box">
            <span class="bgp-speed-num" data-k="speedVal">0</span>
            <span class="bgp-speed-unit" data-k="speedUnit">KM/H</span>
          </div>

          <!-- Center Dominant Gear Display -->
          <div class="bgp-gear-box">
            <span class="bgp-gear-num" data-k="gear">1</span>
          </div>

          <!-- Right ERS / Boost Bar -->
          <div class="bgp-readout bgp-ers-box">
            <div class="bgp-ers-head">
              <span class="bgp-k">ERS</span>
              <strong class="bgp-ers-pct" data-k="ersPct">100%</strong>
            </div>
            <div class="bgp-ers-track">
              <span class="bgp-ers-fill" data-k="ersFill"></span>
            </div>
          </div>

          <!-- Right Throttle Pedal Bar -->
          <div class="bgp-pedal" title="Throttle">
            <div class="bgp-pedal-track">
              <span class="bgp-pedal-fill bgp-thr-fill" data-k="thrFill"></span>
            </div>
            <span class="bgp-pedal-lbl">THR</span>
          </div>
        </div>

        <!-- Minimal Single-Line Footer Aids & Health -->
        <div class="bgp-dash-foot">
          <div class="bgp-aids">
            <span data-k="aidAbs">ABS</span>
            <span data-k="aidTcs">TCS</span>
            <span data-k="aidEsc">ESC</span>
          </div>
          <div class="bgp-foot-metrics">
            <span>HP <strong data-k="hpVal">100%</strong></span>
            <span class="bgp-sep">·</span>
            <span><strong data-k="gVal">0.0</strong> G</span>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    const q = <T extends Element>(k: string): T => this.root.querySelector(`[data-k="${k}"]`) as T;
    this.clockEl = q('clock');
    this.deltaLabelEl = q('deltaLabel');
    this.deltaValEl = q('deltaVal');
    this.scoreValEl = q('score');
    this.surfaceEl = q('surface');
    this.biomeEl = q('biome');
    this.rampAlertEl = q('rampAlert');

    this.dashEl = q('dash');
    const ledsWrap = q('leds');
    for (let i = 0; i < ledsWrap.children.length; i++) {
      this.shiftLeds.push(ledsWrap.children[i] as HTMLElement);
    }
    this.steerTickEl = q('steerTick');
    this.brakeFillEl = q('brkFill');
    this.throttleFillEl = q('thrFill');
    this.gearEl = q('gear');
    this.speedValEl = q('speedVal');
    this.speedUnitEl = q('speedUnit');
    this.ersPctEl = q('ersPct');
    this.ersFillEl = q('ersFill');
    this.aidAbsEl = q('aidAbs');
    this.aidTcsEl = q('aidTcs');
    this.aidEscEl = q('aidEsc');
    this.hpValEl = q('hpVal');
    this.gValEl = q('gVal');

    this.stuntWrapEl = q('stuntWrap');
    this.stuntTitleEl = q('stuntTitle');
    this.stuntDetailEl = q('stuntDetail');
    this.stuntTricksEl = q('stuntTricks');
    this.stuntComboEl = q('stuntCombo');
    this.stuntBarEl = q('stuntBar');
  }

  setRampMarkers(markers: readonly StuntRampMarker[]): void {
    this.rampMarkers = markers;
  }

  setUnits(units: SpeedUnits): void {
    this.units = units;
    this.speedUnitEl.textContent = units === 'mph' ? 'MPH' : 'KM/H';
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.classList.toggle('is-visible', visible);
    this.root.setAttribute('aria-hidden', visible ? 'false' : 'true');
  }

  update(dt: number, t: CarTelemetry, driftScore = 0): void {
    if (!this.visible) return;
    this.runTimeSec += dt;

    // 1) Top-left broadcast timing strip
    this.clockEl.textContent = formatClock(this.runTimeSec);
    const totalScore = Math.round((t.stuntScore ?? 0) + driftScore);
    this.scoreValEl.textContent = totalScore.toLocaleString();

    const bestJumpM = t.bestJumpM ?? 0;
    if (t.drifting && Math.abs(t.driftAngleDeg ?? 0) > 6) {
      this.deltaLabelEl.textContent = 'SLIP';
      this.deltaValEl.textContent = `${Math.abs(Math.round(t.driftAngleDeg ?? 0))}°`;
      this.deltaValEl.dataset.tone = 'amber';
    } else if (t.airborne && (t.airDistance ?? 0) > 2) {
      this.deltaLabelEl.textContent = 'AIR';
      this.deltaValEl.textContent =
        this.units === 'mph'
          ? `${Math.round((t.airDistance ?? 0) * 3.28084)}ft`
          : `${Math.round(t.airDistance ?? 0)}m`;
      this.deltaValEl.dataset.tone = 'green';
    } else {
      this.deltaLabelEl.textContent = 'BEST AIR';
      this.deltaValEl.textContent =
        this.units === 'mph'
          ? `${Math.round(bestJumpM * 3.28084)}ft`
          : `${Math.round(bestJumpM)}m`;
      this.deltaValEl.dataset.tone = bestJumpM > this.prevBestJump ? 'green' : 'neutral';
      this.prevBestJump = Math.max(this.prevBestJump, bestJumpM);
    }

    this.surfaceEl.textContent = SURFACE_LABELS[t.surface] ?? t.surface.toUpperCase();
    this.biomeEl.textContent = t.biome ? BIOME_LABELS[t.biome] ?? 'Amalfi Coast' : 'Amalfi Coast';

    // 2) Approaching stunt ramp heads-up alert (only within 120m ahead)
    let alertText = '';
    const px = t.position.x;
    const pz = t.position.z;
    const fx = t.forward.x;
    const fz = t.forward.z;
    let bestD = 120;
    for (let i = 0; i < this.rampMarkers.length; i++) {
      const m = this.rampMarkers[i];
      const dx = m.x - px;
      const dz = m.z - pz;
      const d = Math.hypot(dx, dz);
      if (d < bestD && d > 8) {
        const dot = (dx * fx + dz * fz) / d;
        if (dot > 0.72) {
          bestD = d;
          const distLabel =
            this.units === 'mph' ? `${Math.round(d * 3.28084)} FT` : `${Math.round(d)} M`;
          alertText = `${m.name.toUpperCase()} · ${distLabel}`;
        }
      }
    }
    this.rampAlertEl.textContent = alertText;
    this.rampAlertEl.classList.toggle('is-on', alertText.length > 0);

    // 3) Center-bottom F1 steering-style dash
    const speedDisp = this.units === 'mph' ? t.speedKph * 0.621371 : t.speedKph;
    this.speedValEl.textContent = String(Math.round(speedDisp));
    this.gearEl.textContent = t.gear === -1 ? 'R' : t.gear === 0 ? 'N' : String(t.gear);

    const rpm = Math.max(0, Math.min(1, t.rpm));
    const isRedline = rpm > 0.91;
    this.dashEl.classList.toggle('is-redline', isRedline);
    this.dashEl.classList.toggle('is-boosting', t.boosting);

    // 15 progressive F1 shift lights: 5 emerald -> 5 amber -> 5 red/blue
    const activeLeds = Math.round(((rpm - 0.35) / 0.62) * this.shiftLeds.length);
    for (let i = 0; i < this.shiftLeds.length; i++) {
      const on = i < activeLeds;
      const led = this.shiftLeds[i];
      led.classList.toggle('is-on', on);
      led.classList.toggle('is-green', i < 5);
      led.classList.toggle('is-amber', i >= 5 && i < 10);
      led.classList.toggle('is-red', i >= 10);
    }

    // Live steering input indicator (-1..+1 mapped along 100% track)
    const steerNorm = Math.max(-1, Math.min(1, (t.steerAngle ?? 0) / 0.55));
    this.steerTickEl.style.transform = `translateX(${steerNorm * 92}px)`;

    // Live brake & throttle vertical bars
    const brkPct = Math.max(0, Math.min(1, t.brakeInput ?? 0));
    const thrPct = Math.max(0, Math.min(1, t.throttleInput ?? 0));
    this.brakeFillEl.style.transform = `scaleY(${brkPct.toFixed(3)})`;
    this.throttleFillEl.style.transform = `scaleY(${thrPct.toFixed(3)})`;

    // ERS / Boost gauge
    const ers = Math.max(0, Math.min(1, t.boost));
    this.ersPctEl.textContent = `${Math.round(ers * 100)}%`;
    this.ersFillEl.style.transform = `scaleX(${ers.toFixed(3)})`;

    // Electronic aids & health footer
    this.aidAbsEl.classList.toggle('is-active', Boolean(t.absActive));
    this.aidTcsEl.classList.toggle('is-active', Boolean(t.tcsActive));
    this.aidEscEl.classList.toggle('is-active', Boolean(t.escActive));

    const maxHp = Math.max(1, t.maxHp ?? 100);
    const hpNorm = Math.max(0, Math.min(1, (t.hp ?? maxHp) / maxHp));
    this.hpValEl.textContent = `${Math.round(hpNorm * 100)}%`;
    this.hpValEl.dataset.tone = hpNorm < 0.35 ? 'red' : hpNorm < 0.65 ? 'amber' : 'ok';

    const gTot = Math.hypot(t.gLat ?? 0, t.gLong ?? 0);
    this.gValEl.textContent = gTot.toFixed(1);

    // 4) Top-center transient stunt / airtime banner
    const eventId = t.stuntEventId ?? 0;
    if (eventId > this.lastEventId && t.lastStunt) {
      this.lastEventId = eventId;
      this.toastTimer = 2.6;
      const ev = t.lastStunt;
      this.stuntWrapEl.dataset.tone =
        ev.tier === 'fail' ? 'bad' : ev.tier === 'epic' || ev.tier === 'great' ? 'good' : 'info';
      this.stuntTitleEl.textContent = ev.label;
      this.stuntDetailEl.textContent = ev.detail;
      this.stuntTricksEl.textContent =
        ev.points > 0 ? `+${ev.points.toLocaleString()} PTS` : 'NO POINTS';
      this.stuntComboEl.textContent = `×${t.stuntCombo ?? 1}`;
      this.stuntWrapEl.classList.add('is-active');
    }

    if (t.airborne && (t.airTime ?? 0) > 0.25) {
      this.toastTimer = 0;
      const airD = t.airDistance ?? 0;
      const airH = t.airPeakHeight ?? 0;
      const distTxt =
        this.units === 'mph'
          ? `${Math.round(airD * 3.28084)} FT`
          : `${Math.round(airD)} M`;
      const peakTxt =
        this.units === 'mph'
          ? `${(airH * 3.28084).toFixed(1)} FT`
          : `${airH.toFixed(1)} M`;
      this.stuntWrapEl.dataset.tone = 'info';
      this.stuntTitleEl.textContent = 'AIRTIME';
      this.stuntDetailEl.textContent = `${(t.airTime ?? 0).toFixed(2)}s · ${distTxt} · PEAK ${peakTxt}`;
      this.stuntTricksEl.textContent =
        t.activeTricks && t.activeTricks.length > 0 ? t.activeTricks.join(' · ') : '';
      this.stuntComboEl.textContent = `×${t.stuntCombo ?? 1}`;
      this.stuntBarEl.style.transform = `scaleX(${Math.min(1, (t.airTime ?? 0) / 2.2)})`;
      this.stuntWrapEl.classList.add('is-active');
    } else if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      this.stuntBarEl.style.transform = `scaleX(${Math.max(0, this.toastTimer / 2.6)})`;
      if (this.toastTimer <= 0) {
        this.stuntWrapEl.classList.remove('is-active');
      }
    } else {
      const cTimer = t.stuntComboTimer ?? 0;
      if (cTimer > 0.05 && (t.stuntCombo ?? 1) > 1) {
        this.stuntBarEl.style.transform = `scaleX(${cTimer})`;
      } else {
        this.stuntWrapEl.classList.remove('is-active');
      }
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
