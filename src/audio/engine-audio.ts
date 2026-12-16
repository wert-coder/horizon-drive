import type { CarTelemetry } from '../core/types';

/**
 * Procedural WebAudio for the car: engine, wind, tires, offroad rumble,
 * boost and a quiet synthwave pad. No samples, no network, no node creation
 * in `update`. The AudioContext is only created from `init()`, which must be
 * called from a user gesture (the Start button).
 */

const ENGINE_RATIOS = [1, 1.5, 2.01] as const;
const ENGINE_MIX = [0.5, 0.28, 0.16] as const;
const ENGINE_DETUNE = [-6, 7, 13] as const;
const PAD_FREQS = [110, 164.81, 220] as const;
const PAD_MIX = [0.5, 0.35, 0.25] as const;
const PAD_DETUNE = [-5, 5, 9] as const;

const SHIFT_TIME = 0.14;
const PAD_VOLUME = 0.03;
const MAX_SPEED_KPH = 200;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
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
    const length = Math.max(1, Math.floor(ctx.sampleRate * 2));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic LCG: one buffer shared by wind, skid, rumble and boost.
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
  const k = 2.5;
  const norm = Math.tanh(k);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

export class EngineAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private subOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private readonly engineOscs: OscillatorNode[] = [];

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;

  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;

  private rumbleGain: GainNode | null = null;

  private boostGain: GainNode | null = null;
  private boostFilter: BiquadFilterNode | null = null;
  private boostOsc: OscillatorNode | null = null;

  private padGain: GainNode | null = null;
  private padFilter: BiquadFilterNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private readonly sources: AudioScheduledSourceNode[] = [];

  private ready = false;
  private disposed = false;
  private paused = false;
  private volume = 0.7;
  private muted = false;

  private engineLevel = 0;
  private prevSpeedKph = 0;
  private lastGear: number | null = null;
  private shiftTimer = 0;
  private boostPhase = 0;

  private visibilityAttached = false;
  private resumePending = false;
  private lastResumeAttempt = -1e9;

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') this.resumePending = true;
  };

  /** Create/resume the context and build the graph. Safe to call repeatedly. */
  init(): void {
    if (this.disposed) return;
    try {
      if (!this.ctx) {
        const Ctor = getAudioContextCtor();
        if (!Ctor) return;
        let ctx: AudioContext;
        try {
          ctx = new Ctor({ latencyHint: 'interactive' });
        } catch {
          ctx = new Ctor();
        }
        this.ctx = ctx;
        if (!this.buildGraph(ctx)) {
          this.teardownGraph(true);
          return;
        }
        this.attachVisibility();
      }
      this.ready = true;
      this.resumePending = true;
      this.tryResume();
      this.applyMaster();
      this.applyEngineGain();
      this.setParam(this.padGain?.gain ?? null, PAD_VOLUME, 1.5);
    } catch {
      this.ready = false;
    }
  }

  private buildGraph(ctx: AudioContext): boolean {
    try {
      this.sources.length = 0;
      this.engineOscs.length = 0;

      const master = ctx.createGain();
      master.gain.value = 0;
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 20;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.25;
      master.connect(compressor);
      compressor.connect(ctx.destination);
      this.master = master;
      this.compressor = compressor;

      const noise = createNoiseBuffer(ctx);
      if (!noise) return false;
      this.noiseBuffer = noise;

      // --- engine: 3 detuned saw/square voices + sub sine -----------------
      const engineGain = ctx.createGain();
      engineGain.gain.value = 0;
      engineGain.connect(master);
      this.engineGain = engineGain;

      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 480;
      engineFilter.Q.value = 0.7;
      engineFilter.connect(engineGain);
      this.engineFilter = engineFilter;

      const shaper = ctx.createWaveShaper();
      shaper.curve = createSoftClipCurve();
      shaper.oversample = '2x';
      shaper.connect(engineFilter);

      const mix = ctx.createGain();
      mix.gain.value = 0.6;
      mix.connect(shaper);

      for (let i = 0; i < ENGINE_RATIOS.length; i++) {
        const osc = ctx.createOscillator();
        osc.type = i === 1 ? 'square' : 'sawtooth';
        osc.frequency.value = 55;
        osc.detune.value = ENGINE_DETUNE[i];
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = ENGINE_MIX[i];
        osc.connect(voiceGain);
        voiceGain.connect(mix);
        osc.start();
        this.sources.push(osc);
        this.engineOscs.push(osc);
      }

      const subOsc = ctx.createOscillator();
      subOsc.type = 'sine';
      subOsc.frequency.value = 28;
      const subGain = ctx.createGain();
      subGain.gain.value = 0.18;
      subOsc.connect(subGain);
      subGain.connect(mix);
      subOsc.start();
      this.sources.push(subOsc);
      this.subOsc = subOsc;
      this.subGain = subGain;

      // --- wind: looped noise through a speed-tracking lowpass ------------
      const windSource = ctx.createBufferSource();
      windSource.buffer = noise;
      windSource.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 240;
      windFilter.Q.value = 0.4;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windSource.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);
      windSource.start();
      this.sources.push(windSource);
      this.windFilter = windFilter;
      this.windGain = windGain;

      // --- tire skid: bandpassed noise ------------------------------------
      const skidSource = ctx.createBufferSource();
      skidSource.buffer = noise;
      skidSource.loop = true;
      const skidFilter = ctx.createBiquadFilter();
      skidFilter.type = 'bandpass';
      skidFilter.frequency.value = 1000;
      skidFilter.Q.value = 5;
      const skidGain = ctx.createGain();
      skidGain.gain.value = 0;
      skidSource.connect(skidFilter);
      skidFilter.connect(skidGain);
      skidGain.connect(master);
      skidSource.start();
      this.sources.push(skidSource);
      this.skidFilter = skidFilter;
      this.skidGain = skidGain;

      // --- offroad rumble: heavily lowpassed noise ------------------------
      const rumbleSource = ctx.createBufferSource();
      rumbleSource.buffer = noise;
      rumbleSource.loop = true;
      const rumbleFilter = ctx.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 150;
      rumbleFilter.Q.value = 0.8;
      const rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0;
      rumbleSource.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(master);
      rumbleSource.start();
      this.sources.push(rumbleSource);
      this.rumbleGain = rumbleGain;

      // --- boost: bandpassed noise + swept saw ----------------------------
      const boostNoise = ctx.createBufferSource();
      boostNoise.buffer = noise;
      boostNoise.loop = true;
      const boostNoiseGain = ctx.createGain();
      boostNoiseGain.gain.value = 0.55;
      const boostFilter = ctx.createBiquadFilter();
      boostFilter.type = 'bandpass';
      boostFilter.frequency.value = 500;
      boostFilter.Q.value = 1.2;
      const boostOsc = ctx.createOscillator();
      boostOsc.type = 'sawtooth';
      boostOsc.frequency.value = 120;
      const boostOscGain = ctx.createGain();
      boostOscGain.gain.value = 0.35;
      const boostGain = ctx.createGain();
      boostGain.gain.value = 0;
      boostNoise.connect(boostNoiseGain);
      boostNoiseGain.connect(boostFilter);
      boostOsc.connect(boostOscGain);
      boostOscGain.connect(boostFilter);
      boostFilter.connect(boostGain);
      boostGain.connect(master);
      boostNoise.start();
      boostOsc.start();
      this.sources.push(boostNoise, boostOsc);
      this.boostFilter = boostFilter;
      this.boostOsc = boostOsc;
      this.boostGain = boostGain;

      // --- pad: slow detuned saws, lowpassed, LFO on cutoff ---------------
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 620;
      padFilter.Q.value = 0.6;
      const padGain = ctx.createGain();
      padGain.gain.value = 0;
      padFilter.connect(padGain);
      padGain.connect(master);

      for (let i = 0; i < PAD_FREQS.length; i++) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = PAD_FREQS[i];
        osc.detune.value = PAD_DETUNE[i];
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = PAD_MIX[i];
        osc.connect(voiceGain);
        voiceGain.connect(padFilter);
        osc.start();
        this.sources.push(osc);
      }

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.06;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(padFilter.frequency);
      lfo.start();
      this.sources.push(lfo);
      this.padFilter = padFilter;
      this.padGain = padGain;

      return true;
    } catch {
      return false;
    }
  }

  /** Master volume 0..1 and mute flag. Smoothed; safe before `init()`. */
  setSettings(volume: number, muted: boolean): void {
    this.volume = Number.isFinite(volume) ? clamp(volume, 0, 1) : 0.7;
    this.muted = muted === true;
    this.applyMaster();
  }

  /** Duck the mix while paused and restore smoothly on resume. */
  setPaused(paused: boolean): void {
    this.paused = paused === true;
    this.applyMaster();
    this.applyEngineGain();
  }

  /** Drive all continuous layers from telemetry. No allocations here. */
  update(telemetry: CarTelemetry, dt: number): void {
    if (!this.ready || this.disposed) return;
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state === 'closed') {
      this.ready = false;
      return;
    }
    if (ctx.state === 'suspended') this.tryResume();

    const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    const speed = Number.isFinite(telemetry.speedKph) ? Math.abs(telemetry.speedKph) : 0;
    const speedNorm = clamp(speed / MAX_SPEED_KPH, 0, 1);

    // rpm is normalized 0..1 in the contract. If a vehicle leaves it at 0
    // while moving (e.g. the stub car), derive a rough value from speed so
    // the engine still responds during integration.
    const rawRpm = Number.isFinite(telemetry.rpm) ? clamp(telemetry.rpm, 0, 1) : 0;
    const rpm = rawRpm > 0.001 ? rawRpm : speed > 3 ? clamp(speed / MAX_SPEED_KPH, 0.05, 0.75) : 0;
    const rpmEff = Math.max(rpm, 0.06);

    // Throttle is not in telemetry: use positive acceleration as a load proxy.
    const accel = Number.isFinite(telemetry.speedKph)
      ? clamp((speed - this.prevSpeedKph) / Math.max(step, 0.001) / 30, -1, 1)
      : 0;
    this.prevSpeedKph = speed;
    const load = clamp(accel, 0, 1);

    // Gear-shift blip: brief pitch/gain dip when the gear changes.
    const gear = Number.isFinite(telemetry.gear) ? Math.round(telemetry.gear) : 0;
    if (this.lastGear === null) {
      this.lastGear = gear;
    } else if (gear !== this.lastGear) {
      this.lastGear = gear;
      this.shiftTimer = SHIFT_TIME;
    }
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - step);
    const shiftMix = this.shiftTimer / SHIFT_TIME;

    const gearFactor = gear < 0 ? 0.9 : 1 - clamp(gear, 0, 6) * 0.012;
    const base = (42 + rpmEff * 155) * gearFactor - shiftMix * 18;
    this.engineLevel = (0.09 + rpmEff * 0.22 + load * 0.07) * (1 - shiftMix * 0.3);
    this.applyEngineGain();

    for (let i = 0; i < this.engineOscs.length; i++) {
      this.setParam(this.engineOscs[i].frequency, base * ENGINE_RATIOS[i], 0.035);
    }
    this.setParam(this.subOsc?.frequency ?? null, base * 0.5, 0.05);
    this.setParam(this.subGain?.gain ?? null, 0.14 + rpmEff * 0.08, 0.08);
    this.setParam(this.engineFilter?.frequency ?? null, 260 + rpmEff * 1400 + speedNorm * 500, 0.06);

    // Wind: broadband noise that opens up with speed.
    const wind = Math.pow(speedNorm, 1.6) * 0.2;
    this.setParam(this.windGain?.gain ?? null, wind, 0.12);
    this.setParam(this.windFilter?.frequency ?? null, 220 + speedNorm * 2600, 0.1);

    // Tire skid: only above ~0.2 slip and while actually rolling.
    const slip = Number.isFinite(telemetry.slip) ? clamp(telemetry.slip, 0, 1) : 0;
    const skid = !telemetry.airborne && slip > 0.2 && speed > 8
      ? ((slip - 0.2) / 0.8) * speedNorm * 0.16
      : 0;
    this.setParam(this.skidGain?.gain ?? null, skid, 0.06);
    this.setParam(this.skidFilter?.frequency ?? null, 850 + slip * 900, 0.08);

    // Offroad rumble on dirt/grass/sand above 5 kph.
    const offroad = !telemetry.airborne && speed > 5 &&
      (telemetry.surface === 'dirt' || telemetry.surface === 'grass' || telemetry.surface === 'sand');
    const surfaceFactor = telemetry.surface === 'grass' ? 0.7 : 1;
    this.setParam(this.rumbleGain?.gain ?? null, offroad ? speedNorm * 0.12 * surfaceFactor : 0, 0.1);

    // Boost: noise whoosh + oscillator sweep with its own rise/fall envelope.
    if (telemetry.boosting) this.boostPhase = Math.min(1, this.boostPhase + step / 0.7);
    else this.boostPhase = Math.max(0, this.boostPhase - step / 0.35);
    const boost = this.boostPhase;
    this.setParam(this.boostGain?.gain ?? null, boost * 0.13, 0.07);
    this.setParam(this.boostFilter?.frequency ?? null, 450 + boost * 1500, 0.08);
    this.setParam(this.boostOsc?.frequency ?? null, 110 + boost * 720, 0.08);
  }

  /** Short UI tick. No-op before `init()`; cheap enough for menu events. */
  click(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.disposed) return;
    try {
      if (ctx.state === 'suspended') this.tryResume();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1500, now);
      osc.frequency.exponentialRampToValueAtTime(720, now + 0.045);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.16, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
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

  /** Stop every source and close the context. Idempotent and guarded. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachVisibility();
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
    this.engineOscs.length = 0;

    const nodes: Array<AudioNode | null> = [
      this.master,
      this.compressor,
      this.engineGain,
      this.engineFilter,
      this.subGain,
      this.windGain,
      this.windFilter,
      this.skidGain,
      this.skidFilter,
      this.rumbleGain,
      this.boostGain,
      this.boostFilter,
      this.padGain,
      this.padFilter,
    ];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        /* ignore */
      }
    }

    this.master = null;
    this.compressor = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.subOsc = null;
    this.subGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.skidGain = null;
    this.skidFilter = null;
    this.rumbleGain = null;
    this.boostGain = null;
    this.boostFilter = null;
    this.boostOsc = null;
    this.padGain = null;
    this.padFilter = null;
    this.noiseBuffer = null;
    this.ctx = null;
    this.ready = false;

    if (closeContext && ctx) {
      try {
        void ctx.close().catch(() => {
          /* already closed */
        });
      } catch {
        /* ignore */
      }
    }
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

  /**
   * Browsers may suspend the context (tab switch, OS audio suspend). Retry
   * `resume()` at most once a second; a gesture may still be required, so
   * failures are swallowed. `init()` and visibility changes force a try.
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
      void ctx.resume().catch(() => {
        /* needs a user gesture */
      });
    } catch {
      /* ignore */
    }
  }

  private setParam(param: AudioParam | null, value: number, timeConstant: number): void {
    if (!param) return;
    const ctx = this.ctx;
    if (!ctx) return;
    const safeValue = Number.isFinite(value) ? value : 0;
    const safeTime = Number.isFinite(timeConstant) && timeConstant > 0 ? timeConstant : 0.01;
    try {
      param.setTargetAtTime(safeValue, ctx.currentTime, Math.max(0.005, safeTime));
    } catch {
      /* context closing */
    }
  }

  private applyMaster(): void {
    const volume = Number.isFinite(this.volume) ? clamp(this.volume, 0, 1) : 0.7;
    const base = this.muted ? 0 : volume * 0.8;
    this.setParam(this.master?.gain ?? null, base * (this.paused ? 0.35 : 1), 0.1);
  }

  private applyEngineGain(): void {
    const level = Number.isFinite(this.engineLevel) ? this.engineLevel : 0;
    this.setParam(this.engineGain?.gain ?? null, level * (this.paused ? 0.4 : 1), 0.08);
  }
}
