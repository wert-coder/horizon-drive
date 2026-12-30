import type { CarTelemetry } from '../core/types';
import { clampVehicleId, specOf } from '../shared/vehicle-specs';

/**
 * Procedural WebAudio for Horizon Drive.
 *
 * The graph is built once from `init()` (a user gesture). `update()` only
 * schedules parameter ramps, never creates nodes. Crashes, the GAME OVER slow-mo
 * cue, gates, the finish sting and UI ticks are short one-shots that clean
 * themselves up via `onended`. Everything is synthesised: no samples, no network, no assets.
 *
 * Master chain: layers -> compressor/limiter -> master gain -> destination.
 * A `worldBus` fades all continuous gameplay layers on pause while one-shots
 * and the UI tick still reach the master.
 */

const ENGINE_RATIOS = [1, 1, 2] as const;
const ENGINE_MIX = [0.44, 0.3, 0.18] as const;
const ENGINE_DETUNE = [-7, 8, 5] as const;
const PAD_FREQS = [110, 164.81, 246.94] as const;
const PAD_DETUNE = [-6, 5, 9] as const;
const PAD_VOLUME = 0.02;
const SHIFT_TIME = 0.16;
const DEFAULT_MAX_SPEED_KPH = 300;
const MASTER_SCALE = 0.9;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function createNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  try {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 2.5));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic LCG: one buffer shared by every noise layer.
    let seed = 0x12345678;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  } catch {
    return null;
  }
}

function createSoftClipCurve(): Float32Array {
  const size = 1024;
  const curve = new Float32Array(size);
  const k = 2.4;
  const norm = Math.tanh(k);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

/** Pulse-ish harmonic series for the main engine voice; null if unsupported. */
function createEngineWave(ctx: AudioContext): PeriodicWave | null {
  if (typeof ctx.createPeriodicWave !== 'function') return null;
  try {
    const bins = 12;
    const real = new Float32Array(bins);
    const imag = new Float32Array(bins);
    for (let i = 1; i < bins; i++) {
      imag[i] = (i % 2 === 1 ? 1 : 0.55) / i;
    }
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  } catch {
    return null;
  }
}

export class EngineAudio {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private master: GainNode | null = null;
  private worldBus: GainNode | null = null;

  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private readonly engineOscs: OscillatorNode[] = [];
  private subOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private burbleOsc: OscillatorNode | null = null;
  private burbleGain: GainNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private roarGain: GainNode | null = null;
  private roarFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  private boostGain: GainNode | null = null;
  private boostFilter: BiquadFilterNode | null = null;
  private boostOsc: OscillatorNode | null = null;
  private boostOscGain: GainNode | null = null;
  private boostNoiseGain: GainNode | null = null;

  private padGain: GainNode | null = null;
  private padFilter: BiquadFilterNode | null = null;

  private hornGain: GainNode | null = null;
  private hornFilter: BiquadFilterNode | null = null;
  private hornActive = false;
  private hornLevel = 0;

  private noiseBuffer: AudioBuffer | null = null;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private readonly persistentNodes: AudioNode[] = [];

  private ready = false;
  private disposed = false;
  private paused = false;
  private volume = 0.7;
  private muted = false;

  private engineLevel = 0;
  private prevSpeedKph = 0;
  private smoothedLoad = 0;
  private lastGear: number | null = null;
  private shiftTimer = 0;
  /** Per-vehicle audio scaling refreshed whenever telemetry changes vehicle. */
  private audioVehicleId = '';
  private maxSpeedKph = DEFAULT_MAX_SPEED_KPH;
  private pitchBase = 1;
  private pitchRedline = 1;
  private timbre = 0;
  private boostPhase = 0;
  private popCooldown = 0;
  /** Damage-layer state driven by telemetry (rough idle, misfires, fire). */
  private elapsed = 0;
  private damageStageKey = 'healthy';
  private misfireCooldown = 0;
  private warnCooldown = 0;
  private fireCooldown = 0;

  private visibilityAttached = false;
  private uiAttached = false;
  private resumePending = false;
  private lastResumeAttempt = -1e9;

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      this.resumePending = true;
      this.tryResume();
    }
  };

  private readonly onPointerDown = (event: Event): void => {
    if (!this.ready || this.disposed || this.muted) return;
    try {
      const pointer = event as PointerEvent;
      if (typeof pointer.button === 'number' && pointer.button !== 0) return;
      const target = event.target;
      if (typeof Element === 'undefined' || !(target instanceof Element)) return;
      const el = target.closest('button, [role="button"], input[type="range"], select');
      if (!el) return;
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return;
      this.click();
    } catch {
      /* never let UI sound break input */
    }
  };

  /** Create/resume the context and build the graph. Safe to call repeatedly. */
  init(): void {
    if (this.disposed) return;
    try {
      if (this.ctx && this.ctx.state === 'closed') this.teardownGraph(false);
      if (!this.ctx) {
        const Ctor = getAudioContextCtor();
        if (!Ctor) return;
        let ctx: AudioContext;
        try {
          ctx = new Ctor({ latencyHint: 'interactive' });
        } catch {
          try {
            ctx = new Ctor();
          } catch {
            return;
          }
        }
        this.ctx = ctx;
        if (!this.buildGraph(ctx)) {
          this.teardownGraph(true);
          return;
        }
        this.attachVisibility();
        this.attachUiListener();
      }
      this.ready = true;
      this.resumePending = true;
      this.tryResume();
      this.applyMaster();
      this.applyPauseState(0.08);
      this.applyEngineGain();
      this.setParam(this.padGain?.gain ?? null, PAD_VOLUME, 1.2);
    } catch {
      this.ready = false;
    }
  }

  /** Master volume 0..1 and mute flag. Smoothed; safe before `init()`. */
  setSettings(volume: number, muted: boolean): void {
    this.volume = Number.isFinite(volume) ? clamp(volume, 0, 1) : 0.7;
    this.muted = muted === true;
    this.applyMaster();
  }

  /** Fade gameplay layers out on pause; restore smoothly on resume. */
  setPaused(paused: boolean): void {
    this.paused = paused === true;
    if (this.paused) this.hornActive = false;
    this.applyPauseState(0.15);
    if (!this.paused) this.tryResume();
  }

  /** Hold/release the dual-tone horn. Safe before `init()`; ramped in update. */
  setHorn(active: boolean): void {
    this.hornActive = active === true && !this.paused;
  }

  private buildGraph(ctx: AudioContext): boolean {
    try {
      this.sources.length = 0;
      this.persistentNodes.length = 0;

      let compressor: DynamicsCompressorNode | null = null;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        try {
          compressor = this.track(ctx.createDynamicsCompressor());
          compressor.threshold.value = -14;
          compressor.knee.value = 18;
          compressor.ratio.value = 5;
          compressor.attack.value = 0.003;
          compressor.release.value = 0.18;
        } catch {
          compressor = null;
        }
      }
      const master = this.track(ctx.createGain());
      master.gain.value = 0;
      const worldBus = this.track(ctx.createGain());
      worldBus.gain.value = this.paused ? 0 : 1;
      if (compressor) {
        worldBus.connect(compressor);
        compressor.connect(master);
      } else {
        worldBus.connect(master);
      }
      master.connect(ctx.destination);
      this.compressor = compressor;
      this.master = master;
      this.worldBus = worldBus;

      const noise = createNoiseBuffer(ctx);
      if (!noise) return false;
      this.noiseBuffer = noise;

      // --- engine: 3 detuned harmonic voices + sub + combustion burble ----
      const engineGain = this.track(ctx.createGain());
      engineGain.gain.value = 0;
      engineGain.connect(worldBus);
      const engineFilter = this.track(ctx.createBiquadFilter());
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 320;
      engineFilter.Q.value = 1.1;
      engineFilter.connect(engineGain);
      const shaper = this.track(ctx.createWaveShaper());
      shaper.curve = createSoftClipCurve();
      shaper.oversample = '2x';
      shaper.connect(engineFilter);
      const mix = this.track(ctx.createGain());
      mix.gain.value = 0.55;
      mix.connect(shaper);
      const engineWave = createEngineWave(ctx);
      for (let i = 0; i < ENGINE_RATIOS.length; i++) {
        const osc = this.track(ctx.createOscillator());
        if (i === 0 && engineWave) {
          try {
            osc.setPeriodicWave(engineWave);
          } catch {
            osc.type = 'sawtooth';
          }
        } else {
          osc.type = i === 2 ? 'square' : 'sawtooth';
        }
        osc.frequency.value = 50;
        osc.detune.value = ENGINE_DETUNE[i];
        const voiceGain = this.track(ctx.createGain());
        voiceGain.gain.value = ENGINE_MIX[i];
        osc.connect(voiceGain);
        voiceGain.connect(mix);
        osc.start();
        this.sources.push(osc);
        this.engineOscs.push(osc);
      }
      const subOsc = this.track(ctx.createOscillator());
      subOsc.type = 'sine';
      subOsc.frequency.value = 25;
      const subGain = this.track(ctx.createGain());
      subGain.gain.value = 0.2;
      subOsc.connect(subGain);
      subGain.connect(mix);
      subOsc.start();
      this.sources.push(subOsc);

      const burbleOsc = this.track(ctx.createOscillator());
      burbleOsc.type = 'sine';
      burbleOsc.frequency.value = 12;
      const burbleGain = this.track(ctx.createGain());
      burbleGain.gain.value = 0.015;
      burbleOsc.connect(burbleGain);
      try {
        burbleGain.connect(engineGain.gain);
      } catch {
        /* mock context without AudioParam connections */
      }
      burbleOsc.start();
      this.sources.push(burbleOsc);

      this.engineGain = engineGain;
      this.engineFilter = engineFilter;
      this.subOsc = subOsc;
      this.subGain = subGain;
      this.burbleOsc = burbleOsc;
      this.burbleGain = burbleGain;

      // --- one shared noise source feeds every noise layer ----------------
      const noiseSource = this.track(ctx.createBufferSource());
      noiseSource.buffer = noise;
      noiseSource.loop = true;
      noiseSource.start();
      this.sources.push(noiseSource);

      const windFilter = this.track(ctx.createBiquadFilter());
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 260;
      windFilter.Q.value = 0.4;
      const windGain = this.track(ctx.createGain());
      windGain.gain.value = 0;
      noiseSource.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(worldBus);
      this.windFilter = windFilter;
      this.windGain = windGain;

      const roarFilter = this.track(ctx.createBiquadFilter());
      roarFilter.type = 'bandpass';
      roarFilter.frequency.value = 420;
      roarFilter.Q.value = 0.7;
      const roarGain = this.track(ctx.createGain());
      roarGain.gain.value = 0;
      noiseSource.connect(roarFilter);
      roarFilter.connect(roarGain);
      roarGain.connect(worldBus);
      this.roarFilter = roarFilter;
      this.roarGain = roarGain;

      const skidFilter = this.track(ctx.createBiquadFilter());
      skidFilter.type = 'bandpass';
      skidFilter.frequency.value = 1000;
      skidFilter.Q.value = 6;
      const skidGain = this.track(ctx.createGain());
      skidGain.gain.value = 0;
      noiseSource.connect(skidFilter);
      skidFilter.connect(skidGain);
      skidGain.connect(worldBus);
      this.skidFilter = skidFilter;
      this.skidGain = skidGain;

      const rumbleFilter = this.track(ctx.createBiquadFilter());
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 140;
      rumbleFilter.Q.value = 0.8;
      const rumbleGain = this.track(ctx.createGain());
      rumbleGain.gain.value = 0;
      noiseSource.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(worldBus);
      this.rumbleFilter = rumbleFilter;
      this.rumbleGain = rumbleGain;

      // Intake hiss joins the engine bus so it is filtered with the engine.
      const intakeGain = this.track(ctx.createGain());
      intakeGain.gain.value = 0;
      noiseSource.connect(intakeGain);
      intakeGain.connect(engineFilter);
      this.intakeGain = intakeGain;

      // --- boost: bandpassed noise + swept saw ----------------------------
      const boostNoiseGain = this.track(ctx.createGain());
      boostNoiseGain.gain.value = 0.5;
      const boostFilter = this.track(ctx.createBiquadFilter());
      boostFilter.type = 'bandpass';
      boostFilter.frequency.value = 380;
      boostFilter.Q.value = 1.4;
      const boostOsc = this.track(ctx.createOscillator());
      boostOsc.type = 'sawtooth';
      boostOsc.frequency.value = 90;
      const boostOscGain = this.track(ctx.createGain());
      boostOscGain.gain.value = 0.35;
      const boostGain = this.track(ctx.createGain());
      boostGain.gain.value = 0;
      noiseSource.connect(boostNoiseGain);
      boostNoiseGain.connect(boostFilter);
      boostOsc.connect(boostOscGain);
      boostOscGain.connect(boostFilter);
      boostFilter.connect(boostGain);
      boostGain.connect(worldBus);
      boostOsc.start();
      this.sources.push(boostOsc);
      this.boostNoiseGain = boostNoiseGain;
      this.boostFilter = boostFilter;
      this.boostOsc = boostOsc;
      this.boostOscGain = boostOscGain;
      this.boostGain = boostGain;

      // --- ambient pad: three detuned voices, slow filter LFO -------------
      const padFilter = this.track(ctx.createBiquadFilter());
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 520;
      padFilter.Q.value = 0.7;
      const padGain = this.track(ctx.createGain());
      padGain.gain.value = 0;
      padFilter.connect(padGain);
      padGain.connect(worldBus);
      for (let i = 0; i < PAD_FREQS.length; i++) {
        const osc = this.track(ctx.createOscillator());
        osc.type = i === 2 ? 'triangle' : 'sawtooth';
        osc.frequency.value = PAD_FREQS[i];
        osc.detune.value = PAD_DETUNE[i];
        osc.connect(padFilter);
        osc.start();
        this.sources.push(osc);
      }
      const padLfo = this.track(ctx.createOscillator());
      padLfo.type = 'sine';
      padLfo.frequency.value = 0.045;
      const padLfoGain = this.track(ctx.createGain());
      padLfoGain.gain.value = 140;
      padLfo.connect(padLfoGain);
      try {
        padLfoGain.connect(padFilter.frequency);
      } catch {
        /* mock context without AudioParam connections */
      }
      padLfo.start();
      this.sources.push(padLfo);
      this.padFilter = padFilter;
      this.padGain = padGain;

      // --- horn: two detuned saw reeds through a brassy lowpass ----------
      const hornFilter = this.track(ctx.createBiquadFilter());
      hornFilter.type = 'lowpass';
      hornFilter.frequency.value = 1700;
      hornFilter.Q.value = 0.9;
      const hornGain = this.track(ctx.createGain());
      hornGain.gain.value = 0;
      hornFilter.connect(hornGain);
      hornGain.connect(worldBus);
      const hornFreqs = [392, 494];
      const hornDetune = [-4, 5];
      for (let i = 0; i < hornFreqs.length; i++) {
        const osc = this.track(ctx.createOscillator());
        osc.type = 'sawtooth';
        osc.frequency.value = hornFreqs[i];
        osc.detune.value = hornDetune[i];
        const voice = this.track(ctx.createGain());
        voice.gain.value = i === 0 ? 0.55 : 0.45;
        osc.connect(voice);
        voice.connect(hornFilter);
        osc.start();
        this.sources.push(osc);
      }
      this.hornFilter = hornFilter;
      this.hornGain = hornGain;

      return true;
    } catch {
      return false;
    }
  }

  /** Drive all continuous layers from telemetry. No node creation here. */
  update(telemetry: CarTelemetry, dt: number): void {
    if (!this.ready || this.disposed) return;
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === 'closed') {
      this.teardownGraph(false);
      return;
    }
    if (ctx.state === 'suspended') this.tryResume();

    const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    const vehicleId = clampVehicleId(telemetry.vehicleId, 'gt');
    if (vehicleId !== this.audioVehicleId) {
      this.audioVehicleId = vehicleId;
      const spec = specOf(vehicleId);
      this.maxSpeedKph = Math.max(1, spec.audioMaxSpeedKph);
      this.pitchBase = spec.engineProfile.basePitch;
      this.pitchRedline = spec.engineProfile.redlinePitch;
      this.timbre = clamp(spec.engineProfile.timbre, 0, 1);
    }
    const speed = Number.isFinite(telemetry.speedKph) ? Math.abs(telemetry.speedKph) : 0;
    const speedNorm = clamp(speed / this.maxSpeedKph, 0, 1);
    this.elapsed += step;

    // Damage stage: drives rough running, boost loss, misfires and warnings.
    const stageRaw = typeof telemetry.damageStage === 'string' ? telemetry.damageStage : 'healthy';
    const stage =
      stageRaw === 'light' ||
      stageRaw === 'moderate' ||
      stageRaw === 'heavy' ||
      stageRaw === 'critical' ||
      stageRaw === 'wrecked'
        ? stageRaw
        : 'healthy';
    const wrecked = telemetry.wrecked === true || stage === 'wrecked';
    if (stage !== this.damageStageKey) {
      if (stage === 'critical' && this.damageStageKey !== 'wrecked') this.warnCooldown = 0.2;
      this.damageStageKey = stage;
    }
    const dmgLevel =
      stage === 'light'
        ? 0.25
        : stage === 'moderate'
          ? 0.5
          : stage === 'heavy'
            ? 0.78
            : stage === 'critical' || stage === 'wrecked'
              ? 1
              : 0;
    const roughAmt = wrecked
      ? 0
      : stage === 'critical'
        ? 0.17
        : stage === 'heavy'
          ? 0.08
          : stage === 'moderate'
            ? 0.035
            : 0;
    const rough =
      roughAmt > 0
        ? Math.sin(this.elapsed * 23.3) * 0.55 + Math.sin(this.elapsed * 37.7 + 1.1) * 0.45
        : 0;

    // rpm is normalized 0..1 in the contract; fall back to speed for stubs.
    const rawRpm = Number.isFinite(telemetry.rpm) ? clamp(telemetry.rpm, 0, 1) : 0;
    const rpm = rawRpm > 0.001
      ? rawRpm
      : speed > 3
        ? clamp(speed / (this.maxSpeedKph * 0.8), 0.05, 0.8)
        : 0;
    const rpmEff = Math.max(rpm, 0.06);

    // Throttle is not in telemetry: positive acceleration is the load proxy.
    const accel = clamp((speed - this.prevSpeedKph) / Math.max(step, 0.001) / 30, -1, 1);
    this.prevSpeedKph = speed;
    const targetLoad = telemetry.boosting ? 1 : clamp(accel, 0, 1);
    this.smoothedLoad += (targetLoad - this.smoothedLoad) * Math.min(1, step * 8);
    const load = this.smoothedLoad;

    const gear = Number.isFinite(telemetry.gear) ? Math.round(telemetry.gear) : 0;
    if (this.lastGear === null) {
      this.lastGear = gear;
    } else if (gear !== this.lastGear) {
      this.lastGear = gear;
      this.shiftTimer = SHIFT_TIME;
    }
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - step);
    const shiftMix = this.shiftTimer / SHIFT_TIME;

    const gearFactor = gear < 0 ? 0.9 : 1 - clamp(gear, 0, 6) * 0.008;
    const pitchScale = this.pitchBase + (this.pitchRedline - this.pitchBase) * rpmEff;
    const timbrePitch = 1 - this.timbre * 0.06 * (1 - rpmEff);
    const base =
      Math.max(
        20,
        (38 + rpmEff * 168) * gearFactor * pitchScale * timbrePitch - shiftMix * 16,
      ) * (1 + rough * roughAmt * (0.4 + rpmEff));
    this.engineLevel = wrecked
      ? 0
      : (0.065 + rpmEff * 0.17 + load * 0.06 + (telemetry.boosting ? 0.015 : 0)) *
        (1 - shiftMix * 0.35) *
        (1 - dmgLevel * 0.18) *
        (1 - Math.max(0, rough) * roughAmt * 0.55);
    this.applyEngineGain();

    for (let i = 0; i < this.engineOscs.length; i++) {
      this.setParam(this.engineOscs[i].frequency, base * ENGINE_RATIOS[i], 0.03);
    }
    this.setParam(this.subOsc?.frequency ?? null, base * 0.5, 0.04);
    this.setParam(this.subGain?.gain ?? null, 0.16 + rpm * 0.1, 0.08);
    this.setParam(this.burbleOsc?.frequency ?? null, Math.max(4, base * 0.25), 0.08);
    this.setParam(this.burbleGain?.gain ?? null, 0.012 + load * 0.012 + this.timbre * 0.018, 0.1);
    this.setParam(
      this.engineFilter?.frequency ?? null,
      clamp(300 + Math.pow(rpmEff, 1.2) * 2400 + load * 650 + speedNorm * 200, 220, 7000),
      0.05,
    );
    this.setParam(this.engineFilter?.Q ?? null, 0.9 + load * 0.5, 0.1);
    this.setParam(this.intakeGain?.gain ?? null, load * 0.032 + rpm * 0.01, 0.08);

    const wind = Math.pow(speedNorm, 1.5) * 0.16;
    this.setParam(this.windGain?.gain ?? null, wind, 0.12);
    this.setParam(this.windFilter?.frequency ?? null, 240 + Math.pow(speedNorm, 1.1) * 2600, 0.1);

    const onAsphalt = telemetry.surface === 'asphalt';
    const roar = !telemetry.airborne ? Math.pow(speedNorm, 1.3) * (onAsphalt ? 0.055 : 0.02) : 0;
    this.setParam(this.roarGain?.gain ?? null, roar, 0.1);
    this.setParam(this.roarFilter?.frequency ?? null, 360 + speedNorm * 640 + (onAsphalt ? 0 : 120), 0.1);

    const slip = Number.isFinite(telemetry.slip) ? clamp(telemetry.slip, 0, 1) : 0;
    const surfaceSkid = telemetry.surface === 'asphalt' ? 1 : telemetry.surface === 'grass' ? 0.45 : 0.65;
    const skid = !telemetry.airborne && slip > 0.18 && speed > 6
      ? Math.pow((slip - 0.18) / 0.82, 1.1) * Math.min(1, speed / 55) * 0.16 * surfaceSkid
      : 0;
    this.setParam(this.skidGain?.gain ?? null, skid, 0.05);
    this.setParam(this.skidFilter?.frequency ?? null, 850 + slip * 1400 + (onAsphalt ? 0 : -180), 0.07);

    let rumbleSurface = 0;
    let rumbleCutoff = 140;
    if (telemetry.surface === 'grass') {
      rumbleSurface = 0.55;
      rumbleCutoff = 105;
    } else if (telemetry.surface === 'dirt') {
      rumbleSurface = 1;
      rumbleCutoff = 145;
    } else if (telemetry.surface === 'sand') {
      rumbleSurface = 1.25;
      rumbleCutoff = 185;
    }
    const offroad = !telemetry.airborne && speed > 4 && rumbleSurface > 0;
    this.setParam(this.rumbleGain?.gain ?? null, offroad ? speedNorm * 0.13 * rumbleSurface : 0, 0.09);
    this.setParam(this.rumbleFilter?.frequency ?? null, rumbleCutoff, 0.1);

    const boostHealth = wrecked
      ? 0
      : stage === 'critical'
        ? 0.3
        : stage === 'heavy'
          ? 0.55
          : stage === 'moderate'
            ? 0.85
            : 1;
    if (telemetry.boosting && !wrecked) this.boostPhase = Math.min(1, this.boostPhase + step / 0.55);
    else this.boostPhase = Math.max(0, this.boostPhase - step / 0.32);
    const boost = this.boostPhase * boostHealth;
    this.setParam(this.boostGain?.gain ?? null, boost * 0.15, 0.06);
    this.setParam(this.boostFilter?.frequency ?? null, 340 + boost * 1700, 0.07);
    this.setParam(this.boostFilter?.Q ?? null, 1.2 + boost * 2.2, 0.1);
    this.setParam(this.boostOsc?.frequency ?? null, 85 + boost * 760, 0.07);
    this.setParam(this.boostNoiseGain?.gain ?? null, 0.4 + boost * 0.45, 0.08);

    this.setParam(this.padGain?.gain ?? null, PAD_VOLUME * (1 - speedNorm * 0.2), 0.5);
    this.setParam(this.padFilter?.frequency ?? null, 500 + speedNorm * 140, 0.5);

    // Horn: fast attack so a tap speaks immediately, short noisy release.
    const hornTarget = this.hornActive ? 1 : 0;
    this.hornLevel += (hornTarget - this.hornLevel) * Math.min(1, step * (hornTarget > this.hornLevel ? 34 : 16));
    this.setParam(this.hornGain?.gain ?? null, this.hornLevel * 0.075, 0.02);
    this.setParam(this.hornFilter?.frequency ?? null, 1550 + this.hornLevel * 750, 0.03);

    // Off-throttle exhaust pops at high rpm; rare and quiet.
    this.popCooldown = Math.max(0, this.popCooldown - step);
    if (!this.paused && !wrecked && this.popCooldown <= 0 && rpm > 0.62 && load < 0.12 && speed > 35 && !telemetry.airborne) {
      if (Math.random() < step * 2.2) {
        this.exhaustPop(0.35 + rpm * 0.45);
        this.popCooldown = 0.1 + Math.random() * 0.28;
      }
    }

    // Damage layer: misfires on heavy/critical engines, a critical klaxon and
    // fire crackle from burning wrecks. Timers are independent of timeScale.
    this.misfireCooldown = Math.max(0, this.misfireCooldown - step);
    this.warnCooldown = Math.max(0, this.warnCooldown - step);
    this.fireCooldown = Math.max(0, this.fireCooldown - step);
    if (!this.paused) {
      const misfireRate = wrecked
        ? 0
        : stage === 'critical'
          ? 3.2
          : stage === 'heavy'
            ? 1.4
            : stage === 'moderate'
              ? 0.35
              : 0;
      if (misfireRate > 0 && this.misfireCooldown <= 0 && Math.random() < step * misfireRate) {
        this.exhaustPop(stage === 'critical' ? 0.6 : 0.42);
        this.misfireCooldown = 0.16 + Math.random() * 0.32;
      }
      if (stage === 'critical' && this.warnCooldown <= 0) {
        this.criticalChime();
        this.warnCooldown = 2.1;
      }
      if ((stage === 'critical' || wrecked) && this.fireCooldown <= 0) {
        const fireRate = wrecked ? 7.5 : 4.5;
        if (Math.random() < step * fireRate) {
          this.fireCrackle(wrecked ? 0.8 : 0.5);
          this.fireCooldown = 0.04 + Math.random() * 0.15;
        }
      }
    }
  }

  /**
   * Impact one-shot. `intensity` 0..1 scales loudness/brightness; `kind`
   * matches ImpactKind ('traffic', 'building', 'rock', 'tree', 'pole',
   * 'boundary') and changes the timbre. Optional `hpDelta` scales the crunch
   * with actual HP loss so light taps sound lighter than wrecking blows.
   * Never throws, self-cleaning.
   */
  crash(intensity: number, kind?: string, hpDelta?: number): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const level = clamp(Number.isFinite(intensity) ? intensity : 0.5, 0, 1);
    if (level < 0.03) return;
    const now = this.now() + 0.004;
    const k = typeof kind === 'string' ? kind.toLowerCase() : '';
    const isTree = k === 'tree';
    const isPole = k === 'pole';
    const isTraffic = k === 'traffic';
    const isBarrier =
      k === 'guardrail' || k === 'rail' || k === 'boundary' || k === 'median';
    const isHeavy = k === 'building' || k === 'rock' || k === 'wall' || k === 'pier';
    const isSoft = k === 'bench' || k === 'bale' || k === 'animal';
    const isMetal = isPole || isTraffic || isBarrier;
    const pitch = rand(0.9, 1.12);
    const hpLoss =
      typeof hpDelta === 'number' && Number.isFinite(hpDelta) ? Math.max(0, hpDelta) : 0;
    const crunchScale = hpLoss > 0 ? clamp(0.72 + hpLoss / 26, 0.72, 1.48) : 1;
    const lvl = clamp(level * rand(0.92, 1.06) * crunchScale, 0, 1.35);
    const bodyScale = isTree
      ? 0.8
      : isTraffic
        ? 0.86
        : isSoft
          ? 0.62
          : isPole
            ? 0.82
            : isHeavy
              ? 1.2
              : isBarrier
                ? 0.92
                : 1;
    const bright = isSoft ? 0.45 : 1;

    // 0. Leading-edge transient: sharp sheet-metal / stone crack.
    this.playNoise({
      start: now,
      attack: 0.001,
      decay: 0.032 + level * 0.035,
      peak: (0.26 + level * 0.14) * lvl * bright * (isTree ? 0.7 : 1),
      filterType: 'highpass',
      freq: rand(2600, 4200),
      endFreq: rand(950, 1400),
      q: 0.75,
      destination: dest,
      rate: rand(0.9, 1.3),
    });

    // 1. Sub-bass punch: the mass of the car stopping against something solid.
    this.playTone({
      type: 'sine',
      freq: (66 + level * 20) * pitch,
      endFreq: (22 + level * 6) * pitch,
      start: now,
      attack: 0.005,
      decay: 0.36 + level * 0.5,
      peak: 0.34 * lvl * bodyScale,
      destination: dest,
    });
    // 2. Low body thud + mid knock (the audible weight of the hit).
    this.playTone({
      type: 'sine',
      freq: (88 + level * 22) * pitch,
      endFreq: (30 + level * 8) * pitch,
      start: now,
      attack: 0.004,
      decay: 0.25 + level * 0.28,
      peak: 0.4 * lvl * bodyScale,
      destination: dest,
    });
    this.playTone({
      type: 'triangle',
      freq: (148 + level * 34) * pitch,
      endFreq: (52 + level * 10) * pitch,
      start: now + 0.002,
      attack: 0.003,
      decay: 0.15 + level * 0.19,
      peak: 0.19 * lvl * bodyScale,
      destination: dest,
    });

    // 3. Material-specific crunch + structural layers.
    if (isTree) {
      // Woody splintering knock + bark/leaf rustle.
      this.playTone({
        type: 'triangle',
        freq: rand(170, 230) * pitch,
        endFreq: 64,
        start: now + 0.004,
        attack: 0.003,
        decay: 0.16 + level * 0.12,
        peak: 0.19 * lvl * bodyScale,
        destination: dest,
      });
      this.playNoise({
        start: now,
        attack: 0.001,
        decay: 0.085 + level * 0.08,
        peak: 0.33 * lvl,
        filterType: 'bandpass',
        freq: rand(900, 1400),
        endFreq: 520,
        q: 3.4,
        destination: dest,
      });
      this.playNoise({
        start: now + 0.03,
        attack: 0.03,
        decay: 0.6 + level * 0.45,
        peak: 0.07 * lvl,
        filterType: 'highpass',
        freq: 2600,
        endFreq: 5400,
        q: 0.6,
        destination: dest,
        rate: rand(0.9, 1.15),
      });
    } else if (isSoft) {
      // Dull low-energy thump for bales / benches / light obstacles.
      this.playNoise({
        start: now,
        attack: 0.008,
        decay: 0.18 + level * 0.14,
        peak: 0.2 * lvl,
        filterType: 'lowpass',
        freq: rand(380, 520),
        endFreq: 150,
        q: 0.8,
        destination: dest,
        rate: rand(0.8, 1.05),
      });
    } else {
      // Metal / stone broadband crunch.
      this.playNoise({
        start: now,
        attack: 0.002,
        decay: 0.17 + level * 0.2,
        peak: (0.24 + level * 0.14) * lvl,
        filterType: 'highpass',
        freq: rand(1900, 2800),
        endFreq: rand(900, 1300),
        q: 0.75,
        destination: dest,
        rate: rand(0.85, 1.2),
      });
      if (isMetal) {
        // Mid "crumpling panel" bandpass + a short metallic scrape.
        this.playNoise({
          start: now + 0.003,
          attack: 0.004,
          decay: 0.16 + level * 0.17,
          peak: (0.18 + level * 0.12) * lvl,
          filterType: 'bandpass',
          freq: rand(1500, 2300),
          endFreq: rand(420, 640),
          q: 1.25,
          destination: dest,
          rate: rand(0.8, 1.1),
        });
        this.playNoise({
          start: now + 0.022,
          attack: 0.012,
          decay: 0.16 + level * 0.18,
          peak: 0.085 * lvl * crunchScale,
          filterType: 'bandpass',
          freq: rand(3100, 4200),
          endFreq: rand(1300, 1900),
          q: 2.4,
          destination: dest,
          rate: rand(0.9, 1.2),
        });
      }
    }

    // 4. Heavy structures: deep boom + low rumble + delayed settle thump.
    if (isHeavy) {
      this.playTone({
        type: 'sine',
        freq: (54 + level * 10) * pitch,
        endFreq: 22,
        start: now,
        attack: 0.008,
        decay: 0.55 + level * 0.5,
        peak: 0.26 * lvl,
        destination: dest,
      });
      this.playNoise({
        start: now + 0.01,
        attack: 0.006,
        decay: 0.48 + level * 0.35,
        peak: 0.17 * lvl,
        filterType: 'lowpass',
        freq: 430,
        endFreq: 140,
        q: 0.8,
        destination: dest,
      });
      this.playTone({
        type: 'sine',
        freq: 76 * pitch,
        endFreq: 28,
        start: now + 0.055,
        attack: 0.01,
        decay: 0.34,
        peak: 0.16 * lvl,
        destination: dest,
      });
    } else if (isBarrier && k !== 'median') {
      this.playNoise({
        start: now + 0.01,
        attack: 0.006,
        decay: 0.38 + level * 0.28,
        peak: 0.13 * lvl,
        filterType: 'lowpass',
        freq: 380,
        endFreq: 135,
        q: 0.8,
        destination: dest,
      });
    }

    // 5. Inharmonic metal ring (poles / traffic / guardrails).
    if (isMetal) {
      const base = (
        isPole
          ? rand(430, 560)
          : isTraffic
            ? rand(300, 430)
            : rand(520, 720)
      ) * pitch;
      const partials = isPole
        ? [1, 2.37, 4.13, 5.91]
        : isTraffic
          ? [1, 1.83, 2.71, 3.96, 5.31]
          : [1, 2.08, 3.27];
      const ringBase = isPole ? 0.62 : isTraffic ? 0.34 : 0.3;
      const partialLevel = isTraffic ? 1.1 : isPole ? 1 : 0.8;
      for (let i = 0; i < partials.length; i++) {
        this.playTone({
          type: 'sine',
          freq: base * partials[i],
          endFreq: base * partials[i] * 0.993,
          start: now + 0.002 + i * 0.0015,
          attack: 0.002,
          decay: Math.max(0.16, ringBase + level * 0.5 - i * 0.06),
          peak: Math.max(0.018, (0.088 - i * 0.013) * lvl * partialLevel),
          destination: dest,
        });
      }
    }

    // 6. Glass / shard sprinkle for traffic and hard structure hits.
    if ((isTraffic || isHeavy) && level > 0.28) {
      this.playNoise({
        start: now + 0.035 + level * 0.02,
        attack: 0.006,
        decay: 0.24 + level * 0.18,
        peak: 0.06 * lvl * crunchScale,
        filterType: 'highpass',
        freq: 5400,
        endFreq: 7600,
        q: 0.65,
        destination: dest,
        rate: rand(0.95, 1.3),
      });
    }

    // 7. Debris / gravel rattle tail, settling in two waves.
    this.playNoise({
      start: now + 0.02,
      attack: 0.012,
      decay: 0.52 + level * 0.52,
      peak: 0.115 * lvl,
      filterType: 'bandpass',
      freq: rand(620, 900),
      endFreq: rand(260, 380),
      q: 0.9,
      destination: dest,
      rate: rand(0.75, 1.1),
    });
    if (level > 0.25) {
      this.playNoise({
        start: now + 0.11 + level * 0.06,
        attack: 0.01,
        decay: 0.26 + level * 0.24,
        peak: 0.055 * lvl,
        filterType: 'bandpass',
        freq: rand(1500, 2400),
        endFreq: rand(420, 620),
        q: 1.1,
        destination: dest,
        rate: rand(0.8, 1.15),
      });
    }

    // 8. Bright sparkle on hard hits.
    if (!isTree && !isSoft && level > 0.3) {
      this.playNoise({
        start: now + 0.01,
        attack: 0.003,
        decay: 0.2 + level * 0.18,
        peak: 0.062 * lvl,
        filterType: 'highpass',
        freq: 4600,
        endFreq: 6800,
        q: 0.6,
        destination: dest,
        rate: rand(0.95, 1.25),
      });
    }
  }

  private exhaustPop(level: number): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.003;
    const lvl = clamp(level, 0, 1);
    this.playNoise({
      start: now,
      attack: 0.001,
      decay: 0.03 + 0.03 * lvl,
      peak: 0.07 * lvl,
      filterType: 'bandpass',
      freq: rand(300, 520),
      endFreq: rand(140, 240),
      q: 1.4,
      destination: dest,
      rate: rand(0.9, 1.3),
    });
    this.playTone({
      type: 'triangle',
      freq: rand(55, 76),
      endFreq: 32,
      start: now,
      attack: 0.002,
      decay: 0.055,
      peak: 0.09 * lvl,
      destination: dest,
    });
  }

  /** Two-tone cockpit warning beep while the car is critical. */
  private criticalChime(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.008;
    for (let i = 0; i < 2; i++) {
      const f = i === 0 ? 880 : 660;
      this.playTone({
        type: 'square',
        freq: f,
        endFreq: f,
        start: now + i * 0.15,
        attack: 0.004,
        decay: 0.09,
        peak: 0.028,
        filterFreq: 1900,
        filterQ: 0.8,
        destination: dest,
      });
    }
  }

  /** Short crackle burst from an engine fire. */
  private fireCrackle(level: number): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.002;
    const lvl = clamp(level, 0, 1);
    this.playNoise({
      start: now,
      attack: 0.001,
      decay: 0.025 + Math.random() * 0.04,
      peak: 0.032 * lvl,
      filterType: 'bandpass',
      freq: rand(900, 2200),
      endFreq: rand(500, 900),
      q: 1.8,
      destination: dest,
      rate: rand(0.8, 1.4),
    });
  }

  /** Power-down stinger when the car is wrecked and Game Over opens. */
  gameOver(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.02;
    this.playTone({
      type: 'sawtooth',
      freq: 180,
      endFreq: 38,
      start: now,
      attack: 0.01,
      decay: 1.15,
      peak: 0.11,
      filterFreq: 620,
      filterQ: 0.9,
      destination: dest,
    });
    this.playTone({
      type: 'sine',
      freq: 64,
      endFreq: 28,
      start: now,
      attack: 0.01,
      decay: 1.3,
      peak: 0.22,
      destination: dest,
    });
    const notes = [392, 311.13, 233.08];
    for (let i = 0; i < notes.length; i++) {
      this.playTone({
        type: 'triangle',
        freq: notes[i],
        endFreq: notes[i] * 0.97,
        start: now + 0.18 + i * 0.22,
        attack: 0.012,
        decay: 0.5,
        peak: 0.048,
        filterFreq: 1500,
        filterQ: 0.7,
        destination: dest,
      });
    }
  }

  /**
   * Fatal-crash slow-motion cue ("GAME OVER"): sub drop, inharmonic wreck ring,
   * a pressure riser, a low title-impact boom and a sparse minor-key motif
   * timed to the ~4 s cinematic. One-shot, self-cleaning, null-safe.
   */
  wasted(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.03;

    // Sub drop: the world loses speed and the engine dies.
    this.playTone({
      type: 'sine',
      freq: 86,
      endFreq: 24,
      start: now,
      attack: 0.008,
      decay: 2.2,
      peak: 0.36,
      destination: dest,
    });
    this.playTone({
      type: 'sine',
      freq: 52,
      endFreq: 21,
      start: now + 0.02,
      attack: 0.02,
      decay: 2.7,
      peak: 0.28,
      destination: dest,
    });

    // Strained metal ring left hanging in slow motion.
    const partials = [1, 2.03, 2.87, 4.19];
    for (let i = 0; i < partials.length; i++) {
      const f = 98 * partials[i];
      this.playTone({
        type: 'sine',
        freq: f,
        endFreq: f * 0.985,
        start: now + 0.01 + i * 0.006,
        attack: 0.004,
        decay: 2.4 - i * 0.35,
        peak: 0.055 - i * 0.011,
        destination: dest,
      });
    }

    // Low-passed pressure riser leading into the title slam.
    this.playNoise({
      start: now + 0.3,
      attack: 0.5,
      decay: 0.48,
      peak: 0.11,
      filterType: 'lowpass',
      freq: 180,
      endFreq: 900,
      q: 1.5,
      destination: dest,
      rate: 0.55,
    });

    // Title impact (~0.9 s): deep boom + dark minor pad hit.
    const hit = now + 0.86;
    this.playTone({
      type: 'sine',
      freq: 74,
      endFreq: 26,
      start: hit,
      attack: 0.006,
      decay: 1.65,
      peak: 0.32,
      destination: dest,
    });
    this.playTone({
      type: 'sawtooth',
      freq: 49,
      endFreq: 32,
      start: hit,
      attack: 0.03,
      decay: 1.4,
      peak: 0.075,
      filterFreq: 260,
      filterQ: 0.7,
      destination: dest,
    });
    this.playNoise({
      start: hit - 0.02,
      attack: 0.004,
      decay: 0.36,
      peak: 0.15,
      filterType: 'lowpass',
      freq: 520,
      endFreq: 120,
      q: 0.8,
      destination: dest,
      rate: 0.7,
    });
    const notes = [146.83, 110.0, 87.31];
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i];
      this.playTone({
        type: 'triangle',
        freq: f,
        endFreq: f * 0.94,
        start: hit + i * 0.07,
        attack: 0.02,
        decay: 1.85 - i * 0.18,
        peak: 0.135 - i * 0.02,
        filterFreq: 900,
        filterQ: 0.8,
        destination: dest,
      });
      this.playTone({
        type: 'sine',
        freq: f * 0.5,
        endFreq: f * 0.47,
        start: hit + i * 0.07,
        attack: 0.025,
        decay: 2.1 - i * 0.18,
        peak: 0.11 - i * 0.015,
        destination: dest,
      });
    }

    // Slow heartbeat under the hold.
    for (let i = 0; i < 3; i++) {
      const t = now + 1.78 + i * 0.62;
      this.playTone({
        type: 'sine',
        freq: 58,
        endFreq: 34,
        start: t,
        attack: 0.012,
        decay: 0.34,
        peak: 0.18 - i * 0.04,
        destination: dest,
      });
      this.playTone({
        type: 'sine',
        freq: 50,
        endFreq: 30,
        start: t + 0.2,
        attack: 0.012,
        decay: 0.28,
        peak: 0.11 - i * 0.026,
        destination: dest,
      });
    }

    // Hush into the Game Over handoff.
    this.playNoise({
      start: now + 3.2,
      attack: 0.18,
      decay: 0.6,
      peak: 0.09,
      filterType: 'lowpass',
      freq: 820,
      endFreq: 90,
      q: 0.8,
      destination: dest,
      rate: 0.6,
    });
  }

  /** Bright ascending chime when passing a Horizon Sprint gate. */
  gate(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.01;
    const notes = [659.25, 987.77, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i];
      this.playTone({
        type: 'triangle',
        freq: f,
        endFreq: f * 1.004,
        start: now + i * 0.06,
        attack: 0.003,
        decay: 0.16 + i * 0.05,
        peak: 0.055 - i * 0.006,
        destination: dest,
      });
    }
    this.playNoise({
      start: now + 0.02,
      attack: 0.002,
      decay: 0.16,
      peak: 0.024,
      filterType: 'highpass',
      freq: 5200,
      endFreq: 6800,
      q: 0.7,
      destination: dest,
    });
  }

  /** Short rewarding synth sting when a Horizon Sprint finishes. */
  finish(): void {
    const dest = this.oneShotTarget();
    if (!dest) return;
    const now = this.now() + 0.02;
    const detune = rand(0.999, 1.001);
    this.playTone({
      type: 'sine',
      freq: 110,
      endFreq: 110,
      start: now,
      attack: 0.01,
      decay: 1.15,
      peak: 0.11,
      destination: dest,
    });
    const arp = [440, 554.37, 659.25, 880];
    for (let i = 0; i < arp.length; i++) {
      const f = arp[i] * detune;
      this.playTone({
        type: 'triangle',
        freq: f,
        endFreq: f,
        start: now + i * 0.1,
        attack: 0.004,
        decay: 0.26,
        peak: 0.06,
        destination: dest,
      });
    }
    const chord = [220, 277.18, 329.63, 440];
    const chordAt = now + 0.38;
    for (let i = 0; i < chord.length; i++) {
      const f = chord[i] * detune;
      this.playTone({
        type: i === 0 ? 'triangle' : 'sine',
        freq: f,
        endFreq: f,
        start: chordAt,
        attack: 0.03,
        decay: 0.95,
        peak: 0.045,
        filterFreq: 2400,
        filterQ: 0.6,
        destination: dest,
      });
    }
    this.playTone({
      type: 'sine',
      freq: 987.77 * detune,
      endFreq: 987.77 * detune,
      start: chordAt + 0.02,
      attack: 0.03,
      decay: 0.8,
      peak: 0.026,
      destination: dest,
    });
    this.playNoise({
      start: chordAt - 0.02,
      attack: 0.02,
      decay: 0.8,
      peak: 0.018,
      filterType: 'highpass',
      freq: 6000,
      endFreq: 8000,
      q: 0.6,
      destination: dest,
    });
  }

  /** Short UI tick. Works while paused; silent before init or when muted. */
  click(): void {
    const ctx = this.ctx;
    if (this.disposed || !this.ready || !ctx || !this.master) return;
    if (this.muted || this.volume <= 0.001) return;
    try {
      if (ctx.state === 'suspended') this.tryResume();
      const now = this.now() + 0.002;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      this.glide(osc.frequency, 1750, 1050, now, 0.045);
      this.envelope(gain.gain, now, 0.055, 0.002, 0.05);
      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.08);
      osc.onended = (): void => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          /* already gone */
        }
      };
    } catch {
      /* never let UI sound break input */
    }
  }

  /** Alias for click() so UI wiring can use an intent-revealing name. */
  uiClick(): void {
    this.click();
  }

  private oneShotTarget(): AudioNode | null {
    const ctx = this.ctx;
    if (this.disposed || !this.ready || !ctx || !this.master) return null;
    if (this.muted || this.volume <= 0.001) return null;
    if (ctx.state === 'suspended') this.tryResume();
    return this.compressor ?? this.master;
  }

  private playTone(opts: {
    type: OscillatorType;
    freq: number;
    endFreq: number;
    start: number;
    attack: number;
    decay: number;
    peak: number;
    destination: AudioNode | null;
    filterFreq?: number;
    filterQ?: number;
  }): void {
    const ctx = this.ctx;
    const dest = opts.destination;
    if (!ctx || !dest) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = opts.type;
      this.glide(osc.frequency, opts.freq, opts.endFreq, opts.start, opts.attack + opts.decay);
      let filter: BiquadFilterNode | null = null;
      if (typeof opts.filterFreq === 'number' && opts.filterFreq > 0) {
        filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = opts.filterFreq;
        filter.Q.value = clamp(opts.filterQ ?? 0.7, 0.0001, 30);
        osc.connect(filter);
        filter.connect(gain);
      } else {
        osc.connect(gain);
      }
      gain.connect(dest);
      this.envelope(gain.gain, opts.start, opts.peak, opts.attack, opts.decay);
      const stopAt = opts.start + opts.attack + opts.decay + 0.04;
      osc.start(opts.start);
      osc.stop(stopAt);
      const nodes: AudioNode[] = filter ? [osc, filter, gain] : [osc, gain];
      osc.onended = (): void => {
        for (let i = 0; i < nodes.length; i++) {
          try {
            nodes[i].disconnect();
          } catch {
            /* already gone */
          }
        }
      };
    } catch {
      /* context closing */
    }
  }

  private playNoise(opts: {
    start: number;
    attack: number;
    decay: number;
    peak: number;
    filterType: BiquadFilterType;
    freq: number;
    endFreq: number;
    q: number;
    destination: AudioNode | null;
    rate?: number;
  }): void {
    const ctx = this.ctx;
    const buffer = this.noiseBuffer;
    const dest = opts.destination;
    if (!ctx || !buffer || !dest) return;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      if (typeof opts.rate === 'number' && Number.isFinite(opts.rate)) {
        source.playbackRate.value = clamp(opts.rate, 0.5, 2);
      }
      const filter = ctx.createBiquadFilter();
      filter.type = opts.filterType;
      const f0 = clamp(opts.freq, 20, 18000);
      const f1 = clamp(opts.endFreq, 20, 18000);
      filter.frequency.value = f0;
      try {
        if (typeof filter.frequency.setValueAtTime === 'function') {
          filter.frequency.setValueAtTime(f0, opts.start);
          if (typeof filter.frequency.exponentialRampToValueAtTime === 'function') {
            filter.frequency.exponentialRampToValueAtTime(
              f1,
              opts.start + Math.max(0.02, opts.attack + opts.decay),
            );
          }
        }
      } catch {
        /* param unavailable */
      }
      filter.Q.value = clamp(opts.q, 0.0001, 30);
      const gain = ctx.createGain();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      this.envelope(gain.gain, opts.start, opts.peak, opts.attack, opts.decay);
      const stopAt = opts.start + opts.attack + opts.decay + 0.05;
      source.start(opts.start, rand(0, 1.4));
      source.stop(stopAt);
      source.onended = (): void => {
        try {
          source.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          /* already gone */
        }
      };
    } catch {
      /* context closing */
    }
  }

  private envelope(param: AudioParam, start: number, peak: number, attack: number, decay: number): void {
    const p = clamp(Number.isFinite(peak) ? peak : 0.01, 0.0002, 1);
    const a = Math.max(0.001, attack);
    const d = Math.max(0.01, decay);
    try {
      if (typeof param.setValueAtTime === 'function') {
        param.setValueAtTime(0.0001, start);
        if (typeof param.exponentialRampToValueAtTime === 'function') {
          param.exponentialRampToValueAtTime(p, start + a);
          param.exponentialRampToValueAtTime(0.0001, start + a + d);
          return;
        }
        if (typeof param.linearRampToValueAtTime === 'function') {
          param.linearRampToValueAtTime(p, start + a);
          param.linearRampToValueAtTime(0, start + a + d);
          return;
        }
      }
      param.value = p;
    } catch {
      try {
        param.value = p;
      } catch {
        /* context closing */
      }
    }
  }

  private glide(param: AudioParam, from: number, to: number, start: number, duration: number): void {
    const f0 = clamp(Number.isFinite(from) ? from : 100, 1, 18000);
    const f1 = clamp(Number.isFinite(to) ? to : f0, 1, 18000);
    try {
      if (typeof param.setValueAtTime === 'function') param.setValueAtTime(f0, start);
      if (typeof param.exponentialRampToValueAtTime === 'function') {
        param.exponentialRampToValueAtTime(f1, start + Math.max(0.01, duration));
      } else {
        param.value = f1;
      }
    } catch {
      try {
        param.value = f1;
      } catch {
        /* context closing */
      }
    }
  }

  private track<T extends AudioNode>(node: T): T {
    this.persistentNodes.push(node);
    return node;
  }

  private attachUiListener(): void {
    if (this.uiAttached || typeof document === 'undefined') return;
    try {
      document.addEventListener('pointerdown', this.onPointerDown, true);
      this.uiAttached = true;
    } catch {
      /* ignore */
    }
  }

  private detachUiListener(): void {
    if (!this.uiAttached || typeof document === 'undefined') return;
    try {
      document.removeEventListener('pointerdown', this.onPointerDown, true);
    } catch {
      /* ignore */
    }
    this.uiAttached = false;
  }

  private attachVisibility(): void {
    if (this.visibilityAttached || typeof document === 'undefined') return;
    try {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.visibilityAttached = true;
    } catch {
      /* ignore */
    }
  }

  private detachVisibility(): void {
    if (!this.visibilityAttached || typeof document === 'undefined') return;
    try {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    } catch {
      /* ignore */
    }
    this.visibilityAttached = false;
  }

  /** Stop every source, detach listeners and close the context. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachVisibility();
    this.detachUiListener();
    this.teardownGraph(true);
  }

  private teardownGraph(closeContext: boolean): void {
    const ctx = this.ctx;
    for (let i = 0; i < this.sources.length; i++) {
      const source = this.sources[i];
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      try {
        source.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.sources.length = 0;
    for (let i = 0; i < this.persistentNodes.length; i++) {
      try {
        this.persistentNodes[i].disconnect();
      } catch {
        /* ignore */
      }
    }
    this.persistentNodes.length = 0;
    this.engineOscs.length = 0;

    this.compressor = null;
    this.master = null;
    this.worldBus = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.subOsc = null;
    this.subGain = null;
    this.burbleOsc = null;
    this.burbleGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.roarGain = null;
    this.roarFilter = null;
    this.skidGain = null;
    this.skidFilter = null;
    this.rumbleGain = null;
    this.rumbleFilter = null;
    this.intakeGain = null;
    this.boostGain = null;
    this.boostFilter = null;
    this.boostOsc = null;
    this.boostOscGain = null;
    this.boostNoiseGain = null;
    this.padGain = null;
    this.padFilter = null;
    this.hornGain = null;
    this.hornFilter = null;
    this.hornLevel = 0;
    this.hornActive = false;
    this.noiseBuffer = null;
    this.ctx = null;
    this.ready = false;

    if (closeContext && ctx) {
      try {
        const p = ctx.close();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {
            /* already closed */
          });
        }
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Browsers may suspend the context (tab switch, OS audio suspend). Retry
   * `resume()` at most once a second; gesture failures are swallowed.
   */
  private tryResume(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'suspended') {
      this.resumePending = false;
      return;
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!this.resumePending && now - this.lastResumeAttempt < 1000) return;
    this.resumePending = false;
    this.lastResumeAttempt = now;
    try {
      if (typeof ctx.resume === 'function') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {
            /* needs a user gesture */
          });
        }
      }
    } catch {
      /* ignore */
    }
  }

  private now(): number {
    const t = this.ctx?.currentTime;
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  }

  private setParam(param: AudioParam | null, value: number, timeConstant: number): void {
    if (!param) return;
    const ctx = this.ctx;
    if (!ctx) return;
    const safeValue = Number.isFinite(value) ? value : 0;
    const safeTime = Number.isFinite(timeConstant) && timeConstant > 0 ? timeConstant : 0.01;
    try {
      if (typeof param.setTargetAtTime === 'function') {
        param.setTargetAtTime(safeValue, this.now(), Math.max(0.005, safeTime));
      } else {
        param.value = safeValue;
      }
    } catch {
      try {
        param.value = safeValue;
      } catch {
        /* ignore */
      }
    }
  }

  private applyMaster(): void {
    const volume = Number.isFinite(this.volume) ? clamp(this.volume, 0, 1) : 0.7;
    const target = this.muted ? 0 : Math.pow(volume, 1.35) * MASTER_SCALE;
    this.setParam(this.master?.gain ?? null, target, 0.08);
  }

  private applyPauseState(timeConstant: number): void {
    this.setParam(this.worldBus?.gain ?? null, this.paused ? 0 : 1, timeConstant);
  }

  private applyEngineGain(): void {
    const level = Number.isFinite(this.engineLevel) ? this.engineLevel : 0;
    this.setParam(this.engineGain?.gain ?? null, level, 0.07);
  }
}
